// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, test } from "vitest";
import { SchedulesSettings } from "../src/renderer/settings/SchedulesSettings.tsx";
import { SettingsPane } from "../src/renderer/settings/Setting.tsx";
import type { ScheduleView } from "../src/sdk/schedules.ts";
import { agentBridge } from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { container, root, rootPerTest } from "./page-root.ts";

afterEach(() => {
  delete (window as { matterAgent?: unknown }).matterAgent;
});
rootPerTest(hostedRoot);

const PAGE = "https://shop.example/bread";
const check = (id: string, fields: Partial<ScheduleView>): ScheduleView => ({
  id,
  conversation: { kind: "matter" },
  text: "Bread price",
  repeat: { kind: "hours", every: 1 },
  on: true,
  check: { quarks: [], connectors: [], pages: [PAGE] },
  ...fields,
});

test("a check that reads a page names its whole address, and says when it didn't find what it looks for", async () => {
  const held = [
    check("a", { next: 1, last: { outcome: "checked", at: 1 } }),
    check("b", { next: 2, last: { outcome: "skipped", at: 1, reason: "It didn't find it." } }),
    check("c", { on: false, last: { outcome: "stopped", at: 1, reason: "Stopped.", detail: "" } }),
  ];
  const none = async () => ({ ok: true as const });
  window.matterAgent = agentBridge({
    schedules: {
      snapshot: async () => ({ schedules: held }),
      subscribe: () => () => {},
      add: none,
      update: none,
      remove: none,
      runNow: none,
      continueAt: none,
    },
  });
  await act(async () =>
    root.render(
      <SettingsPane heading="Schedules">
        <SchedulesSettings
          quarks={[]}
          clock={{ format: "24h", locale: "en-GB" }}
          onOpen={() => {}}
        />
      </SettingsPane>,
    ),
  );
  const rows = [...container.querySelectorAll(".schedule-row-words")].map((row) =>
    [...row.children].map((each) => each.textContent),
  );
  const rule = `Checks ${PAGE} every hour`;
  expect(rows).toEqual([
    ["Bread price", rule, "Stopped."],
    ["Bread price", rule],
    ["Bread price", rule, "It didn't find it."],
  ]);
  // Its site is asked for no icon: the clock stands in.
  const icons = [...container.querySelectorAll(".schedule-row-icon")];
  expect(icons.map((icon) => icon.firstElementChild?.tagName)).toEqual(["svg", "svg", "svg"]);
});

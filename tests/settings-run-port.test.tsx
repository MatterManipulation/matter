// @vitest-environment jsdom
// A quark's declared rows on its Settings page read and write through its
// run's one port, the one its windows use: a restart or a Reload binds the
// page anew with them.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { MatterApp } from "../src/renderer/App.tsx";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { LiveUpdate } from "../src/sdk/live-frame.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Reflect.deleteProperty(window, "matter");
});

const clock = (
  run: number,
  status: QuarkDescriptor["status"] = "ready",
  ui = true,
): QuarkDescriptor => ({
  manifest: {
    id: "clock",
    title: "Clock",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    ...(ui ? { renderer: "ui.js" } : {}),
    icon: "icon.svg",
    description: "Clock for tests.",
    operations: [],
    settingRows: [{ key: "chime", kind: "toggle", title: "Chime", help: "Ring.", default: false }],
  },
  installation: "clock",
  revision: "r1",
  enabled: true,
  status,
  run,
  source: { kind: "folder", path: "/quarks/clock" },
  ...(ui ? { rendererUrl: "app://matter/quarks/clock/ui.js" } : {}),
});

/** Main as the page meets it: the quark's runs, what each follows of its
 * settings, and each call, by run. */
function main(ui = true) {
  let push: ((state: MatterState) => void) | undefined;
  let hear: (update: LiveUpdate) => void = () => {};
  const watches: { name: string; member: string; run: number }[] = [];
  const calls: { member: string; run: number; input: unknown }[] = [];
  const state = (quarks: QuarkDescriptor[]): MatterState => ({
    quarks,
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  });
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => state([clock(1, "ready", ui)]),
    subscribe: (listener: (next: MatterState) => void) => {
      push = listener;
      return () => {
        push = undefined;
      };
    },
    appearance: { snapshot: appearanceSnapshot(), save: async () => {}, onChange: () => () => {} },
    subscribeServices: (listener) => {
      hear = listener;
      return () => {};
    },
    watch: async (_quark, _service, member, name, run) => {
      watches.push({ name, member, run });
      return { ok: true };
    },
    unwatch: async () => {},
    call: async (_quark, call) => {
      calls.push({ member: call.member, run: call.run, input: call.input });
      return { ok: true, value: null };
    },
  });
  /** The newest follow of the chime in `run`. */
  const chime = (run: number) =>
    watches.findLast((each) => each.member === "chime" && each.run === run);
  return {
    bridge,
    watches,
    calls,
    chime,
    /** The quark's run sends the chime's value. */
    send: (run: number, value: boolean) =>
      act(async () => {
        const name = chime(run)?.name;
        if (name) hear({ quarkId: "clock", watch: name, frame: { seq: 0, value } });
      }),
    /** Main lost the chime's state in `run`. */
    lose: (run: number) =>
      act(async () => {
        const name = chime(run)?.name;
        if (name)
          hear({
            quarkId: "clock",
            watch: name,
            lost: { code: "LIVE_STATE_LOST", message: "A frame went missing." },
          });
      }),
    restart: async () => {
      await act(async () => push?.(state([clock(1, "stopping")])));
      await act(async () => push?.(state([clock(2)])));
    },
  };
}

const button = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  ) ?? null;
const press = async (element: Element | null) => {
  if (!(element instanceof HTMLElement)) throw new Error("Nothing to press");
  await act(async () => element.click());
};
const chimeSwitch = () =>
  container.querySelector<HTMLElement>('[role="switch"][aria-label="Chime"]');
const tab = (name: string) =>
  [...container.querySelectorAll('[role="tab"]')].find((item) => item.textContent === name) ?? null;

/** Matter, with Clock's Settings page open on its rows. */
async function openRows(server: ReturnType<typeof main>) {
  // As Matter's page has it: Settings' own reads of it, too.
  window.matter = server.bridge;
  await act(async () =>
    root.render(
      <MatterApp bridge={server.bridge} loadQuark={async () => ({ default: defineUi({}) })} />,
    ),
  );
  await act(async () => {});
  const mark = container.querySelector('button[aria-haspopup="menu"]');
  if (mark?.getAttribute("aria-expanded") !== "true") await press(mark);
  await press(button("Settings"));
  // Its page, found by its name: the rail lists Matter's pages alone.
  const search = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      search,
      "Clock",
    );
    search?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(container.querySelector('[role="option"][aria-label="Clock Quark"]'));
  await press(tab("Settings"));
}

test("the rows follow the quark through a restart: they wait, then read and write its new run", async () => {
  const server = main();
  await openRows(server);
  await server.send(1, true);
  expect(chimeSwitch()?.getAttribute("aria-checked")).toBe("true");
  await server.restart();
  // Run 2 follows the chime anew and its value shows; a change goes to run 2.
  expect(server.chime(2)).toBeDefined();
  await server.send(2, false);
  expect(chimeSwitch()?.getAttribute("aria-checked")).toBe("false");
  await press(chimeSwitch());
  expect(server.calls.at(-1)).toMatchObject({ member: "set", run: 2 });
});

test("a setting's state lost is the run's binding lost: Reload binds the page anew, and the row comes back", async () => {
  const server = main();
  await openRows(server);
  await server.send(1, true);
  // One follow of the chime for the run: the page's and the windows' are one.
  expect(server.watches.filter((each) => each.member === "chime")).toHaveLength(1);
  await server.lose(1);
  expect(container.textContent).toContain("A frame went missing.");
  await press(tab("Overview"));
  // Today's page port loses it alone: nothing offers to bind it again.
  expect(button("Reload")).not.toBeNull();
  await press(button("Reload"));
  await press(tab("Settings"));
  expect(server.watches.filter((each) => each.member === "chime")).toHaveLength(2);
  await server.send(1, false);
  expect(chimeSwitch()?.getAttribute("aria-checked")).toBe("false");
});

test("a quark with no UI has its run bound all the same, and its rows read and write through it", async () => {
  const server = main(false);
  await openRows(server);
  await server.send(1, true);
  expect(chimeSwitch()?.getAttribute("aria-checked")).toBe("true");
  await press(chimeSwitch());
  expect(server.calls.at(-1)).toMatchObject({ member: "set", run: 1 });
});

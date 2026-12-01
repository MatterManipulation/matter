// @vitest-environment jsdom
// What the page does with a computer that is away beyond keeping its windows:
// it isn't counted as at work; Matter's conversation doesn't leave it; and
// nothing is sent to it from a card, a new conversation or Try again, each
// gated where its act is.

import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { ComputerAwayContext } from "@matter/ui/host";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { QuarkAgentActivity } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import type { Computer } from "../src/contract/computers.ts";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { matterShownOn } from "../src/renderer/matter-conversation.ts";
import { activeAtom, workingAtom } from "../src/renderer/shell/notices.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import { WaitingDialog } from "../src/renderer/WaitingDialog.tsx";
import { EMPTY_AREA, opened } from "../src/renderer/window-area.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { ApprovalOptions } from "../src/ui/conversation/ApprovalOptions.tsx";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";
import { sessionOn, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};
const MINI = { id: "00000000-0000-4000-8000-0000000000bb", name: "mini", icon: "desktop" as const };
const NOW = 1_800_000_000_000;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

/** `computer`'s connection as the page holds it, its quark agents doing `activity`. */
const heldWith = (
  computer: Computer,
  state: Connection["state"],
  activity: readonly QuarkAgentActivity[] = [],
): Connection => ({
  computer,
  matter: desktopBridge({ computer }),
  agent: agentBridge({
    quarkActivity: { snapshot: async () => [...activity], subscribe: () => () => {} },
  }),
  base: `/computers/${computer.id}`,
  state,
});
const agentOn = (state: "working" | "approval", key: string): QuarkAgentActivity => ({
  owner: { kind: "quark", installation: "code-studio", key, record: `record-${key}` },
  quark: { id: "code", title: "Code" },
  name: key,
  place: "Code",
  engine: "codex",
  activity: { state, since: NOW - 60_000 },
});

test("only a computer that answers now is at work: one away keeps what waits on the person, and nothing it said was working", async () => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  const activity = [agentOn("working", "fix"), agentOn("approval", "ask")];
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [heldWith(STUDIO, { kind: "live" }, activity)])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(workingAtom));
  onTestFinished(registry.mount(activeAtom));
  await act(async () => {});
  expect(registry.get(workingAtom)).toBe(true);
  expect(registry.get(activeAtom).map((each) => each.name)).toEqual(["Code · ask", "Code · fix"]);
  // Away, on the same bridges: what it said stays, and none of it works.
  registry.update(connectionsAtom, ({ all }) =>
    connections(
      null,
      all.map((each): Connection => ({ ...each, state: { kind: "away" } })),
    ),
  );
  await act(async () => {});
  expect(registry.get(workingAtom)).toBe(false);
  expect(registry.get(activeAtom).map((each) => each.name)).toEqual(["Code · ask"]);
});

const linked = (state: "working" | "input"): AgentView =>
  viewOf({
    session: sessionOn("claude"),
    linked: [
      {
        helper: {
          kind: "helper",
          parent: { kind: "computer", device: "mac", tree: "a".repeat(32) },
          helper: "b".repeat(32),
        },
        from: "mac",
        description: "Review",
        engine: "codex",
        asks: [],
        standing: { state, since: NOW },
      },
    ],
  });
const helped = sessionOn("claude", {
  helpersWorking: true,
  activity: { state: "waiting", since: NOW },
});
test.each([
  ["Matter's agent rests", viewOf({ session: sessionOn("claude") }), false],
  ["only a subagent of Matter's agent works", viewOf({ session: helped }), true],
  ["a subagent another computer started waits on the person", linked("input"), false],
  ["a subagent another computer started works", linked("working"), true],
])("while %s, whether the mark works", async (_, view, works) => {
  const connection = {
    ...heldWith(STUDIO, { kind: "live" }),
    agent: agentBridge({ view: async () => view }),
  };
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [connection])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(workingAtom));
  await act(async () => {});
  expect(registry.get(workingAtom)).toBe(works);
});

test("Matter's conversation unpinned shows the first computer the page holds, in the roster's order, away or not", () => {
  const area = opened(EMPTY_AREA, "conversation");
  const studio = heldWith(STUDIO, { kind: "away" });
  const mini = heldWith(MINI, { kind: "live" });
  // The Studio first on the roster, and gone away: still the Studio.
  const shown = matterShownOn(area, connections(null, [studio, mini]));
  expect(shown.kind === "on" && shown.connection.computer.id).toBe(STUDIO.id);
  // A page with a computer of its own shows its own.
  const own = ownConnection(
    desktopBridge({ computer: { id: HERE, name: "mac", icon: "desktop" } }),
    undefined,
  );
  const here = matterShownOn(area, connections(own, [studio, mini]));
  expect(here.kind === "on" && here.connection.computer.id).toBe(HERE);
});

const asked: ConfirmationRequest = {
  id: "deploy",
  title: "Deploy the site?",
  rows: [],
  confirmLabel: "Deploy",
  caller: { kind: "person" },
  requester: { id: "board", installation: "board", title: "Board" },
  askedAt: 1,
};
const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent === label,
  );

test("a request the person started isn't cancelled while its computer is away: nothing it holds is answered", async () => {
  const answers: unknown[] = [];
  await act(async () =>
    root.render(
      <ComputerAwayContext value>
        <ConfirmationForm
          request={asked}
          answer={async (resolution) => {
            answers.push(resolution);
            return { ok: true };
          }}
          armed={false}
          openLink={() => {}}
        />
      </ComputerAwayContext>,
    ),
  );
  expect(button("Cancel")?.disabled).toBe(true);
  await act(async () => button("Cancel")?.click());
  await act(async () => container.querySelector("form")?.requestSubmit());
  expect(answers).toEqual([]);
});

test("an approval's note opened before its computer went away answers nothing by Enter, as its buttons don't", async () => {
  const picked: unknown[] = [];
  const draw = (armed: boolean) =>
    act(async () =>
      root.render(
        <ApprovalOptions
          about="asked"
          approval={{
            id: "a1",
            askedAt: 1,
            title: "Run rm -rf build",
            toolKind: "execute",
            input: "rm -rf build",
            options: [
              { id: "yes", name: "Allow", kind: "allow_once" },
              { id: "no", name: "Decline", kind: "reject_once" },
            ],
          }}
          armed={armed}
          answer={async (option, note) => {
            picked.push([option, note]);
            return true;
          }}
        />,
      ),
    );
  await draw(true);
  const decline = [...container.querySelectorAll<HTMLButtonElement>("button")].find((each) =>
    each.textContent?.startsWith("Decline and say why"),
  );
  await act(async () => decline?.click());
  const note = container.querySelector<HTMLInputElement>("input");
  expect(note).not.toBeNull();
  // Its computer goes away with the note open: the card is held.
  await draw(false);
  await act(async () => {
    note?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
  });
  expect(picked).toEqual([]);
});

test("the person's own request on a computer away is put away when dismissed, never cancelled there", async () => {
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(null, [heldWith(STUDIO, { kind: "away" })])],
    ],
  });
  onTestFinished(() => registry.dispose());
  const answered: unknown[] = [];
  const later: boolean[] = [];
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        <WaitingDialog
          items={[
            { kind: "confirmation", id: asked.id, askedAt: 1, request: asked, computer: STUDIO.id },
          ]}
          iconOf={() => undefined}
          answer={async (_item, resolution) => {
            answered.push(resolution);
            return { ok: true };
          }}
          approve={async () => false}
          reply={async () => false}
          onLater={() => void later.push(true)}
          go={() => {}}
          shows={() => false}
          top={60}
        />
      </RegistryContext.Provider>,
    ),
  );
  const close = document.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]');
  expect(close).not.toBeNull();
  await act(async () => close?.click());
  expect(answered).toEqual([]);
  expect(later).toEqual([true]);
});

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEvent, QuarkAgentActivity } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import { activeConversations } from "../src/renderer/conversation-activity.ts";
import { MatterMenu } from "../src/renderer/MatterMenu.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = 1_800_000_000_000;
const installed = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  signIn: { state: "idle" },
} as const;
const matter: AgentView = {
  engines: {
    claude: installed,
    codex: installed,
    opencode: installed,
    pi: installed,
    antigravity: installed,
  },
  session: {
    engine: "claude",
    auth: { state: "unknown" },
    connection: { state: "ready" },
    options: [],
    running: true,
    queued: [],
    commands: [],
    questions: [],
    approvals: [],
    activity: { state: "approval", since: NOW - 40_000 },
  },
};
const owner = {
  kind: "quark",
  installation: "code-one",
  key: "fix",
  record: "record-one",
} as const;
const code: QuarkAgentActivity = {
  owner,
  quark: { id: "code", title: "Code" },
  name: "Fix navigation",
  place: "Code",
  engine: "codex",
  activity: { state: "working", since: NOW - 180_000 },
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const menuItem = (name: string) =>
  container.querySelector<HTMLButtonElement>(`[role="menuitem"][aria-label="${name}"]`);
const rows = () => [
  ...container.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Conversations"] [role="menuitem"][aria-label]',
  ),
];
async function show(view: AgentView | null = matter, activity: QuarkAgentActivity[] = [code]) {
  let pushView: ((next: AgentEvent) => void) | undefined;
  const opened: unknown[] = [];
  const asked: unknown[] = [];
  const closed: boolean[] = [];
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge()}
        agent={agentBridge({
          view: async () => view,
          subscribe: (next) => {
            pushView = next;
            return () => {};
          },
          quarkActivity: {
            snapshot: async () => activity,
            subscribe: () => () => {},
          },
        })}
      >
        <MatterMenu
          summary={{
            items: [],
            tone: "ok",
            title: "Ready",
            issues: 0,
            changing: 0,
            worst: undefined,
            needUpdate: 0,
            changes: undefined,
          }}
          heading={{ line: "Ready", tone: "ok", attention: false }}
          needs={{}}
          open={() => false}
          arrangement="floating"
          onArrangement={() => {}}
          onQuark={() => {}}
          onSetUp={() => {}}
          onSettings={() => {}}
          onMarketplace={() => {}}
          onConversation={() => {}}
          onActiveConversation={(owner) => opened.push(owner)}
          onFarAsk={(helper, computer) => asked.push([helper, computer])}
          onAddQuarks={() => {}}
          updates={0}
          onUpdates={() => {}}
          matterUpdates={[]}
          close={() => closed.push(true)}
          onSearch={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  return {
    opened,
    asked,
    closed,
    view: (next: AgentView) =>
      act(async () => {
        if (!pushView) throw new Error("Not listening");
        pushView({ type: "view", view: next });
      }),
  };
}

test("Matter waiting precedes a quark working, with names, states and elapsed times; each whole row opens its owner", async () => {
  const shown = await show();
  expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual([
    "Matter, Pending approval",
    "Code · Fix navigation, Working",
  ]);
  expect(menuItem("Matter, Pending approval")?.textContent).toContain("Pending approval 40s");
  expect(menuItem("Code · Fix navigation, Working")?.textContent).toContain("Working 3m");
  await act(async () => menuItem("Code · Fix navigation, Working")?.click());
  await act(async () => menuItem("Matter, Pending approval")?.click());
  expect(shown.opened).toEqual([owner, { kind: "matter" }]);
  expect(shown.closed).toEqual([true, true]);
});

test("only a confirmation's exact conversation waits, and several requests remain one row", () => {
  const request: ConfirmationRequest = {
    id: "confirm",
    title: "Write",
    rows: [],
    confirmLabel: "Write",
    askedAt: NOW - 20_000,
    requester: { id: "code", title: "Code", installation: "code-one" },
    caller: { kind: "quark-agent", quark: "Code", name: "Fix", conversation: owner },
  };
  const another = { ...code, owner: { ...owner, record: "record-two" }, name: "Another life" };
  const result = activeConversations(
    null,
    [another, code],
    [request, { ...request, id: "confirm-two", askedAt: NOW - 10_000 }],
  );
  expect(result.map(({ name, state, since }) => ({ name, state, since }))).toEqual([
    { name: "Code · Fix navigation", state: "approval", since: NOW - 20_000 },
    { name: "Code · Another life", state: "working", since: NOW - 180_000 },
  ]);
  // A later confirmation cannot restart the time already spent on an approval.
  expect(
    activeConversations(
      null,
      [{ ...code, activity: { state: "approval", since: NOW - 40_000 } }],
      [request],
    )[0]?.since,
  ).toBe(NOW - 40_000);
});

test("a helper another computer started here says its engine, whose computer, its state; waiting, its press opens its card, nothing else", async () => {
  const shown = await show();
  const helper = {
    kind: "helper",
    parent: {
      kind: "computer",
      device: "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60",
      tree: "c".repeat(32),
    },
    helper: "c".repeat(32),
  } as const;
  await shown.view({
    ...matter,
    linked: [
      {
        helper,
        from: "Matter on studio",
        description: "Fix the build",
        engine: "codex",
        asks: [],
        standing: { state: "approval", since: NOW - 20_000 },
      },
    ],
  });
  const row = menuItem("Codex · from Matter on studio, Pending approval");
  expect(row?.textContent).toContain("Pending approval 20s");
  await act(async () => row?.click());
  // Its ask is answered on the card, which the press brings up at it.
  expect(shown.asked).toEqual([[helper, expect.any(String)]]);
  expect(shown.opened).toEqual([]);
  expect(shown.closed).toEqual([true]);
});

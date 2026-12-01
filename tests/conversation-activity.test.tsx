// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentEvent, QuarkAgentActivity } from "../src/agent/bridge.ts";
import type { AgentView } from "../src/agent/view.ts";
import { ConversationActivity } from "../src/renderer/ConversationActivity.tsx";
import { activeConversations } from "../src/renderer/conversation-activity.ts";
import { MatterMenu } from "../src/renderer/MatterMenu.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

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
async function show(
  view: AgentView | null = matter,
  activity: QuarkAgentActivity[] = [code],
  onWaiting?: () => void,
) {
  let push: ((next: QuarkAgentActivity[]) => void) | undefined;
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
            subscribe: (next) => {
              push = next;
              return () => {};
            },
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
          {...(onWaiting ? { onWaiting } : {})}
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
    push: (next: QuarkAgentActivity[]) =>
      act(async () => {
        if (!push) throw new Error("Not listening");
        push(next);
      }),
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

test("one waiting on its subagents stays among those at work, in a word of its own", async () => {
  const helping = {
    ...code,
    owner: { ...owner, key: "survey" },
    name: "Survey",
    activity: { state: "waiting", since: NOW - 120_000 },
  } satisfies QuarkAgentActivity;
  await show(null, [helping, code]);
  const working = container.querySelector('fieldset[aria-label="Working"]');
  expect(
    [...(working?.querySelectorAll("[role=menuitem]") ?? [])].map((row) =>
      row.getAttribute("aria-label"),
    ),
  ).toEqual(["Code · Fix navigation, Working", "Code · Survey, Waiting"]);
  expect(menuItem("Code · Survey, Waiting")?.textContent).toContain("Waiting 2m");
  expect(container.querySelector('[aria-label="Needs you"]')).toBeNull();
});

test("a conversation that waits is said once: by its row, not by the status line too", async () => {
  await show(matter, [code], () => {});
  expect(menuItem("Matter, Pending approval")).not.toBeNull();
  expect(menuItem("Answer what waits for you")).toBeNull();
});

test("the status line still says what waits when no listed conversation does", async () => {
  await show(null, [code], () => {});
  expect(menuItem("Code · Fix navigation, Working")).not.toBeNull();
  expect(menuItem("Answer what waits for you")).not.toBeNull();
});

test("finished conversations disappear on a push and leave no heading or empty message", async () => {
  const shown = await show();
  await shown.push([{ ...code, activity: undefined }]);
  expect(menuItem("Code · Fix navigation, Working")).toBeNull();
  if (!matter.session) throw new Error("Session missing");
  await shown.view({
    ...matter,
    session: { ...matter.session, activity: undefined, running: false },
  });
  expect(container.querySelector('[aria-label="Conversations"]')).toBeNull();
  expect(container.textContent).not.toContain("Needs you");
  expect(container.textContent).not.toContain("Working");
});

test("six rows show first and Show N more reveals the rest without opening a conversation", async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({
    ...code,
    owner: { ...owner, key: `thread-${index}` },
    name: `Thread ${index}`,
  }));
  const shown = await show(null, many);
  expect(rows()).toHaveLength(6);
  const more = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (button) => button.textContent === "Show 2 more",
  );
  expect(more?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => more?.click());
  expect(rows()).toHaveLength(8);
  expect(shown.opened).toEqual([]);
  expect(shown.closed).toEqual([]);
  const less = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (button) => button.textContent === "Show less",
  );
  await act(async () => less?.click());
  expect(rows()).toHaveLength(6);
});

test("failed turns have their own group and a new state for the same agent updates its row", async () => {
  const shown = await show(null, [code]);
  await shown.push([
    { ...code, name: "Navigation", activity: { state: "failed", since: NOW - 18_000 } },
  ]);
  expect(menuItem("Code · Navigation, Failed")?.textContent).toContain("Failed 18s");
  expect(container.querySelector('[aria-label="Needs you"]')).toBeNull();
  expect(container.querySelector('fieldset[aria-label="Failed"]')?.textContent).toContain(
    "Navigation",
  );
  expect(menuItem("Code · Fix navigation, Working")).toBeNull();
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

test("elapsed labels follow the clock and catch up when the page becomes visible", async () => {
  vi.restoreAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const conversations = activeConversations(null, [code], []).map((each) => ({
    ...each,
    computer: "here",
  }));
  await act(async () =>
    root.render(
      <ConversationActivity conversations={conversations} onOpen={() => {}} onFarAsk={() => {}} />,
    ),
  );
  expect(menuItem("Code · Fix navigation, Working")?.textContent).toContain("Working 3m");
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(menuItem("Code · Fix navigation, Working")?.textContent).toContain("Working 4m");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(menuItem("Code · Fix navigation, Working")?.textContent).toContain("Working 4m");
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(menuItem("Code · Fix navigation, Working")?.textContent).toContain("Working 5m");
});

test("on home a row is its sign, its name alone, its computer and its time, with a word only where its heading doesn't say it", async () => {
  const asking = { ...code, owner: { ...owner, key: "ask" }, name: "Ask", place: undefined };
  const conversations = activeConversations(
    matter.session,
    [
      code,
      { ...asking, name: "Survey", activity: { state: "waiting", since: NOW - 120_000 } },
      {
        ...asking,
        owner: { ...owner, key: "failed" },
        name: "Broken",
        activity: { state: "failed", since: NOW - 18_000 },
      },
    ],
    [],
  ).map((each) => ({ ...each, computer: "studio" }));
  await act(async () =>
    root.render(
      <ConversationActivity
        conversations={conversations}
        computerOf={() => ({ name: "Studio", icon: "server" })}
        onOpen={() => {}}
        onFarAsk={() => {}}
      />,
    ),
  );
  expect(
    rows().map((row) => [
      row.querySelector(".nucleus-conversation-place")?.textContent,
      row.querySelector(".nucleus-conversation-says")?.textContent,
      row.querySelector(".matter-computer-mark")?.getAttribute("aria-label"),
      row.querySelector(".nucleus-conversation-state")?.textContent,
    ]),
  ).toEqual([
    ["Matter", "Pending approval", "Studio", "40s"],
    ["Broken", undefined, "Studio", "18s"],
    ["Fix navigation", undefined, "Studio", "3m"],
    ["Survey", undefined, "Studio", "Waiting 2m"],
  ]);
  // Whose it is, where and how it stands are still read.
  expect(rows()[2]?.getAttribute("aria-label")).toBe("Code · Fix navigation, Studio, Working");
});

test("a row opens its quark window at the conversation's remembered place", async () => {
  const { MatterApp } = await import("../src/renderer/App.tsx");
  const { saveArea } = await import("../src/home/window-area.ts");
  const { started } = await import("../src/renderer/window-area.ts");
  const { defineUi } = await import("../src/sdk/ui.ts");
  const { defineViews, viewsManifest } = await import("../src/sdk/views.ts");
  const Schema = await import("effect/Schema");
  const views = defineViews({
    main: { title: "Code", params: Schema.Struct({}) },
    thread: { title: "Thread", params: Schema.Struct({ id: Schema.String }) },
  });
  const { WindowRouteContext } = await import("../src/ui/host.tsx");
  const { useContext, useEffect } = await import("react");
  const { layoutStubs } = await import("./message-box-fixture.ts");
  layoutStubs();
  HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
  function View() {
    const route = useContext(WindowRouteContext);
    const id = (route?.location?.params as { id?: string } | undefined)?.id;
    useEffect(() => {
      if (id === "fix") {
        if (route?.location) route.name?.("Navigation review", route.location);
        return route?.drawn?.(owner);
      }
    }, [id, route]);
    return (
      <>
        <p>{id === "fix" ? "Fix conversation" : "Code home"}</p>
        <button type="button" onClick={() => route?.navigate({ view: "main", params: {} })}>
          Leave conversation
        </button>
      </>
    );
  }
  const area = started([quarkWindow("code")]);
  saveArea({ ...area, places: { "quark:code": { view: "thread", params: { id: "fix" } } } });
  const desktop = desktopBridge({
    state: async () => ({
      quarks: [
        {
          manifest: {
            id: "code",
            title: "Code",
            version: "1",
            kit: "2026.11.30.05",
            description: "Code",
            icon: "icon.svg",
            operations: [],
            renderer: "ui.js",
            window: { width: 600, height: 400 },
            views: viewsManifest(views),
          },
          installation: owner.installation,
          revision: "r1",
          status: "ready",
          enabled: true,
          run: 1,
          source: { kind: "folder", path: "/code" },
          rendererUrl: "app://matter/quarks/code/ui.js",
        },
      ],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    }),
  });
  await act(async () =>
    root.render(
      <MatterApp
        bridge={desktop}
        agentBridge={agentBridge({
          quarkActivity: { snapshot: async () => [code], subscribe: () => () => {} },
        })}
        loadQuark={async () => ({
          default: defineUi({ views, components: { main: View, thread: View } }),
        })}
      />,
    ),
  );
  expect(container.textContent).toContain("Fix conversation");
  const firstMark = container.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  await act(async () => firstMark?.click());
  expect(menuItem("Code · Navigation review, Working")).not.toBeNull();
  await act(async () => firstMark?.click());
  const leave = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Leave conversation",
  );
  await act(async () => leave?.click());
  expect(container.textContent).toContain("Code home");
  const mark = container.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  await act(async () => mark?.click());
  await act(async () => menuItem("Code · Fix navigation, Working")?.click());
  expect(container.textContent).toContain("Fix conversation");
  expect(container.textContent).not.toContain("Code home");
  localStorage.clear();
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

// @vitest-environment jsdom
// The waiting card, the install card and the notice card with two computers
// held: each card reads and acts on its own computer, whichever is in front.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge, AgentRequest, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import type { QuestionView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { noticeCardAtom } from "../src/renderer/shell/notices.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import { shownOn, started } from "../src/renderer/window-area.ts";
import type { AgentControlsBridge, AgentPersonAct } from "../src/sdk/agent-controls.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { DesktopBridge, QuarksSnapshot, ShownConversation } from "../src/sdk/desktop.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { intoDraft } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";
import {
  agentBridge,
  desktopBridge,
  matterConversation,
  noQuarkChanges,
} from "./bridge-fixture.ts";
import { boxText, layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const MATTER = { kind: "matter" } as const;

const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
/** What Board's window draws of its builder's conversation: what it asks, as the test sets it. */
let builderAsks: QuarkAgentWaiting | undefined;
const boardUi: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      board: () => (
        <>
          <p>The board</p>
          {builderAsks && (
            <PendingPanel
              onOpenLink={() => {}}
              calls={new Map()}
              asks={builderAsks.approvals.map((approval) => ({
                request: { owner: builderAsks?.owner ?? MATTER, kind: "approval", approval },
              }))}
            />
          )}
        </>
      ),
    },
  }),
};
/** Board, whose agents' "tidy" needs its allowed action "Tidy the board". */
const board = (installation: string): QuarkDescriptor => ({
  manifest: {
    id: "board",
    title: "Board",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "matter/backend.mjs" },
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    views: viewsManifest(views),
    description: "A board for tests.",
    permissions: [{ id: "tidy", title: "Tidy the board" }],
    operations: [
      {
        name: "tidy",
        member: "tidy",
        title: "Tidy",
        description: "Tidies the board",
        service: "board.agent",
        effect: "write",
        permission: "tidy",
        inputSchema: { type: "object" },
      },
    ],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
});

/** A computer's Matter with Board, every allowed action off: what is asked
 * of it, and ways to tell the page what it holds. */
function computer(
  id: string,
  name: string,
  quarks: Partial<QuarksSnapshot> = {},
  more: Partial<AgentBridge> = {},
  unseen: UnseenNotification[] = [],
) {
  const asked: AgentRequest[] = [];
  const acts: { owner: ConversationAddress; act: AgentPersonAct }[] = [];
  const permissions: [string, string, boolean][] = [];
  const confirmations = new Set<(requests: ConfirmationRequest[]) => void>();
  const agents = new Set<(waiting: QuarkAgentWaiting[]) => void>();
  const shown = new Set<(shown: ShownConversation) => void>();
  const state: MatterState = {
    quarks: [board(`board-${name}`)],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  const changes: QuarksSnapshot = { installed: [], building: [], failed: [], ...quarks };
  const matter: DesktopBridge = desktopBridge({
    computer: { id, name, icon: "desktop" },
    state: async () => state,
    setPermission: async (installation, _revision, action, on) => {
      permissions.push([installation, action, on]);
    },
    onShowConversation: (listener) => {
      shown.add(listener);
      return () => shown.delete(listener);
    },
    quarks: { ...noQuarkChanges, snapshot: async () => changes },
    notifications: {
      snapshot: async () => ({ unseen, allowed: {} }),
      subscribe: () => () => {},
      inFront: async () => {},
      seen: async () => {},
      allow: async () => {},
      onShow: () => () => {},
    },
    confirmations: {
      snapshot: async () => [],
      subscribe(next) {
        confirmations.add(next);
        return () => confirmations.delete(next);
      },
      resolve: async () => ({ ok: true }),
    },
  });
  const agent: AgentBridge = agentBridge({
    request: async (request) => {
      asked.push(request);
      return { ok: true };
    },
    act: async (owner, done) => {
      acts.push({ owner, act: done });
      return { ok: true };
    },
    quarkAgents: {
      snapshot: async () => [],
      subscribe(next) {
        agents.add(next);
        return () => agents.delete(next);
      },
    },
    ...more,
  });
  const tell =
    <T,>(listeners: Set<(value: T) => void>) =>
    (value: T) =>
      act(async () => {
        for (const listener of listeners) listener(value);
      });
  return {
    matter,
    agent,
    asked,
    acts,
    permissions,
    ask: tell(confirmations),
    agentsAsk: tell(agents),
    showConversation: tell(shown),
  };
}
type Computer = ReturnType<typeof computer>;

const reached = (there: Computer): Connection => ({
  computer: there.matter.computer,
  matter: there.matter,
  agent: there.agent,
  base: `/computers/${there.matter.computer.id}`,
  state: { kind: "live" },
});

/** What Board's builder on `installation` asks: to tidy, which its action allows. */
const tidying = (installation: string, askedAt = 1): QuarkAgentWaiting => ({
  owner: { kind: "quark", installation, key: "builder", record: "life-1" },
  quark: { id: "board", title: "Board" },
  name: "Builder",
  approvals: [
    {
      id: "tidy-1",
      askedAt,
      title: "tidy",
      mcp: { server: MATTER_SERVER, tool: "tidy" },
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  ],
  questions: [],
});

const deploy = (askedAt: number, id = "deploy"): ConfirmationRequest => ({
  id,
  title: `Deploy ${id}?`,
  rows: [],
  confirmLabel: "Deploy",
  requester: { id: "board", installation: "board", title: "Board" },
  askedAt,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  builderAsks = undefined;
  layoutStubs();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const card = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
const buttonIn = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  ) ?? null;
const armed = () => act(async () => vi.advanceTimersByTime(700));

/** The Mac's own window with the Studio reached. */
async function both(mac: Computer, studio: Computer) {
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        loadQuark={async () => boardUi}
      />,
    ),
  );
  await act(async () => {});
}

test("an approval is its own computer's, and allowing it turns no allowed action on: Matter's own card does that", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  // The Studio's Board in sight, whose builder's ask shows in full under the mark.
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await both(mac, studio);
  await studio.agentsAsk([tidying("board-studio")]);
  expect(card()?.textContent).not.toContain("is off");
  expect(buttonIn(card(), "Turn on and allow")).toBeNull();
  await armed();
  await act(async () => buttonIn(card(), "Allow")?.click());
  await act(async () => {});
  expect(studio.permissions).toEqual([]);
  expect(mac.permissions).toEqual([]);
  expect(studio.acts.map(({ act }) => act)).toEqual([
    { op: "answer", approval: "tidy-1", option: "yes" },
  ]);
  expect(mac.acts).toEqual([]);
});

test("a card from another computer never takes the one in front from under the person, though older by its own clock", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  await both(mac, studio);
  await mac.ask([deploy(10, "site")]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy site?");
  // The Studio comes back with an ask its clock says is older.
  await studio.ask([deploy(1, "docs")]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy site?");
  expect(card()?.querySelector('[role="status"]')?.textContent).toBe("2 of 2");
  // Answered, the card goes on to what waits.
  await armed();
  await act(async () => buttonIn(card(), "Deploy")?.click());
  await mac.ask([]);
  expect(card()?.querySelector(".waiting-title")?.textContent).toBe("Deploy docs?");
});

test("a system notification's Open opens Matter's conversation on the computer whose Matter showed it, the other's window in front", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  await both(mac, studio);
  await mac.showConversation({ kind: "matter" });
  await act(async () => {});
  const opened = (asked: AgentRequest[]) => asked.filter((each) => each.type === "open").length;
  expect(opened(mac.asked)).toBe(1);
  expect(opened(studio.asked)).toBe(0);
});

test("an install card's row acts on its own computer: Ask Matter to fix drafts there, and another computer's update isn't offered on it", async () => {
  const notes = {
    id: "notes",
    installation: "installation-notes",
    title: "Notes",
    version: "1.0.0",
    summary: "Notes.",
    enabled: true,
    revision: "a".repeat(64),
    source: {
      kind: "git" as const,
      url: "https://example.org/quarks",
      ref: "main",
      path: "notes",
      commit: "0".repeat(40),
      tree: "b".repeat(40),
    },
    update: { commit: "1".repeat(40) },
  };
  const rebuild = (id: string) => ({
    id,
    quark: "notes",
    title: "Notes",
    kind: "rebuild" as const,
    by: "matter" as const,
    source: notes.source,
    reason: "Needs an update for this Matter",
    problem: { code: "QUARK_NEEDS_UPDATE", message: "Needs an update for this Matter" },
  });
  const mac = computer(HERE, "mac", { installed: [notes], failed: [rebuild("mac-notes")] });
  const studio = computer(STUDIO, "studio", {
    installed: [notes],
    failed: [
      rebuild("studio-notes"),
      {
        id: "studio-board",
        quark: "board",
        title: "Board",
        kind: "install",
        by: "agent",
        source: { kind: "folder", path: "/quarks/board" },
        reason: "Its build failed",
        problem: { code: "QUARK_BUILD_FAILED", message: "Its build failed" },
      },
    ],
  });
  await both(mac, studio);
  await act(async () => {});
  // The Mac's own update is offered on its row; the Studio's same quark, none.
  expect(buttonIn(document, "Update Notes · mac")).not.toBeNull();
  expect(buttonIn(document, "Update Notes · studio")).toBeNull();
  // The Mac in front, the Studio's failure is asked of Matter on the Studio.
  await act(async () => buttonIn(document, "Ask Matter to fix Board · studio")?.click());
  await act(async () => {});
  expect(keptDraft(STUDIO, MATTER).text).toContain("Its build failed");
  expect(keptDraft(HERE, MATTER).text).toBe("");
  expect(studio.asked.some((each) => each.type === "open")).toBe(true);
  expect(mac.asked.some((each) => each.type === "open")).toBe(false);
});

test("putting a notice card away clears its own computer's card alone: the other's shows next", async () => {
  const notice = (id: string, at: number, installation: string): UnseenNotification => ({
    id,
    at,
    quark: { id: "board", title: "Board", installation },
    notification: { title: `Board says ${id}` },
  });
  const said = (unseen: UnseenNotification) => {
    let show: ((shown: UnseenNotification) => void) | undefined;
    const matter = desktopBridge({
      computer: {
        id: unseen.quark.installation === "board-mac" ? HERE : STUDIO,
        name: "x",
        icon: "desktop",
      },
      notifications: {
        snapshot: async () => ({ unseen: [unseen], allowed: {} }),
        subscribe: () => () => {},
        inFront: async () => {},
        seen: async () => {},
        allow: async () => {},
        onShow: (listener) => {
          show = listener;
          return () => {
            show = undefined;
          };
        },
      },
    });
    return { matter, show: () => show?.(unseen) };
  };
  const mac = said(notice("m", 1, "board-mac"));
  const studio = said(notice("s", 2, "board-studio"));
  const held = (matter: DesktopBridge): Connection => ({
    computer: matter.computer,
    matter,
    agent: agentBridge(),
    base: "",
    state: { kind: "live" },
  });
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, deviceOf(desktopBridge(), undefined)],
      [connectionsAtom, connections(held(mac.matter), [held(studio.matter)])],
    ],
  });
  const stop = registry.mount(noticeCardAtom);
  await act(async () => {});
  // Each computer's Matter said to show its own.
  mac.show();
  studio.show();
  await act(async () => {});
  expect(registry.get(noticeCardAtom)?.id).toBe("s");
  registry.set(noticeCardAtom, null);
  expect(registry.get(noticeCardAtom)?.id).toBe("m");
  stop();
});

test("Open on the card's second ask of a conversation out of sight brings that ask to the front of its panel, on its computer", async () => {
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio");
  const command = (id: string, input: string, askedAt: number) => ({
    id,
    askedAt,
    title: input,
    toolKind: "execute" as const,
    input,
    options: [{ id: "yes", name: "Allow", kind: "allow_once" as const }],
  });
  builderAsks = {
    ...tidying("board-studio"),
    approvals: [command("a1", "echo one", 1), command("a2", "echo two", 2)],
  };
  await both(mac, studio);
  await studio.agentsAsk([builderAsks]);
  // No window of Board: a line, which steps to the second and opens it.
  const line = () => document.querySelector<HTMLElement>(".waiting-line");
  expect(line()?.textContent).toContain("echo one");
  await act(async () => buttonIn(line(), "Next request")?.click());
  expect(line()?.textContent).toContain("echo two");
  await act(async () => buttonIn(line(), "Open")?.click());
  await act(async () => {});
  const panel = document.querySelector('[aria-label="Waiting for your answer"]');
  expect(panel?.querySelector(".conversation-pending-body")?.textContent).toContain("echo two");
});

test("another computer's Matter conversation, shown while a first Send is on its way, is drawn from its own: its box, its sends", async () => {
  const there = matterConversation();
  const here = matterConversation();
  // The Studio's agent takes the message, and its journal hasn't told of it yet.
  there.answer = () => new Promise(() => {});
  const view = viewOf({
    engines: {
      claude: INSTALLED,
      codex: INSTALLED,
      opencode: INSTALLED,
      pi: INSTALLED,
      antigravity: INSTALLED,
    },
    session: sessionOn("claude"),
  });
  there.view(view);
  here.view(view);
  const mac = computer(HERE, "mac", {}, { view: async () => view, conversation: here.group });
  const studio = computer(
    STUDIO,
    "studio",
    {},
    { view: async () => view, conversation: there.group },
  );
  saveArea(
    shownOn(started(["conversation", quarkWindow("board", 1, STUDIO)]), "conversation", STUDIO),
  );
  intoDraft(STUDIO, MATTER, "Tidy the inbox");
  intoDraft(HERE, MATTER, "Not yet");
  await both(mac, studio);
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  await act(async () => mark?.click());
  await act(async () => buttonIn(document, "Ask Matter")?.click());
  await act(async () => {});
  const window = () =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
      each.querySelector(".conversation-window"),
    );
  const choose = async (from: string, to: string) => {
    const name = window()?.querySelector<HTMLElement>(`button[aria-label="Computer: ${from}"]`);
    await act(async () => name?.click());
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((each) =>
      each.textContent?.startsWith(to),
    );
    await act(async () => row?.click());
    await act(async () => {});
  };
  const sends = (of: typeof here) => of.asked.filter((each) => each.op === "send").length;
  const box = () => messageBox(window() ?? document, "Message Matter");
  const studioBox = await box();
  await press(studioBox, "Enter");
  await act(async () => {});
  expect([sends(there), sends(here)]).toEqual([1, 0]);
  await choose("studio", "mac");
  const macBox = await box();
  expect(boxText(macBox)).toBe("Not yet");
  expect([sends(there), sends(here)]).toEqual([1, 0]);
  // Both are read by now: each is drawn anew, none over where the other was left.
  const transcript = () => window()?.querySelector(".conversation-transcript");
  const macs = transcript();
  expect(macs).not.toBeNull();
  await choose("mac", "studio");
  expect(boxText(await box())).toBe("");
  expect(transcript()).not.toBe(macs);
  expect([sends(there), sends(here)]).toEqual([1, 0]);
});

test("a notice lights the tile of its own computer's quark, never another computer's copy", async () => {
  const notice = (installation: string): UnseenNotification => ({
    id: `notice-${installation}`,
    at: 1,
    quark: { id: "board", title: "Board", installation },
    notification: { title: "The board moved" },
  });
  // The Studio's Board told the person something; the menu's Board is the Mac's.
  const mac = computer(HERE, "mac");
  const studio = computer(STUDIO, "studio", {}, {}, [notice("board-studio")]);
  await both(mac, studio);
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  // With no window open the menu shows by itself.
  if (mark?.getAttribute("aria-expanded") !== "true") await act(async () => mark?.click());
  const tile = () => document.querySelector<HTMLElement>(".nucleus-tile");
  expect(tile()?.getAttribute("aria-label")).toBe("Board");
  expect(tile()?.dataset.tone).toBeUndefined();
});

/** What the Studio's agents ask here, on this computer's own window: a
 * helper of a tree the Studio started here waiting on an approval, and a
 * quark's call of the Studio's agent asking the person. */
const STUDIO_DEVICE = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
const farHelper = {
  owner: {
    kind: "helper",
    parent: { kind: "computer", device: STUDIO_DEVICE, tree: "c".repeat(32) },
    helper: "c".repeat(32),
  },
  name: "Write a note",
  from: "Matter on Studio",
  approvals: [
    {
      id: "edit-1",
      askedAt: 1,
      title: "Edit a file",
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  ],
  questions: [],
} as const;
const studiosDelete: ConfirmationRequest = {
  ...deploy(2, "scratch"),
  title: "Delete “Scratch”?",
  confirmLabel: "Delete",
  caller: { kind: "computer", name: "Matter on Studio", device: STUDIO_DEVICE },
};

const NO_AGENT = viewOf({
  engines: {
    claude: INSTALLED,
    codex: INSTALLED,
    opencode: INSTALLED,
    pi: INSTALLED,
    antigravity: INSTALLED,
  },
});
test.each([
  ["with no agent chosen here", NO_AGENT],
  ["with an agent chosen here", viewOf({ session: sessionOn("codex") })],
] as const)(
  "what another computer's agents ask here shows its card on this computer's own window, %s",
  async (_case, view) => {
    const conversation = matterConversation();
    conversation.view(view);
    // Matter's conversation in sight, as the person left it.
    saveArea(started(["conversation"]));
    const tower = computer(
      HERE,
      "tower",
      {},
      { view: async () => view, conversation: conversation.group },
    );
    await act(async () =>
      root.render(
        <MatterApp
          bridge={tower.matter}
          agentBridge={tower.agent}
          loadQuark={async () => boardUi}
        />,
      ),
    );
    await act(async () => {});
    expect(document.querySelector(".conversation-window")).not.toBeNull();
    await tower.agentsAsk([farHelper as unknown as QuarkAgentWaiting]);
    expect(card()?.textContent).toContain("Edit a file");
    expect(card()?.textContent).toContain("from Matter on Studio");
    await tower.agentsAsk([]);
    await tower.ask([studiosDelete]);
    expect(card()?.textContent).toContain("Delete “Scratch”?");
    expect(card()?.textContent).toContain("an agent from Matter on Studio");
  },
);

/** Matter's conversation of each computer ready on Claude, the window open
 * on the Studio's, the Studio's agent asking `questions`, and its side
 * questions those the test opens: what reached the Studio's side questions'
 * close, and a way between the two. */
async function conversationsOfBoth(questions: QuestionView[] = []) {
  const there = matterConversation();
  const here = matterConversation();
  const engines = {
    claude: INSTALLED,
    codex: INSTALLED,
    opencode: INSTALLED,
    pi: INSTALLED,
    antigravity: INSTALLED,
  };
  const ready = viewOf({ engines, session: sessionOn("claude") });
  here.view(ready);
  there.view(viewOf({ engines, session: sessionOn("claude", { running: true, questions }) }));
  const side = { kind: "side", side: "1".repeat(32) } as const;
  const closed: unknown[] = [];
  // Main answers the side question at its own address.
  const studioConversation: AgentControlsBridge["conversation"] = {
    ...there.group,
    snapshot: async (to) => {
      const read = await there.group.snapshot(to);
      return read.ok && to.kind === "side" ? { ...read, address: side } : read;
    },
  };
  const mac = computer(HERE, "mac", {}, { view: async () => ready, conversation: here.group });
  const studio = computer(
    STUDIO,
    "studio",
    {},
    {
      view: async () => ready,
      conversation: studioConversation,
      side: {
        open: async () => ({ ok: true, conversation: side }),
        close: async (address) => {
          closed.push(address);
          return { ok: true };
        },
      },
    },
  );
  saveArea(shownOn(started(["conversation"]), "conversation", STUDIO));
  await both(mac, studio);
  const window = () =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
      each.querySelector(".conversation-window"),
    );
  const choose = async (from: string, to: string) => {
    const name = window()?.querySelector<HTMLElement>(`button[aria-label="Computer: ${from}"]`);
    await act(async () => name?.click());
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((each) =>
      each.textContent?.startsWith(to),
    );
    await act(async () => row?.click());
    await act(async () => {});
  };
  return { there, studio, side, closed, window, choose };
}

test("a side question open on one computer's Matter conversation is there again after a switch to another and back, and closes with the window", async () => {
  const { side, closed, window, choose } = await conversationsOfBoth();
  const box = await messageBox(window() ?? document, "Message Matter");
  await writeIn(box, "/side");
  await press(box, "Enter");
  await act(async () => {});
  const panel = () => window()?.querySelector('aside[aria-label="Side question"]');
  expect(panel()).not.toBeNull();
  await choose("studio", "mac");
  expect(panel()).toBeNull();
  await choose("mac", "studio");
  expect(panel()).not.toBeNull();
  expect(closed).toEqual([]);
  await act(async () => buttonIn(window(), "Close Matter · studio")?.click());
  await act(async () => {});
  expect(window()).toBeUndefined();
  expect(closed).toEqual([side]);
});

test("what the person typed into a question waiting on one computer is there after a switch to another and back, until they answer it", async () => {
  const question: QuestionView = {
    id: "q1",
    kind: "form",
    askedAt: Date.now(),
    message: "What should the quark be called?",
    fields: [
      { key: "name", title: "Name", required: true, kind: "text" },
      {
        key: "storage",
        title: "Storage",
        required: false,
        kind: "choice",
        options: [
          { value: "file", title: "A file" },
          { value: "pg", title: "Postgres" },
        ],
      },
    ],
  };
  const { there, studio, window, choose } = await conversationsOfBoth([question]);
  const name = () =>
    window()?.querySelector<HTMLInputElement>('[aria-label="Waiting for your answer"] input');
  await act(async () => {
    const input = name();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Books");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await choose("studio", "mac");
  expect(name()).toBeNull();
  await choose("mac", "studio");
  expect(name()?.value).toBe("Books");
  // Answered, its draft goes with it: the same question asked again starts empty.
  await armed();
  await act(async () => buttonIn(window(), "Send")?.click());
  expect(studio.acts.map(({ act }) => act.op)).toEqual(["reply"]);
  const engines = {
    claude: INSTALLED,
    codex: INSTALLED,
    opencode: INSTALLED,
    pi: INSTALLED,
    antigravity: INSTALLED,
  };
  await act(async () => there.view(viewOf({ engines, session: sessionOn("claude") })));
  expect(name()).toBeNull();
  await act(async () =>
    there.view(viewOf({ engines, session: sessionOn("claude", { questions: [question] }) })),
  );
  expect(name()?.value).toBe("");
});

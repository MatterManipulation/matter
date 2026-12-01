// @vitest-environment jsdom
// A window whose computer goes away and comes back, as the Mac's own window
// draws the Studio's: it stays on its last drawing, says so after two seconds,
// refuses what is asked of the Studio at once, and on its return goes on in
// the same place over the new connection. The page is told as the reach
// tells it (`reach.test.ts` and `kept-away-door.test.ts` see the reach and
// the door do so over real sockets, which jsdom can't hold).
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { QuarkWindowContext } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentBridge, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import type { ComputersView } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { didntAnswer, notSent } from "../src/renderer/reach.ts";
import { KeptConversationsRow } from "../src/renderer/settings/ChatSettings.tsx";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { opened, started, type WindowArea } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { problemOf } from "../src/sdk/errors.ts";
import type { ScheduleView } from "../src/sdk/schedules.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { forgetLostAnswers } from "../src/ui/conversation/lost-answers.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { WAIT_HELD_MS, WAIT_SHOWN_AFTER_MS } from "../src/ui/shown-wait.ts";
import { INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge, matterConversation, noSchedules } from "./bridge-fixture.ts";
import { keeping } from "./kept-fixture.ts";
import { layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";
import { answering, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};

/** Each time Board's view was mounted: drawn anew, it would count again. */
let mounts = 0;
/** Each run port Board's view was drawn on: bound anew, there would be two. */
const ports = new Set<unknown>();
const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
/** Board's view: what it last heard of a press, from its run's port. */
function BoardView() {
  const port = useContext(QuarkWindowContext);
  ports.add(port);
  const [said, setSaid] = useState("nothing yet");
  useEffect(() => {
    mounts += 1;
  }, []);
  const mark = async () => {
    const result = await port?.call("board", "mark", {}, new AbortController().signal);
    setSaid(result?.ok ? "marked" : (result?.error.code ?? "failed"));
  };
  return (
    <div>
      <p>The board</p>
      <button type="button" onClick={() => void mark()}>
        Mark it
      </button>
      <output aria-label="Board said">{said}</output>
    </div>
  );
}
const boardUi: QuarkUiModule = { default: defineUi({ views, components: { board: BoardView } }) };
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
    operations: [],
  },
  installation,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/quarks/board" },
  rendererUrl: "/quarks/board/ui.js?revision=r1",
});

/** Board's builder on the Studio, asking what `asks` says. */
const builder = (asks: Partial<QuarkAgentWaiting>): QuarkAgentWaiting => ({
  owner: { kind: "quark", installation: "board-studio", key: "builder", record: "life-1" },
  quark: { id: "board", title: "Board" },
  name: "Builder",
  approvals: [],
  questions: [],
  ...asks,
});
const naming = {
  id: "name",
  askedAt: 1,
  kind: "form" as const,
  message: "What should the board be called?",
  fields: [{ key: "name", title: "Name", required: true, kind: "text" as const }],
};

/**
 * The Studio's Matter, its conversation and what its builder asks, and the
 * page's connections to it: each `connection()` a new one, with bridges of
 * its own, as each socket the reach opens has. `retire` does to the latest
 * what the reach does to a socket it gives up: everything asked of it after
 * is refused at once (`notSent`).
 */
function theStudio(
  schedules: ScheduleView[] = [],
  boardStatus: QuarkDescriptor["status"] = "ready",
) {
  const calls: unknown[] = [];
  const conversation = matterConversation();
  const ready = viewOf({
    engines: {
      claude: INSTALLED,
      codex: INSTALLED,
      opencode: INSTALLED,
      pi: INSTALLED,
      antigravity: INSTALLED,
    },
    session: sessionOn("claude"),
  });
  conversation.view(ready);
  conversation.entries([{ kind: "start", id: "start", at: 1, turn: "t", engine: "claude" }]);
  conversation.entries([
    { kind: "agent", id: "reply", at: 2, turn: "t", engine: "claude", text: "The plan is ready" },
  ]);
  let waiting: QuarkAgentWaiting[] = [];
  const toWaiting = new Set<(waiting: QuarkAgentWaiting[]) => void>();
  let snapshots = 0;
  let retired: (() => void) | undefined;
  let state: MatterState = {
    quarks: [{ ...board("board-studio"), status: boardStatus } as QuarkDescriptor],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  /** Who hears the latest connection's state pushes. */
  let toState = new Set<(state: MatterState) => void>();
  /** What a new connection's state read waits on: nothing, unless held. */
  let stateRead: Promise<void> = Promise.resolve();
  let answerState = () => {};
  const connection = (): Connection => {
    let gone = false;
    retired = () => {
      gone = true;
    };
    const heard = new Set<(state: MatterState) => void>();
    toState = heard;
    const away = () => Promise.reject(notSent(STUDIO));
    const read = stateRead;
    const matter: DesktopBridge = desktopBridge({
      computer: STUDIO,
      state: () => (gone ? away() : read.then(() => state)),
      subscribe: (listener) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
      call: async (_quark, call) => {
        if (gone) return away();
        calls.push(call.member);
        return { ok: true, value: null };
      },
    });
    const agent: AgentBridge = agentBridge({
      view: () => (gone ? away() : Promise.resolve(ready)),
      conversation: {
        ...conversation.group,
        snapshot: (target) => {
          if (gone) return away();
          snapshots += 1;
          return conversation.group.snapshot(target);
        },
        request: (to, request) => (gone ? away() : conversation.group.request(to, request)),
      },
      quarkAgents: {
        snapshot: () => (gone ? away() : Promise.resolve(waiting)),
        // A socket given up hears nothing more.
        subscribe(next) {
          const heard = (now: QuarkAgentWaiting[]) => {
            if (!gone) next(now);
          };
          toWaiting.add(heard);
          return () => toWaiting.delete(heard);
        },
      },
      act: async () => (gone ? away() : { ok: true }),
      schedules: { ...noSchedules, snapshot: async () => ({ schedules }) },
    });
    return {
      computer: STUDIO,
      matter,
      agent,
      base: `/computers/${STUDIO.id}`,
      state: { kind: "live" },
    };
  };
  return {
    calls,
    conversation,
    connection,
    snapshots: () => snapshots,
    retire: () => retired?.(),
    /** Its Matter lists no quark from now on, as one starting or stopping
     * its host may, and pushes it. */
    noQuarks: () =>
      act(async () => {
        state = { ...state, quarks: [], hostStatus: "starting" } as MatterState;
        for (const listener of toState) listener(state);
      }),
    /** The next connections' state reads wait until `answer` is called. */
    holdState: () => {
      stateRead = new Promise((done) => {
        answerState = done;
      });
      return () =>
        act(async () => {
          stateRead = Promise.resolve();
          answerState();
        });
    },
    /** Board's run there, as its Matter says it from now on, and pushes it. */
    quarkStatus: (status: QuarkDescriptor["status"], run = 1) =>
      act(async () => {
        state = {
          ...state,
          quarks: [{ ...board("board-studio"), status, run } as QuarkDescriptor],
        };
        for (const listener of toState) listener(state);
      }),
    asks: (next: QuarkAgentWaiting[]) =>
      act(async () => {
        waiting = next;
        for (const listener of toWaiting) listener(next);
      }),
  };
}
type Studio = ReturnType<typeof theStudio>;

/** The page's registry, to tell it what the reach would. */
let registry: AtomRegistry.AtomRegistry | undefined;
function Held() {
  registry = useContext(RegistryContext);
  return null;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  forgetLostAnswers();
  layoutStubs();
  mounts = 0;
  ports.clear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const settle = () => act(async () => {});
/** Time passing on the page's clock. */
const pass = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** Board's window and Matter's conversation, both on the Studio. */
const BOTH: WindowArea = (() => {
  const area = opened(started([quarkWindow("board", 1, STUDIO.id)]), "conversation");
  return { ...area, computers: { ...area.computers, conversation: STUDIO.id } };
})();

/** The Mac's own window holding the Studio over `studio`'s first connection. */
/** The Mac's roster of other computers, the Studio on it, which the test changes. */
function macRoster() {
  let listed: ComputersView = {
    ok: true,
    computers: [{ ...STUDIO, origin: "https://studio.example.ts.net:4000" }],
  };
  const listeners = new Set<(view: ComputersView) => void>();
  return {
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => listed,
      onChange: (listener: (view: ComputersView) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      // The Studio is reached only as the test says.
      ticket: () => new Promise<never>(() => {}),
    },
    /** The Studio removed here, by another way than this page's Settings. */
    removed: () =>
      act(async () => {
        listed = { ok: true, computers: [] };
        for (const listener of listeners) listener(listed);
      }),
  };
}

async function draw(
  studio: Studio,
  area: WindowArea = BOTH,
  roster = macRoster(),
  macAgent = agentBridge(),
) {
  const mac = desktopBridge({
    computer: { id: HERE, name: "mac", icon: "desktop" },
    computers: roster.computers,
  });
  const device = deviceOf(mac, macAgent);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(mac, macAgent), [studio.connection()])}
        starting={[[windowAreaAtom, area]]}
      >
        <Held />
        <MatterWorkspace device={device} loadQuark={async () => boardUi} />
      </ShellAtoms>,
    ),
  );
  await settle();
  await settle();
}

/** What the reach tells the page as the Studio's socket is given up. */
const goneAway = (studio: Studio) => {
  const tried: number[] = [];
  studio.retire();
  return act(async () => {
    registry?.set(factsAtom, {
      [STUDIO.id]: {
        reach: { kind: "unreachable" },
        trying: false,
        asked: false,
        tryNow: () => void tried.push(tried.length),
      },
    });
    registry?.update(connectionsAtom, ({ here, all }) =>
      connections(
        here,
        all
          .filter((each) => each !== here)
          .map((each): Connection => ({ ...each, state: { kind: "away" } })),
      ),
    );
  });
};

/** What the reach tells the page as the Studio is back, over a new connection. */
const backAgain = async (studio: Studio) => {
  await act(async () => {
    registry?.set(factsAtom, { [STUDIO.id]: { reach: { kind: "connected" } } });
    registry?.update(connectionsAtom, ({ here }) => connections(here, [studio.connection()]));
  });
  await settle();
};

const windowWith = (selector: string) =>
  [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
    each.querySelector(selector),
  );
const boardWindow = () => windowWith(".quark-window");
const conversationWindow = () => windowWith(".conversation-window");
const button = (scope: ParentNode | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (each) => each.getAttribute("aria-label") === label || each.textContent === label,
  );
/** Each message waiting to send, as its row reads: its words, then its line. */
const waitingRows = () =>
  [...container.querySelectorAll<HTMLElement>(".conversation-waiting-message")].map(
    (row) =>
      `${row.querySelector(".conversation-waiting-text")?.textContent}|${row.querySelector(".conversation-waiting-line")?.textContent}`,
  );
const awayLines = () =>
  [...container.querySelectorAll<HTMLElement>("[data-away-status]:not([data-leaving])")].map(
    (each) => each.textContent,
  );
const AWAY = "Not reachableTry now";
const TRYING = "ReconnectingTry now";

test("a window whose computer goes away stays as it was drawn; after two seconds its header badge says so with advice in a popover; what is asked of it then is refused at once, and a message goes back into the box", async () => {
  const studio = theStudio();
  await draw(studio);
  expect(boardWindow()?.textContent).toContain("The board");
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  expect(mounts).toBe(1);

  // Sent as the socket was given up, before the page drew it: surely not
  // sent, so back into the box whole, with why, and never "May not have reached".
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Half a thought");
  studio.retire();
  await press(box, "Enter");
  await settle();
  expect(box.value).toBe("Half a thought");
  expect(conversationWindow()?.textContent).toContain("studio isn't reachable. Nothing was sent.");
  expect(conversationWindow()?.textContent).not.toContain("May not have reached");
  expect(studio.conversation.asked.filter((each) => each.op === "send")).toEqual([]);

  // Away: every window stays on its last drawing, nothing drawn anew.
  await goneAway(studio);
  expect(boardWindow()?.textContent).toContain("The board");
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  expect(mounts).toBe(1);
  // A moment's drop says nothing; two seconds of one say so in the header chrome.
  await pass(1_999);
  expect(awayLines()).toEqual([]);
  await pass(1);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  // Polite live region announces the status once without moving focus.
  expect(boardWindow()?.querySelector('[aria-live="polite"]')?.textContent).toBe(
    "studio isn't reachable.",
  );
  // Pressing the header badge opens the check advice in a popover, closed by Escape.
  const awayButton = boardWindow()?.querySelector<HTMLButtonElement>(".away-chrome-badge--warn");
  expect(awayButton?.getAttribute("aria-expanded")).toBe("false");
  await act(async () => awayButton?.click());
  expect(awayButton?.getAttribute("aria-expanded")).toBe("true");
  expect(boardWindow()?.querySelector(".away-chrome-popover")?.textContent).toContain(
    "Check Matter there and Tailscale on both.",
  );
  await act(async () => awayButton?.click());
  expect(awayButton?.getAttribute("aria-expanded")).toBe("false");
  // Board's press is refused at once, as surely not sent.
  await act(async () => button(boardWindow(), "Mark it")?.click());
  await settle();
  expect(boardWindow()?.querySelector('[aria-label="Board said"]')?.textContent).toBe(
    "COMPUTER_AWAY",
  );
  expect(studio.calls).toEqual([]);
  // Sent while away, it waits for the Studio, never sent (`waiting-messages` below).
  await writeIn(box, "Half a thought, and more");
  await press(box, "Enter");
  expect(box.value).toBe("");
  expect(waitingRows()).toEqual(["Half a thought, and more|Waits for studio"]);
  expect(studio.conversation.asked.filter((each) => each.op === "send")).toEqual([]);
});

/** What Board's window holds now: its view's words, or the window's own. */
const boardShows = () =>
  [...container.querySelectorAll<HTMLElement>('[role="dialog"]')]
    .map((each) => each.textContent ?? "")
    .find((each) => each.startsWith("Board") || each.includes("The board")) ?? "";

test("Board's run ends as the Studio goes, in that order: the window is never blank, and says where the Studio stands", async () => {
  const studio = theStudio();
  await draw(studio);
  expect(boardWindow()?.textContent).toContain("The board");
  // Its Matter stops its quarks, then its socket goes.
  await studio.quarkStatus("stopping");
  const seen = [boardShows()];
  await goneAway(studio);
  seen.push(boardShows());
  await pass(2_000);
  seen.push(boardShows());
  for (const each of seen) expect(each.replace(/^Board( · studio)?/u, "").trim()).not.toBe("");
  expect(seen.at(-1)).toContain("studio isn't reachable");
});

test("the Studio back and gone again before Board is ready: its window says where the Studio stands, never empty, and back once more it draws Board again", async () => {
  const studio = theStudio();
  await draw(studio);
  await goneAway(studio);
  await pass(2_000);
  // Back over a new connection, Board still starting there after its quit.
  await studio.quarkStatus("starting", 2);
  await backAgain(studio);
  const seen = [boardShows()];
  // And gone again before Board is ready.
  await goneAway(studio);
  seen.push(boardShows());
  await pass(2_000);
  seen.push(boardShows());
  for (const each of seen) expect(each.replace(/^Board( · studio)?/u, "").trim()).not.toBe("");
  expect(seen.at(-1)).toContain("studio isn't reachable");
  await studio.quarkStatus("ready", 2);
  await backAgain(studio);
  await settle();
  expect(boardWindow()?.textContent).toContain("The board");
});

test("the Studio back over a new connection whose state isn't read yet: Board's window stays as it was drawn, never empty, until its state answers", async () => {
  const studio = theStudio();
  await draw(studio);
  await goneAway(studio);
  await pass(2_000);
  const answer = studio.holdState();
  await backAgain(studio);
  expect(boardShows()).toContain("The board");
  await answer();
  await settle();
  expect(boardShows()).toContain("The board");
});

test("away, a computer this page was connected to keeps one line through the tries its reach begins; Try now says it connects at once, and holds that its minimum", async () => {
  const studio = theStudio();
  await draw(studio);
  await goneAway(studio);
  await pass(2_000);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  // As the shell keeps it: a Try now, wherever pressed, is a try asked for.
  const trying = (now: boolean, asked = false): Promise<void> =>
    act(async () =>
      registry?.set(factsAtom, {
        [STUDIO.id]: {
          reach: { kind: "unreachable" },
          trying: now,
          asked,
          tryNow: () => void trying(true, true),
        },
      }),
    );
  // Tries its reach began, short or long, change no word.
  await trying(true);
  await pass(WAIT_SHOWN_AFTER_MS * 4);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  await trying(false);
  await pass(WAIT_HELD_MS);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  // Try now pressed, even while a try its reach began is under way: Try now
  // stays mounted and busy in place (keeping focus), the words say the try
  // as it is announced, never "Not reachable" beside it, it holds its
  // minimum, and announces the failed try once it settles.
  await trying(true);
  const tryBtn = conversationWindow()?.querySelector<HTMLButtonElement>(
    'button[aria-label="Try studio now"]',
  );
  await act(async () => {
    tryBtn?.focus();
    tryBtn?.click();
  });
  expect(awayLines()).toEqual([TRYING, TRYING]);
  expect(document.activeElement).toBe(tryBtn);
  expect(tryBtn?.getAttribute("aria-busy")).toBe("true");
  expect(conversationWindow()?.querySelector('[aria-live="polite"]')?.textContent).toBe(
    "Reconnecting to studio…",
  );
  await trying(false);
  expect(tryBtn?.getAttribute("aria-busy")).toBe("true");
  await pass(WAIT_HELD_MS);
  expect(awayLines()).toEqual([AWAY, AWAY]);
  expect(tryBtn?.getAttribute("aria-busy")).toBeNull();
  expect(document.activeElement).toBe(tryBtn);
  expect(conversationWindow()?.querySelector('[aria-live="polite"]')?.textContent).toBe(
    "studio still isn't reachable.",
  );
});

test("just lost, a computer reads as reconnecting, one steady badge with stepping dots and nothing to press, through every try", async () => {
  const studio = theStudio();
  await draw(studio);
  await goneAway(studio);
  const reconnecting = (trying: boolean) =>
    act(async () =>
      registry?.set(factsAtom, {
        [STUDIO.id]: { reach: { kind: "reconnecting" }, trying, asked: false, tryNow: () => {} },
      }),
    );
  await reconnecting(false);
  await pass(2_000);
  const RECONNECTING = "Reconnecting";
  expect(awayLines()).toEqual([RECONNECTING, RECONNECTING]);
  for (const now of [true, false, true, false]) {
    await reconnecting(now);
    await pass(WAIT_SHOWN_AFTER_MS + WAIT_HELD_MS);
    expect(awayLines()).toEqual([RECONNECTING, RECONNECTING]);
  }
  expect(container.querySelector('button[aria-label="Try studio now"]')).toBeNull();
});

test("reconnecting back within the badge's hold keeps the stepping dots instead of flashing the warning dot, then announces back once", async () => {
  const studio = theStudio();
  await draw(studio);
  await goneAway(studio);
  await act(async () =>
    registry?.set(factsAtom, {
      [STUDIO.id]: {
        reach: { kind: "reconnecting" },
        trying: false,
        asked: false,
        tryNow: () => {},
      },
    }),
  );
  await pass(2_000);
  const workingDots = () => [
    ...container.querySelectorAll<HTMLElement>(
      "[data-away-status]:not([data-leaving]) .matter-working",
    ),
  ];
  const warnDots = () => [
    ...container.querySelectorAll<HTMLElement>(
      "[data-away-status]:not([data-leaving]) .matter-status-dot",
    ),
  ];
  expect(awayLines()).toEqual(["Reconnecting", "Reconnecting"]);
  expect(workingDots()).toHaveLength(2);
  expect(warnDots()).toHaveLength(0);
  // Studio comes back before the badge's minimum hold ends: the held badge keeps its stepping dots.
  await pass(100);
  await backAgain(studio);
  expect(awayLines()).toEqual(["Reconnecting", "Reconnecting"]);
  expect(workingDots()).toHaveLength(2);
  expect(warnDots()).toHaveLength(0);
  await pass(WAIT_HELD_MS);
  expect(awayLines()).toEqual([]);
  // Live region announces once when Studio is back.
  expect(boardWindow()?.querySelector('[aria-live="polite"]')?.textContent).toBe("studio is back.");
});

test("back, the same windows go on over the new connection: nothing drawn anew, no Starting between, and what is asked reaches it", async () => {
  const studio = theStudio();
  await draw(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await goneAway(studio);
  await pass(2_000);
  const before = studio.snapshots();
  const seen: string[] = [];
  const watching = new MutationObserver(() => seen.push(container.textContent ?? ""));
  watching.observe(container, { subtree: true, childList: true, characterData: true });
  await backAgain(studio);
  watching.disconnect();
  expect(seen.some((text) => text.includes("Starting Board"))).toBe(false);
  // Its line, just shown, stays its minimum, then goes.
  await pass(WAIT_HELD_MS);
  expect(awayLines()).toEqual([]);
  expect(mounts).toBe(1);
  // The run's one port, which took the new bridge.
  expect(ports.size).toBe(1);
  expect(boardWindow()?.textContent).toContain("The board");
  // Matter's conversation is the same one, its box the same element.
  expect(await messageBox(conversationWindow() ?? container, "Message Matter")).toBe(box);
  // The conversation is read again over the new connection, its rows kept meanwhile.
  expect(studio.snapshots()).toBeGreaterThan(before);
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  // Board's run is bound over the new bridge: its press reaches the Studio.
  await act(async () => button(boardWindow(), "Mark it")?.click());
  await settle();
  expect(studio.calls).toEqual(["mark"]);
  expect(boardWindow()?.querySelector('[aria-label="Board said"]')?.textContent).toBe("marked");
});

const card = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
const nameField = () => card()?.querySelector<HTMLInputElement>("input");
const typeName = (text: string) =>
  act(async () => {
    const field = nameField();
    if (!field) throw new Error("No field on the card");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a card's half-typed answer stays through a drop, its Send waiting; back, it sends while that question still waits there", async () => {
  const studio = theStudio();
  await draw(studio, started([quarkWindow("board", 1, STUDIO.id)]));
  await studio.asks([builder({ questions: [naming] })]);
  await pass(700);
  await typeName("Spring");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(false);
  await goneAway(studio);
  // His words stay, and nothing can answer meanwhile.
  expect(nameField()?.value).toBe("Spring");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(true);
  await typeName("Spring board");
  // Back, the Studio still asks: the same card, his words, and Send.
  await backAgain(studio);
  await pass(700);
  expect(nameField()?.value).toBe("Spring board");
  expect(button(card() ?? undefined, "Send")?.disabled).toBe(false);
});

test("a card whose question was answered elsewhere meanwhile is gone once its computer is back, and never answers it again", async () => {
  const studio = theStudio();
  await draw(studio, started([quarkWindow("board", 1, STUDIO.id)]));
  await studio.asks([builder({ questions: [naming] })]);
  await pass(700);
  await typeName("Spring");
  await goneAway(studio);
  expect(card()).not.toBeNull();
  // Answered on the Studio itself while this page was away.
  await studio.asks([]);
  await backAgain(studio);
  expect(card()).toBeNull();
});

test("a message of unknown outcome offers no Send again while its computer is away, and a try refused as away leaves it as it was: never back in the box to go twice", async () => {
  const studio = theStudio();
  // The Studio's agent fails it on its way: it may be there.
  studio.conversation.answer = async () => ({
    ok: false,
    problem: { code: "AGENT_REQUEST_FAILED", message: "The agent didn't say whether it took it." },
  });
  await draw(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Ship it");
  await press(box, "Enter");
  await settle();
  const sends = () => studio.conversation.asked.filter((each) => each.op === "send");
  expect(sends()).toHaveLength(1);
  expect(button(conversationWindow(), "Send again")).toBeDefined();
  // Pressed as the socket was given up, before the page drew it: this try
  // didn't go, so the first's outcome is still unknown, and it stays so.
  studio.retire();
  await act(async () => button(conversationWindow(), "Send again")?.click());
  await settle();
  expect(sends()).toHaveLength(1);
  expect(box.value).toBe("");
  expect(conversationWindow()?.textContent).toContain("The agent didn't say whether it took it.");
  // Known away: nothing offers Send again.
  await goneAway(studio);
  expect(button(conversationWindow(), "Send again")).toBeUndefined();
});

/** A send that was on its way as the Studio's socket was given up: the page
 * marks the Studio away, then the send hears it wasn't answered. */
async function lostOnItsWay(studio: Studio, words: string) {
  let lose: (() => void) | undefined;
  studio.conversation.answer = () =>
    new Promise((done) => {
      lose = () => done({ ok: false, problem: problemOf(didntAnswer(STUDIO)) });
    });
  await draw(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, words);
  await press(box, "Enter");
  await settle();
  await goneAway(studio);
  await act(async () => lose?.());
  await settle();
  studio.conversation.answer = async () => ({ ok: true });
  return box;
}
const alerts = () =>
  [...(conversationWindow()?.querySelectorAll<HTMLElement>('[role="alert"]') ?? [])].map(
    (each) => each.textContent,
  );

test("a message the Studio didn't answer waits for it, as waiting and not failed, and back it goes again by itself under the same ID", async () => {
  const studio = theStudio();
  await lostOnItsWay(studio, "Ship it");
  expect(sends(studio)).toHaveLength(1);
  // It may be there: nothing takes it back into the box or away.
  expect(waitingRows()).toEqual(["Ship it|Waits for studio"]);
  expect(waitingAct("Edit")).toBeUndefined();
  expect(waitingAct("Remove")).toBeUndefined();
  expect(alerts().join()).not.toContain("didn't answer");
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(2);
  expect(sends(studio)[1]).toEqual(sends(studio)[0]);
  expect(waitingRows()).toEqual([]);
});

test("a message the Studio didn't answer that its conversation holds once read again is sent, and nothing sends it again", async () => {
  const studio = theStudio();
  await lostOnItsWay(studio, "Ship it");
  const [sent] = sends(studio);
  studio.conversation.entries([
    {
      kind: "user",
      id: (sent as { id: string }).id,
      at: Date.now(),
      text: "Ship it",
      delivery: { state: "accepted", turn: "t2" },
    },
  ]);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([sent]);
  expect(waitingRows()).toEqual([]);
  expect(alerts().join()).not.toContain("didn't answer");
});

test("a message the Studio didn't answer, refused there as it goes again, goes no more by itself: it says why, with Send again", async () => {
  const studio = theStudio();
  await lostOnItsWay(studio, "Ship it");
  studio.conversation.answer = async () => ({
    ok: false,
    problem: { code: "AGENT_JOURNAL_FAILED", message: "Matter couldn't save this conversation." },
  });
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(2);
  expect(alerts().join()).toContain("Matter couldn't save this conversation.");
  expect(button(conversationWindow(), "Send again")).toBeDefined();
  await goneAway(studio);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(2);
});

test("a message the Studio didn't answer goes again at most twice; then it says so, with Send again", async () => {
  const studio = theStudio();
  await lostOnItsWay(studio, "Ship it");
  studio.conversation.answer = async () => ({
    ok: false,
    problem: problemOf(didntAnswer(STUDIO)),
  });
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(3);
  expect(new Set(sends(studio).map((each) => (each as { id: string }).id)).size).toBe(1);
  expect(waitingRows()).toEqual([]);
  expect(alerts().join()).toContain("studio didn't answer.");
  await goneAway(studio);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(3);
  studio.conversation.answer = async () => ({ ok: true });
  await act(async () => button(conversationWindow(), "Send again")?.click());
  await settle();
  expect(sends(studio)).toHaveLength(4);
});

test("on a phone, Matter's conversation keeps the computer it first showed, the roster's first, though it goes away and another answers", async () => {
  const studio = theStudio();
  const mini: Connection = {
    computer: { id: "00000000-0000-4000-8000-0000000000bb", name: "mini", icon: "desktop" },
    matter: desktopBridge({
      computer: { id: "00000000-0000-4000-8000-0000000000bb", name: "mini", icon: "desktop" },
    }),
    agent: agentBridge(),
    base: "/computers/00000000-0000-4000-8000-0000000000bb",
    state: { kind: "live" },
  };
  // The phone's roster: the Studio first, held first whichever answered first
  // (`reachersAtom` keeps the roster's order, `computers-order.test.ts`).
  const phone = scriptedPhone([
    answering({ ...STUDIO, origin: "https://studio.example.ts.net:4000" }),
    answering({ ...mini.computer, origin: "https://mini.example.ts.net:4000" }),
  ]);
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(null, [studio.connection(), mini])}
        starting={[[windowAreaAtom, opened(started([]), "conversation")]]}
      >
        <Held />
        <MatterWorkspace device={device} loadQuark={async () => boardUi} />
      </ShellAtoms>,
    ),
  );
  await settle();
  await settle();
  expect(registry?.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  await goneAway(studio);
  await settle();
  expect(registry?.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
});

/** The person's words sent from Matter's box while the Studio is away. */
async function typedAway(studio: Studio, words: string) {
  await draw(studio);
  await goneAway(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, words);
  await press(box, "Enter");
  return box;
}
/** One of a waiting row's acts, by its words. */
const waitingAct = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>(".conversation-waiting-message button")].find(
    (each) => each.textContent === label,
  );
const sends = (studio: Studio) => studio.conversation.asked.filter((each) => each.op === "send");

test("Send while its computer is away makes a message that waits, last, saying for whom: nothing leaves the page", async () => {
  const studio = theStudio();
  const box = await typedAway(studio, "Ship it");
  expect(box.value).toBe("");
  expect(waitingRows()).toEqual(["Ship it|Waits for studio"]);
  expect(sends(studio)).toEqual([]);
  // Drawn after the conversation, not in it.
  expect(conversationWindow()?.textContent?.indexOf("Ship it")).toBeGreaterThan(
    conversationWindow()?.textContent?.indexOf("The plan is ready") ?? 0,
  );
});

test("back, read again and in front, with nothing new: it goes by itself, once, under its own ID", async () => {
  const studio = theStudio();
  await typedAway(studio, "Ship it");
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toHaveLength(1);
  const [sent] = sends(studio);
  // The journal holds it: it leaves the outbox, and nothing sends it again.
  studio.conversation.entries([
    {
      kind: "user",
      id: "any",
      at: Date.now(),
      text: "Ship it",
      delivery: { state: "accepted", turn: "t2" },
    },
  ]);
  await settle();
  expect(waitingRows()).toEqual([]);
  await goneAway(studio);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([sent]);
});

test.each([
  [
    "another device's message",
    {
      kind: "user",
      id: "other",
      at: 5,
      text: "From the laptop",
      delivery: { state: "accepted", turn: "t3" },
    },
  ],
  ["a turn's end", { kind: "turn", id: "t3", at: 5, outcome: "completed" }],
] as const)(
  "back after %s came meanwhile: it waits for the person, saying how long, with Send, Edit and Remove",
  async (_name, came) => {
    const studio = theStudio();
    const box = await typedAway(studio, "Ship it");
    // On the Studio meanwhile, as another device or its agent made it.
    studio.conversation.entries([came as never]);
    await backAgain(studio);
    await settle();
    expect(sends(studio)).toEqual([]);
    const [row] = waitingRows();
    expect(row).toMatch(
      /^Ship it\|Waited .+\. The conversation went on meanwhile, so it wasn't sent\.$/,
    );
    const acts = () =>
      [...container.querySelectorAll(".conversation-waiting-message button")].map(
        (each) => each.textContent,
      );
    expect(acts()).toEqual(["Send", "Edit", "Remove"]);
    // Edit: back into the box whole, waiting no more.
    await act(async () => waitingAct("Edit")?.click());
    await settle();
    expect(box.value).toBe("Ship it");
    expect(waitingRows()).toEqual([]);
    expect(sends(studio)).toEqual([]);
  },
);

test("Clear while the Studio is away: its windows show where it stands, nothing of what was said; the message waiting in its box stays, and back, the windows are live again and it goes", async () => {
  const studio = theStudio();
  const at = keeping();
  await at.kept.load();
  const mac = desktopBridge({
    computer: { id: HERE, name: "mac", icon: "desktop" },
    computers: macRoster().computers,
  });
  const macAgent = agentBridge();
  // The Mac's window as a phone keeps what it draws: Clear in its Settings.
  const device = { ...deviceOf(mac, macAgent), kept: at.kept };
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(mac, macAgent), [studio.connection()])}
        starting={[[windowAreaAtom, BOTH]]}
      >
        <Held />
        <MatterWorkspace device={device} loadQuark={async () => boardUi} />
        <KeptConversationsRow kept={at.kept} />
      </ShellAtoms>,
    ),
  );
  await settle();
  await settle();
  await goneAway(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Ship it");
  await press(box, "Enter");
  expect(waitingRows()).toEqual(["Ship it|Waits for studio"]);
  await pass(2_000);

  const clear = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Clear",
  );
  await act(async () => clear?.click());
  await settle();
  const windows = () =>
    [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].map((each) => each.textContent);
  // Each window of the Studio says where it stands, and nothing it drew.
  expect(windows().join("|")).not.toContain("The plan is ready");
  expect(windows().join("|")).not.toContain("The board");
  expect(windows().filter((each) => each?.includes("studio isn't reachable"))).toHaveLength(2);
  // The page still holds the Studio, away.
  expect(registry?.get(connectionsAtom).all.map((each) => each.state.kind)).toEqual([
    "live",
    "away",
  ]);

  await backAgain(studio);
  await settle();
  expect(conversationWindow()?.textContent).toContain("The plan is ready");
  expect(boardWindow()?.textContent).toContain("The board");
  // The message that waited goes, once.
  expect(sends(studio)).toHaveLength(1);
});

test("a waiting message is found by the page opened again, and goes once under the ID it was kept with", async () => {
  const studio = theStudio();
  await typedAway(studio, "Ship it");
  const keys = () =>
    Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "");
  const outbox = keys().find((key) => key.startsWith("matter:ui:outbox:v1:")) ?? "";
  const kept = JSON.parse(localStorage.getItem(outbox) ?? "null");
  expect(
    kept?.outgoing.map((each: { standing: { state: string } }) => each.standing.state),
  ).toEqual(["waiting"]);
  // The app closes and opens again, the Studio answering: what the device kept,
  // and nothing in memory.
  const all = keys().map((key) => [key, localStorage.getItem(key) ?? ""] as const);
  await act(async () => root.unmount());
  forgetConversations();
  for (const [key, value] of all) localStorage.setItem(key, value);
  root = createRoot(container);
  await draw(studio);
  await settle();
  expect(sends(studio).map((each) => each.op === "send" && each.id)).toEqual([
    kept.outgoing[0].message.id,
  ]);
});

test("Remove takes a waiting message away, unsent, and nothing of it is kept", async () => {
  const studio = theStudio();
  await typedAway(studio, "Ship it");
  await act(async () => waitingAct("Remove")?.click());
  expect(waitingRows()).toEqual([]);
  const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at));
  expect(keys.some((key) => key?.startsWith("matter:ui:outbox:v1:"))).toBe(false);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([]);
});

/** What the page said in its toasts. */
const toasts = async () => {
  // Sonner draws a toast on its next tick.
  await pass(50);
  return [...document.querySelectorAll("[data-sonner-toast]")].map(
    (each) => each.textContent ?? "",
  );
};

test("the Studio removed here by another way: its waiting message goes back into its box, unsent, and the page says so", async () => {
  const studio = theStudio();
  const roster = macRoster();
  await draw(studio, BOTH, roster);
  await goneAway(studio);
  const box = await messageBox(conversationWindow() ?? container, "Message Matter");
  await writeIn(box, "Ship it");
  await press(box, "Enter");
  await roster.removed();
  await settle();
  expect(keptDraft(STUDIO.id, { kind: "matter" }).text).toBe("Ship it");
  expect((await toasts()).join(" ")).toContain(
    "studio was removed: your message waiting for it is back in its box, not sent.",
  );
  expect(sends(studio)).toEqual([]);
});

test("the Studio ending this device's way in: its waiting message goes back into its box, unsent, and the page says so", async () => {
  const studio = theStudio();
  const box = await typedAway(studio, "Ship it");
  await act(async () => {
    registry?.update(connectionsAtom, ({ here }) => connections(here, []));
    registry?.set(factsAtom, { [STUDIO.id]: { reach: { kind: "unpaired" } } });
  });
  await settle();
  expect(keptDraft(STUDIO.id, { kind: "matter" }).text).toBe("Ship it");
  expect((await toasts()).join(" ")).toContain(
    "studio no longer lets this device in: your message waiting for it is back in its box, not sent.",
  );
  expect(box.value === "Ship it" || sends(studio).length === 0).toBe(true);
});

test("the conversation replaced by a new, empty one while away: the message waits for the person, and never goes into the new one", async () => {
  const studio = theStudio();
  await typedAway(studio, "Ship it");
  // New conversation pressed on another device: the journal starts again, empty.
  studio.conversation.entries([], true);
  await backAgain(studio);
  await settle();
  expect(sends(studio)).toEqual([]);
  const [row] = waitingRows();
  expect(row).toMatch(
    /^Ship it\|Waited .+\. The conversation went on meanwhile, so it wasn't sent\.$/,
  );
});

test("Matter's conversation on the Studio shows the Studio's schedules, never the Mac's", async () => {
  const every = (id: string, text: string): ScheduleView => ({
    id,
    conversation: { kind: "matter" },
    text,
    repeat: { kind: "hours", every: 3 },
    on: true,
  });
  const studio = theStudio([every("1c7f3b5f-9f8c-4d2f-8e3b-4f6a7b8c9d0e", "Water the plants")]);
  const mac = agentBridge({
    schedules: {
      ...noSchedules,
      snapshot: async () => ({
        schedules: [every("0b6f2a4e-8f7b-4c1e-9d2a-3e5f6a7b8c9d", "Back up the Mac")],
      }),
    },
  });
  await draw(studio, BOTH, macRoster(), mac);
  await act(async () =>
    conversationWindow()?.querySelector<HTMLElement>(".conversation-schedules-toggle")?.click(),
  );
  const panel = conversationWindow()?.querySelector('[role="dialog"][aria-label="Schedules"]');
  expect(panel?.textContent).toContain("Water the plants");
  expect(panel?.textContent).not.toContain("Back up the Mac");
});

test("a window of a computer away, its quark never drawn here, says where that computer stands, never a start that can't happen", async () => {
  // The Studio answered, its quarks known, its Board starting as it went; no window of its yet.
  const studio = theStudio([], "starting");
  await draw(studio, started([]));
  await goneAway(studio);
  // Its Board opened while it is away, as a row of home opens it.
  await act(async () =>
    registry?.update(windowAreaAtom, (area) =>
      opened(area, { quarkId: "board", number: 1, computer: STUDIO.id }),
    ),
  );
  await settle();
  await settle();
  const board = [...container.querySelectorAll<HTMLElement>('[role="dialog"]')].find((each) =>
    each.getAttribute("aria-label")?.startsWith("Board"),
  );
  expect(board?.textContent).not.toContain("Starting");
  expect(board?.textContent).toContain(
    "studio isn't reachable.Check Matter there and Tailscale on both.",
  );
});

test("while the computer is away the engine's tools Reconnect notice is hidden, and returns once the computer is back if still true", async () => {
  const studio = theStudio();
  const withToolsProblem = viewOf({
    engines: {
      claude: INSTALLED,
      codex: INSTALLED,
      opencode: INSTALLED,
      pi: INSTALLED,
      antigravity: INSTALLED,
    },
    session: {
      ...sessionOn("claude"),
      toolsLost: true,
    },
  });
  studio.conversation.view(withToolsProblem);
  await draw(studio);
  // Connected: tools Reconnect notice shows above the box.
  expect(conversationWindow()?.textContent).toContain(
    "Matter's tools aren't reaching this conversation.",
  );
  expect(
    [...(conversationWindow()?.querySelectorAll("button") ?? [])].some(
      (b) => b.textContent === "Reconnect",
    ),
  ).toBe(true);
  // Computer goes away: only the header speaks for the outage; no duplicate Reconnect button above the box.
  await goneAway(studio);
  await pass(2_000);
  expect(conversationWindow()?.textContent).not.toContain(
    "Matter's tools aren't reaching this conversation.",
  );
  expect(
    [...(conversationWindow()?.querySelectorAll("button") ?? [])].some(
      (b) => b.textContent === "Reconnect",
    ),
  ).toBe(false);
  // Computer comes back with the tools problem still present: Reconnect returns.
  await backAgain(studio);
  await settle();
  expect(conversationWindow()?.textContent).toContain(
    "Matter's tools aren't reaching this conversation.",
  );
  expect(
    [...(conversationWindow()?.querySelectorAll("button") ?? [])].some(
      (b) => b.textContent === "Reconnect",
    ),
  ).toBe(true);
});

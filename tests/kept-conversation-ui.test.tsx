// @vitest-environment jsdom
// What Matter's phone app shows of the conversations it kept: one shows at
// once while its first live read is on its way, read-only, and the read takes
// its place with the same rows; a window whose computer hasn't answered shows
// the conversation it drew last, with nothing to press; nothing is kept
// anywhere else; and what is kept goes with its computer, or with Clear.

import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { AgentConversation } from "@matter/ui";
import {
  ComputerAwayContext,
  type ConversationHost,
  ConversationHostContext,
  type KeptConversations,
  type KeptJournal,
  QuarkScopeContext,
} from "@matter/ui/host";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { Conversation } from "../src/renderer/Conversation.tsx";
import { type Connection, connections, type PlacedQuark } from "../src/renderer/connections.ts";
import { KeptOrAway } from "../src/renderer/KeptConversation.tsx";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { onOf } from "../src/renderer/quark-peers.ts";
import { quarkRuns } from "../src/renderer/quark-runs.ts";
import { KeptConversationsRow } from "../src/renderer/settings/ChatSettings.tsx";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { keepingQuarksAtom } from "../src/renderer/shell/keep-quarks.ts";
import { connectionsAtom, deviceAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { handOf } from "../src/renderer/touch.ts";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { EMPTY_AREA, opened, shownOn } from "../src/renderer/window-area.ts";
import type { AgentControlsBridge, ConversationNews } from "../src/sdk/agent-controls.ts";
import type { AgentEntry, AgentSnapshot } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { ConversationTarget } from "../src/sdk/conversations.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { conversationPlace, forgetKeptPlaces } from "../src/ui/conversation/place.ts";
import {
  memoryStagedStore,
  setStagedAttachmentStore,
} from "../src/ui/conversation/staged-attachments.ts";
import { HandContext } from "../src/ui/hand.ts";
import {
  agentBridge,
  conversationHost,
  desktopBridge,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { keeping } from "./kept-fixture.ts";
import { layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 2);
const MINI = computerNamed("mini", 3);
const RECORD = "a".repeat(32);
const GUIDE: ConversationTarget = { kind: "quark", installation: "inst-t", key: "guide" };
const LIFE = { kind: "quark" as const, installation: "inst-t", key: "guide", record: RECORD };
/** Draw, as the Studio said its quarks: its saves wait for the Studio by `useLastingCall`. */
const board = {
  manifest: { id: "draw", title: "Draw" },
  installation: "draw-studio",
  revision: "r1",
  status: "ready",
  run: 1,
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  forgetConversations();
});

const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const answer = (id: string, text: string): AgentEntry => ({
  kind: "reply",
  id,
  at: 1,
  turn: "t1",
  text,
});
/** The element whose own words are `text`. */
const saying = (text: string) =>
  [...container.querySelectorAll("p")].find((each) => each.textContent === text);
const buttons = () =>
  [...container.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent,
  );

/** Matter's agents on the Studio, whose read answers once `answered` is called. */
function heldRead() {
  let reads = 0;
  let answered: (snapshot: AgentSnapshot) => void = () => {};
  const snapshot = new Promise<AgentSnapshot>((done) => {
    answered = done;
  });
  const bridge: AgentControlsBridge = {
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({ ok: false, name: source.name, message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: async () => {
        reads += 1;
        return {
          ok: true,
          address: LIFE,
          snapshot: { ...(await snapshot), feed: "f", last: 0, older: {} },
          asks: { approvals: [], questions: [] },
        };
      },
      request: async () => ({ ok: true }),
      news: (_listener: (news: ConversationNews) => void) => () => {},
    },
  };
  return {
    bridge,
    reads: () => reads,
    answer: (snapshot: AgentSnapshot) => act(async () => answered(snapshot)),
  };
}

/** What a phone kept of the Studio's conversations, as its host reads it, and what it was told to keep. */
function keptGuide(kept: KeptJournal | undefined) {
  const told: { conversation: ConversationTarget; entries: readonly AgentEntry[] }[] = [];
  const host: KeptConversations = {
    read: (conversation) => (conversation.kind === "quark" ? kept : undefined),
    keep: (conversation, _owner, journal) =>
      void told.push({ conversation, entries: journal.entries }),
    subscribe: () => () => {},
  };
  return { host, told };
}

const drawGuide = (host: ConversationHost, away = false, opened?: string[]) =>
  act(async () =>
    root.render(
      <HandContext value={handOf(phoneDevice(scriptedPhone().bridge, pageStorage()), true)}>
        <ComputerAwayContext value={away}>
          <ConversationHostContext.Provider value={host}>
            <QuarkScopeContext.Provider value={{ id: "code", installation: "inst-t" }}>
              <AgentConversation
                agent={{ key: "guide", name: "Guide" }}
                onOpenLink={() => {}}
                {...(opened ? { onOpenFile: (file) => void opened.push(file.path) } : {})}
              />
            </QuarkScopeContext.Provider>
          </ConversationHostContext.Provider>
        </ComputerAwayContext>
      </HandContext>,
    ),
  );

test("a conversation the phone kept shows at once while its first live read is on its way, with nothing to send; the read takes its place with the same rows, newer ones below, and is kept", async () => {
  const { bridge, answer: read } = heldRead();
  const { host, told } = keptGuide({
    owner: LIFE,
    name: "Guide",
    at: 1,
    entries: [answer("r1", "What was said before")],
  });
  await drawGuide(
    conversationHost({
      connection: { computer: STUDIO.id, agent: bridge, confirmations: undefined, base: "" },
      kept: host,
    }),
  );
  const row = saying("What was said before");
  expect(row).toBeDefined();
  // Read-only until it is read: its box opens nothing, and nothing is kept yet.
  const box = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message Guide"]');
  const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
  expect([box?.disabled, send?.disabled]).toEqual([true, true]);
  expect(told).toEqual([]);

  await read({
    seq: 1,
    state: ready,
    entries: [answer("r1", "What was said before"), answer("r2", "And since")],
  });
  expect(saying("What was said before")).toBe(row);
  expect(row?.isConnected).toBe(true);
  expect(saying("And since")).toBeDefined();
  expect(told.at(-1)).toEqual({
    conversation: GUIDE,
    entries: [answer("r1", "What was said before"), answer("r2", "And since")],
  });
});

test("a kept copy without the row the person left leaves their place, and the live read asks for the part that holds it", async () => {
  onTestFinished(forgetKeptPlaces);
  const { bridge, answer: read } = heldRead();
  const asked: number[] = [];
  bridge.conversation.earlier = async (_of, before) => {
    asked.push(before);
    return {
      ok: true,
      page: { seq: 1, feed: "f", entries: [answer("r0", "Where they were")], older: {} },
    };
  };
  const { host } = keptGuide({
    owner: LIFE,
    name: "Guide",
    at: 1,
    entries: [answer("r8", "The latest kept")],
  });
  const place = conversationPlace(STUDIO.id, LIFE);
  place.scroll = { row: "r0", above: 0 };
  await drawGuide(
    conversationHost({
      connection: { computer: STUDIO.id, agent: bridge, confirmations: undefined, base: "" },
      kept: host,
    }),
  );
  expect(place.scroll).toEqual({ row: "r0", above: 0 });
  await read({
    seq: 1,
    state: ready,
    entries: [answer("r8", "The latest kept"), answer("r9", "And since")],
    start: 5,
  } as AgentSnapshot);
  expect(asked).toEqual([5]);
  expect(saying("Where they were")).toBeDefined();
  expect(saying("And since")).toBeDefined();
  expect(place.scroll).toEqual({ row: "r0", above: 0 });
});

test("while its computer is away, the kept copy shows and nothing is read over the connection gone; back, the live read takes its place with the same rows", async () => {
  const { bridge, reads, answer: read } = heldRead();
  const { host } = keptGuide({
    owner: LIFE,
    name: "Guide",
    at: 1,
    entries: [answer("r1", "What was said before")],
  });
  const hosted = conversationHost({
    connection: { computer: STUDIO.id, agent: bridge, confirmations: undefined, base: "" },
    kept: host,
  });
  await drawGuide(hosted, true);
  const row = saying("What was said before");
  expect(row).toBeDefined();
  expect(reads()).toBe(0);
  await drawGuide(hosted, false);
  expect(reads()).toBe(1);
  await read({
    seq: 1,
    state: ready,
    entries: [answer("r1", "What was said before"), answer("r2", "And since")],
  });
  expect(saying("What was said before")).toBe(row);
  expect(saying("And since")).toBeDefined();
});

test("a kept copy is drawn with nothing live: no quark's card, no file a quark opens, nothing to quote; the live read draws them", async () => {
  const { bridge, answer: read } = heldRead();
  const card = {
    quark: { id: "code", title: "Code" },
    view: "thread",
    revision: "r1",
    caller: { kind: "agent" },
  };
  // As a copy written before the fields it keeps were named would hold them.
  const shown = [
    {
      kind: "tool",
      id: "c1",
      at: 1,
      turn: "t1",
      title: "Open the thread",
      status: "completed",
      card,
    },
    answer("r1", "Fixed `src/totals.ts`."),
  ] as unknown as AgentEntry[];
  const { host } = keptGuide({ owner: LIFE, name: "Guide", at: 1, entries: shown });
  const opened: string[] = [];
  await drawGuide(
    conversationHost({
      connection: { computer: STUDIO.id, agent: bridge, confirmations: undefined, base: "" },
      kept: host,
      card: () => <p>Live card</p>,
    }),
    false,
    opened,
  );
  expect(container.textContent).toContain("Open the thread");
  expect(container.textContent).not.toContain("Live card");
  expect(container.querySelector('button[title="Open src/totals.ts"]')).toBeNull();
  expect(buttons().some((label) => label?.startsWith("Quote"))).toBe(false);

  await read({ seq: 1, state: ready, entries: shown });
  expect(container.textContent).toContain("Live card");
  await act(async () =>
    container.querySelector<HTMLElement>('button[title="Open src/totals.ts"]')?.click(),
  );
  expect(opened).toEqual(["src/totals.ts"]);
});

test("an attachment in a kept copy shows its name and nothing to press: no picture asked of its computer, no Open, no Share; the live read offers them", async () => {
  const { bridge, answer: read } = heldRead();
  const message: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "Here is the plan",
    delivery: { state: "accepted" },
    attachments: [{ id: "a1", name: "plan.png", previewUrl: "/attachments/a1/preview" }],
  };
  const { host } = keptGuide({ owner: LIFE, name: "Guide", at: 1, entries: [message] });
  await drawGuide(
    conversationHost({
      connection: {
        computer: STUDIO.id,
        agent: bridge,
        confirmations: undefined,
        base: "/computers/studio",
      },
      kept: host,
    }),
  );
  const list = container.querySelector('[aria-label="Attachments"]');
  expect(list?.textContent).toContain("plan.png");
  expect(list?.querySelector("img, button")).toBeNull();

  await read({ seq: 1, state: ready, entries: [message] });
  expect(buttons()).toEqual(expect.arrayContaining(["Open plan.png", "Share plan.png"]));
  expect(container.querySelector('[aria-label="Attachments"] img')?.getAttribute("src")).toBe(
    "/computers/studio/attachments/a1/preview",
  );
});

test("outside a phone's app nothing is kept or shown: no other device keeps any, and a conversation with none shows nothing before it is read", async () => {
  expect(deviceOf(desktopBridge(), undefined).kept).toBeUndefined();
  expect(phoneDevice(scriptedPhone().bridge, pageStorage()).kept).toBeUndefined();
  const { kept } = keeping();
  expect(phoneDevice(scriptedPhone().bridge, pageStorage(), null, kept).kept).toBe(kept);
  const { bridge } = heldRead();
  await drawGuide(
    conversationHost({
      connection: { computer: STUDIO.id, agent: bridge, confirmations: undefined, base: "" },
    }),
  );
  expect(container.textContent).not.toContain("What was said before");
});

/** A phone whose Studio hasn't answered, with what it kept, the window drawn at `at`. */
async function phoneWindow(
  window: string,
  location?: { view: string; params: unknown },
  reach?: { kind: "unreachable" },
) {
  const at = keeping();
  await at.kept.load();
  const phone = scriptedPhone([{ computer: STUDIO, ticket: () => new Promise(() => {}) }]);
  const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
  at.kept.placed(STUDIO.id, GUIDE, "quark:code", { view: "thread", params: { id: "t1" } });
  at.kept
    .of(STUDIO.id)
    .keep(GUIDE, LIFE, { state: ready, entries: [answer("r1", "Thread so far")] }, "Guide");
  at.kept.of(STUDIO.id).keep(
    { kind: "matter" },
    { kind: "matter" },
    {
      state: ready,
      entries: [answer("m1", "Matter so far")],
    },
    "Claude",
  );
  await at.write();
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        {...(reach
          ? { starting: [[factsAtom, { [STUDIO.id]: { reach, tryNow: () => {} } }]] }
          : {})}
      >
        <KeptOrAway computer={STUDIO.id} window={window} location={location} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}

test("a window whose computer hasn't answered shows the conversation it drew last, as kept, with its composer ready to queue replies: Matter's own, and a quark's at the place it drew it", async () => {
  await phoneWindow("conversation");
  expect(container.textContent).toContain("Matter so far");
  expect(container.textContent).toContain("Kept ");
  // The transcript itself stays read-only (only Copy in answers); the message box queues via the outbox.
  expect(container.querySelector("textarea")).not.toBeNull();
  for (const label of [
    ...container.querySelectorAll<HTMLElement>(".conversation-transcript button"),
  ].map((each) => each.getAttribute("aria-label") ?? each.textContent ?? "")) {
    expect(label).toMatch(/^Copy/);
  }

  await phoneWindow("quark:code", { view: "thread", params: { id: "t1" } });
  expect(container.textContent).toContain("Thread so far");
  expect(container.textContent).not.toContain("Matter so far");
  // The window is somewhere else now: what it drew there isn't this.
  await phoneWindow("quark:code", { view: "thread", params: { id: "t2" } });
  expect(container.textContent).not.toContain("Thread so far");
  await phoneWindow("quark:code#2", { view: "thread", params: { id: "t1" } });
  expect(container.textContent).not.toContain("Thread so far");
});

test("a computer removed here, or that ends this phone's way in, takes what the phone kept of its conversations", async () => {
  const at = keeping();
  await at.kept.load();
  for (const computer of [STUDIO, MINI])
    at.kept.of(computer.id).keep(
      { kind: "matter" },
      { kind: "matter" },
      {
        state: ready,
        entries: [answer("m1", "Said")],
      },
      "Claude",
    );
  await at.write();
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phoneDevice(phone.bridge, pageStorage(), null, at.kept)],
      [connectionsAtom, connections(null, [])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(keepingQuarksAtom));
  await act(async () => {});
  expect([...at.kept.computers()].sort()).toEqual([STUDIO.id, MINI.id].sort());
  // The Mini ends this phone's way in.
  await act(async () => registry.set(factsAtom, { [MINI.id]: { reach: { kind: "unpaired" } } }));
  expect(at.kept.computers()).toEqual([STUDIO.id]);
  // The Studio is removed here.
  await act(async () => phone.change([answering(MINI)]));
  expect(at.kept.computers()).toEqual([]);
  expect(at.store.held.size).toBe(0);
});

test("Settings on a phone says what it keeps of conversations, and Clear empties it", async () => {
  const at = keeping();
  await at.kept.load();
  at.kept.of(STUDIO.id).keep(
    { kind: "matter" },
    { kind: "matter" },
    {
      state: ready,
      entries: [answer("m1", "Said")],
    },
    "Claude",
  );
  await at.write();
  await act(async () => root.render(<KeptConversationsRow kept={at.kept} />));
  expect(container.textContent).toContain("Conversations kept on this phone");
  expect(container.textContent).toContain(
    "The last messages of conversations you opened here, for seven days.",
  );
  const clear = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Clear",
  );
  await act(async () => clear?.click());
  expect(at.kept.computers()).toEqual([]);
  expect(at.store.held.size).toBe(0);
  expect(clear?.disabled).toBe(true);
});

test("Clear in Settings is there as soon as anything is kept, though Chat was open before; a Clear the phone refused says so beside it, and it can be pressed again", async () => {
  const at = keeping();
  await at.kept.load();
  await act(async () => root.render(<KeptConversationsRow kept={at.kept} />));
  const clear = () =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === "Clear");
  expect(clear()?.disabled).toBe(true);
  await act(async () =>
    at.kept
      .of(STUDIO.id)
      .keep(
        { kind: "matter" },
        { kind: "matter" },
        { state: ready, entries: [answer("m1", "Said")] },
        "Claude",
      ),
  );
  expect(clear()?.disabled).toBe(false);
  await act(async () => at.write());
  at.store.refuse();
  await act(async () => clear()?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "This phone couldn't clear them.",
  );
  expect(clear()?.disabled).toBe(false);
  await act(async () => clear()?.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(clear()?.disabled).toBe(true);
  expect(at.store.held.size).toBe(0);
});

/** A computer the page holds, live or away, with no agents of its own. */
const holding = (computer: typeof STUDIO, away: boolean): Connection => ({
  computer,
  matter: desktopBridge(),
  agent: undefined,
  base: `/computers/${computer.id}`,
  state: { kind: away ? "away" : "live" },
});

/** A phone keeping a Matter conversation of the Studio's, the Studio away and
 * the Mini connected, its Clear drawn under the page's registry. */
async function clearingOver() {
  const at = keeping();
  await at.kept.load();
  at.kept
    .of(STUDIO.id)
    .keep(
      { kind: "matter" },
      { kind: "matter" },
      { state: ready, entries: [answer("m1", "Said")] },
      "Claude",
    );
  await at.write();
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phoneDevice(phone.bridge, pageStorage(), null, at.kept)],
      [connectionsAtom, connections(null, [holding(STUDIO, true), holding(MINI, false)])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(keepingQuarksAtom));
  const drawRow = () =>
    act(async () =>
      root.render(
        <RegistryContext value={registry}>
          <KeptConversationsRow kept={at.kept} />
        </RegistryContext>,
      ),
    );
  const clear = () =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === "Clear");
  return { at, registry, drawRow, press: () => act(async () => clear()?.click()) };
}

test("Clear leaves the page's connections as they are; from its press nothing is shown of a computer that isn't connected until it answers again, its conversations let go, and a connected computer's stay", async () => {
  // Each computer's Guide read live once, then not shown: its journal held.
  const reads = { studio: heldRead(), mini: heldRead() };
  const guideOn = (computer: typeof STUDIO, bridge: AgentControlsBridge, away: boolean) =>
    drawGuide(
      conversationHost({
        connection: { computer: computer.id, agent: bridge, confirmations: undefined, base: "" },
      }),
      away,
    );
  await guideOn(STUDIO, reads.studio.bridge, false);
  await reads.studio.answer({ seq: 1, state: ready, entries: [answer("s1", "Studio said")] });
  await guideOn(MINI, reads.mini.bridge, false);
  await reads.mini.answer({ seq: 1, state: ready, entries: [answer("n1", "Mini said")] });

  const { at, registry, drawRow, press } = await clearingOver();
  await drawRow();
  await press();
  // The page's computers are as they were: Clear is about what it shows.
  expect(
    registry.get(connectionsAtom).all.map((each) => `${each.computer.name}:${each.state.kind}`),
  ).toEqual(["studio:away", "mini:live"]);
  expect(at.store.held.size).toBe(0);
  // The Studio isn't connected: nothing of it is shown until it answers.
  expect(at.kept.unshown()).toEqual([STUDIO.id]);
  // Its Guide was let go: drawn again, away, it shows nothing it read.
  await guideOn(STUDIO, heldRead().bridge, true);
  expect(container.textContent).not.toContain("Studio said");
  // The Mini's is as it was, shown while it is read again.
  await guideOn(MINI, heldRead().bridge, false);
  expect(container.textContent).toContain("Mini said");
  // The Studio answers: what it shows is its own again.
  await act(async () =>
    registry.update(connectionsAtom, ({ here, all }) =>
      connections(
        here,
        all.map((each) => (each.computer.id === STUDIO.id ? holding(STUDIO, false) : each)),
      ),
    ),
  );
  expect(at.kept.unshown()).toEqual([]);
});

test("a quark's lasting call waiting for a computer away keeps waiting across a Clear: its run isn't taken for gone", async () => {
  const { registry, drawRow, press } = await clearingOver();
  const draw = { ...board, computer: STUDIO.id } as PlacedQuark;
  const page = quarkRuns(() => ({
    held: registry.get(connectionsAtom),
    said: new Map([[STUDIO.id, [draw]]]),
    runtimes: {},
  }));
  const on = onOf(STUDIO.id, draw.installation);
  expect(page.runs.runOf(on)).toEqual({ kind: "waiting", revision: draw.revision });
  await drawRow();
  await press();
  expect(page.runs.runOf(on)).toEqual({ kind: "waiting", revision: draw.revision });
});

test("what a Clear came to outlives Settings drawn again: a refusal stays beside it, and a later Clear that ends removes it", async () => {
  const { at, drawRow, press } = await clearingOver();
  await drawRow();
  at.store.refuse();
  await press();
  const refusal = () => container.querySelector('[role="alert"]')?.textContent;
  expect(refusal()).toContain("This phone couldn't clear them.");
  // Settings turns to another computer and back: the row is drawn anew.
  await act(async () => root.unmount());
  root = createRoot(container);
  await drawRow();
  expect(refusal()).toContain("This phone couldn't clear them.");
  await press();
  expect(refusal()).toBeUndefined();
  expect(at.store.held.size).toBe(0);
});

test("Matter's conversation the phone kept holds while its computer's agent is first read: no starting line in its place", async () => {
  const at = keeping();
  await at.kept.load();
  at.kept
    .of(STUDIO.id)
    .keep(
      { kind: "matter" },
      { kind: "matter" },
      { state: ready, entries: [answer("m1", "Matter so far")] },
      "Claude",
    );
  await at.write();
  const phone = scriptedPhone([answering(STUDIO)]);
  const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
  // The Studio answered: its connection is live, its agent not read yet.
  const studio = {
    computer: STUDIO,
    matter: desktopBridge(),
    agent: agentBridge({ view: () => new Promise(() => {}) }),
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" as const },
  };
  await act(async () =>
    root.render(
      <ShellAtoms device={device} held={connections(null, [studio])}>
        <ConnectionContext value={studio}>
          <Conversation openExternal={() => {}} />
        </ConnectionContext>
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(container.textContent).not.toContain("Matter's agent is starting");
  expect(container.textContent).toContain("Matter so far");
});

test("a first read of Matter's agent that was refused isn't taken for an open conversation: the kept copy goes, and the window says what it said before", async () => {
  const at = keeping();
  await at.kept.load();
  at.kept
    .of(STUDIO.id)
    .keep(
      { kind: "matter" },
      { kind: "matter" },
      { state: ready, entries: [answer("m1", "Matter so far")] },
      "Claude",
    );
  await at.write();
  const phone = scriptedPhone([answering(STUDIO)]);
  const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
  // The Studio answered, and refused to say its agent.
  const studio = {
    computer: STUDIO,
    matter: desktopBridge(),
    agent: agentBridge({
      view: () => Promise.reject({ matterFailure: true, code: "BROKEN", message: "No." }),
    }),
    base: `/computers/${STUDIO.id}`,
    state: { kind: "live" as const },
  };
  await act(async () =>
    root.render(
      <ShellAtoms device={device} held={connections(null, [studio])}>
        <ConnectionContext value={studio}>
          <Conversation openExternal={() => {}} />
        </ConnectionContext>
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  await act(async () => {});
  expect(container.textContent).not.toContain("Matter so far");
  expect(container.textContent).toContain("Matter's agent is starting");
});

test("over a kept copy, the phone pill says where its computer stands with a separate Try now button, and the foot says when it was kept", async () => {
  const size = { width: window.innerWidth, height: window.innerHeight };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: size.width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: size.height });
  });
  const renderPhone = async (unreachable: boolean) => {
    const at = keeping();
    await at.kept.load();
    let tickets = 0;
    const phone = scriptedPhone([
      {
        computer: STUDIO,
        ticket: () => {
          tickets += 1;
          return unreachable && tickets === 1
            ? Promise.reject({ code: "COMPUTER_UNREACHABLE", computer: STUDIO.id })
            : new Promise(() => {});
        },
      },
    ]);
    const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
    at.kept
      .of(STUDIO.id)
      .keep(
        { kind: "matter" },
        { kind: "matter" },
        { state: ready, entries: [answer("m1", "Matter so far")] },
        "Claude",
      );
    await at.write();
    await act(async () =>
      root.render(
        <ShellAtoms
          device={device}
          starting={
            [
              [
                windowAreaAtom,
                shownOn(opened(EMPTY_AREA, "conversation"), "conversation", STUDIO.id),
              ],
            ] as [Atom.Writable<unknown>, unknown][]
          }
        >
          <MatterWorkspace device={device} />
        </ShellAtoms>,
      ),
    );
    for (let i = 0; i < 10; i++) await act(async () => {});
    return () => tickets;
  };
  const pillAway = () => container.querySelector(".window-pill-away")?.textContent ?? "";
  const foot = () => container.querySelector(".kept-conversation-foot")?.textContent ?? "";
  const ticketsOf = await renderPhone(true);
  expect(pillAway()).toBe("studio isn't reachable");
  expect(foot()).toMatch(/^Kept [^.]+$/);
  // Tapping the pill opens the sheet with the check advice at the top.
  await act(async () => container.querySelector<HTMLButtonElement>(".window-pill-title")?.click());
  expect(container.querySelector(".window-sheet-away")?.textContent).toContain(
    "Check Matter there and Tailscale on both.",
  );
  // Try now sits as a separate button inside the pill and asks its ticket at once.
  const tryNow = container.querySelector<HTMLButtonElement>(
    '.window-pill-try[aria-label="Try studio now"]',
  );
  expect(tryNow?.textContent).toBe("Try now");
  expect(ticketsOf()).toBe(1);
  await act(async () => tryNow?.click());
  for (let i = 0; i < 5; i++) await act(async () => {});
  expect(ticketsOf()).toBe(2);
  // Pressing Try now marks it busy in place (no focus loss), and the words say the try.
  expect(pillAway()).toBe("Reconnecting to studio");
  expect(tryNow?.getAttribute("aria-busy")).toBe("true");
  // The same shape while it initially connects.
  await act(async () => root.unmount());
  root = createRoot(container);
  await renderPhone(false);
  expect(pillAway()).toBe("Connecting to studio");
  expect(foot()).toMatch(/^Kept [^.]+$/);
});

test("in a kept conversation on a phone, a typed message and attached file wait in the outbox and go once when the computer answers", async () => {
  const staged = memoryStagedStore();
  setStagedAttachmentStore(staged);
  try {
    const at = keeping();
    await at.kept.load();
    const phone = scriptedPhone([{ computer: STUDIO, ticket: () => new Promise(() => {}) }]);
    const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
    at.kept
      .of(STUDIO.id)
      .keep(
        { kind: "matter" },
        { kind: "matter" },
        { state: ready, entries: [answer("m1", "Matter so far")] },
        "Claude",
      );
    await at.write();
    await act(async () =>
      root.render(
        <ShellAtoms device={device}>
          <KeptOrAway computer={STUDIO.id} window="conversation" />
        </ShellAtoms>,
      ),
    );
    await act(async () => {});

    const box = await messageBox(container, "Message Claude");
    await writeIn(box, "Check this when you wake up");
    const payload = new TextEncoder().encode("kept phone attachment");
    const file = new File([payload], "notes.txt", { type: "text/plain" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => payload.buffer });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    for (let i = 0; i < 4; i += 1) await act(async () => {});
    expect(
      container.querySelector('.conversation-attachment[data-state="staged"]')?.textContent,
    ).toContain("notes.txt");
    expect(staged.records.size).toBe(1);

    await press(box, "Enter");
    for (let i = 0; i < 4; i += 1) await act(async () => {});
    expect(box.value).toBe("");
    const waiting = container.querySelector(".conversation-waiting")?.textContent ?? "";
    expect(waiting).toContain("notes.txt");
    expect(waiting).toContain("Check this when you wake up");
    expect(waiting).toContain("Waits for studio");

    // Verify it persisted in the same outbox key that live AgentConversation reads on return.
    const outboxKey = Array.from(
      { length: localStorage.length },
      (_, i) => localStorage.key(i) ?? "",
    ).find((k) => k.startsWith("matter:ui:outbox:v1:"));
    expect(outboxKey).toBeDefined();
    const persisted = JSON.parse(localStorage.getItem(outboxKey ?? "") ?? "null");
    expect(persisted?.outgoing).toHaveLength(1);
    expect(persisted?.outgoing[0]?.message.text).toBe("Check this when you wake up");
    expect(persisted?.outgoing[0]?.standing).toEqual({ state: "waiting", after: "m1" });
    expect(persisted?.outgoing[0]?.stagedAttachments).toHaveLength(1);
    expect(persisted?.outgoing[0]?.stagedAttachments[0]?.name).toBe("notes.txt");
  } finally {
    setStagedAttachmentStore(undefined);
  }
});

test("in a kept copy an answer offers only what works there: Copy, and in More Share alone, which needs nothing of its computer; no New chat, no Side question", async () => {
  const at = keeping();
  await at.kept.load();
  const phone = scriptedPhone([{ computer: STUDIO, ticket: () => new Promise(() => {}) }]);
  const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
  at.kept
    .of(STUDIO.id)
    .keep(
      { kind: "matter" },
      { kind: "matter" },
      { state: ready, entries: [answer("m1", "Matter so far")] },
      "Claude",
    );
  await at.write();
  await act(async () =>
    root.render(
      <HandContext value={handOf(device, true)}>
        <ShellAtoms device={device}>
          <KeptOrAway computer={STUDIO.id} window="conversation" />
        </ShellAtoms>
      </HandContext>,
    ),
  );
  await act(async () => {});
  const labels = [
    ...container.querySelectorAll<HTMLElement>(".conversation-transcript button"),
  ].map((each) => each.getAttribute("aria-label") ?? each.textContent);
  expect(labels).toEqual(["Copy Claude's answer", "More for Claude's answer 1 “Matter so far”"]);
  const more = [...container.querySelectorAll<HTMLElement>("button")].find((each) =>
    each.getAttribute("aria-label")?.startsWith("More for"),
  );
  await act(async () => more?.click());
  expect(
    [...document.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent),
  ).toEqual(["Share"]);
});

test("reload while away on phone and desktop keeps two waiting messages and a staged file visible, grouped, editable, and removable, and preserves Not reachable", async () => {
  const staged = memoryStagedStore();
  setStagedAttachmentStore(staged);
  try {
    const at = keeping();
    await at.kept.load();
    const phone = scriptedPhone([{ computer: STUDIO, ticket: () => new Promise(() => {}) }]);
    const device = phoneDevice(phone.bridge, pageStorage(), null, at.kept);
    at.kept
      .of(STUDIO.id)
      .keep(
        { kind: "matter" },
        { kind: "matter" },
        { state: ready, entries: [answer("m1", "Matter so far")] },
        "Claude",
      );
    await at.write();

    // Queue two waiting messages (second with a staged file) on phone while unreachable.
    await act(async () =>
      root.render(
        <ShellAtoms
          device={device}
          starting={[
            [factsAtom, { [STUDIO.id]: { reach: { kind: "unreachable" }, tryNow: () => {} } }],
          ]}
        >
          <KeptOrAway computer={STUDIO.id} window="conversation" />
        </ShellAtoms>,
      ),
    );
    await act(async () => {});
    const box = await messageBox(container, "Message Claude");
    await writeIn(box, "First waiting note");
    await press(box, "Enter");
    for (let i = 0; i < 3; i += 1) await act(async () => {});

    await writeIn(box, "Second note with file");
    const payload = new TextEncoder().encode("pdf bytes");
    const file = new File([payload], "notes-summary.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => payload.buffer });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => {
      input?.dispatchEvent(new Event("change", { bubbles: true }));
    });
    for (let i = 0; i < 4; i += 1) await act(async () => {});
    await press(box, "Enter");
    for (let i = 0; i < 4; i += 1) await act(async () => {});

    // Grouping check: "Waits for studio" appears ONCE for the two consecutive waiting messages,
    // and the file sits inside the waiting bubble with no redundant "Waiting" label.
    const lines = [...container.querySelectorAll(".conversation-waiting-line")].map(
      (el) => el.textContent,
    );
    expect(lines).toEqual(["Waits for studio"]);
    const bubbles = [...container.querySelectorAll(".conversation-waiting-bubble")];
    expect(bubbles).toHaveLength(2);
    expect(bubbles[1]?.textContent).toContain("Second note with file");
    expect(bubbles[1]?.textContent).toContain("notes-summary.pdf");
    expect(bubbles[1]?.textContent).not.toContain("Waiting");

    // Simulate reload while unreachable: beforeunload persists unreachable hint; remount starts with connecting reach.
    window.dispatchEvent(new Event("beforeunload"));
    await act(async () => root.unmount());
    root = createRoot(container);

    // 1. Phone remount (has kept journal): both waiting messages + file shown, editable, removable, and pill/card stays Not reachable.
    await act(async () =>
      root.render(
        <ShellAtoms
          device={device}
          starting={[
            [factsAtom, { [STUDIO.id]: { reach: { kind: "connecting" }, tryNow: () => {} } }],
          ]}
        >
          <KeptOrAway computer={STUDIO.id} window="conversation" />
        </ShellAtoms>,
      ),
    );
    for (let i = 0; i < 4; i += 1) await act(async () => {});
    expect(container.textContent).toContain("Matter so far");
    expect(container.textContent).toContain("First waiting note");
    expect(container.textContent).toContain("Second note with file");
    expect(container.textContent).toContain("notes-summary.pdf");
    expect(container.querySelectorAll(".conversation-waiting-line")).toHaveLength(1);

    // 2. Desktop remount (NO kept journal, only device outbox): shows AwayWindow truth ("Not reachable")
    //    AND both persisted waiting messages + staged file + composer, editable and removable.
    const desktopDevice = phoneDevice(phone.bridge, pageStorage(), null, undefined);
    // Mark unreachable before reload for desktop test.
    window.sessionStorage.setItem(`matter.was-unreachable:${STUDIO.id}`, "1");
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () =>
      root.render(
        <ShellAtoms
          device={desktopDevice}
          starting={[
            [factsAtom, { [STUDIO.id]: { reach: { kind: "connecting" }, tryNow: () => {} } }],
          ]}
        >
          <KeptOrAway computer={STUDIO.id} window="conversation" />
        </ShellAtoms>,
      ),
    );
    for (let i = 0; i < 4; i += 1) await act(async () => {});
    expect(container.textContent).toContain("studio isn't reachable.");
    expect(container.textContent).toContain("First waiting note");
    expect(container.textContent).toContain("Second note with file");
    expect(container.textContent).toContain("notes-summary.pdf");
    expect(container.querySelector("textarea")).not.toBeNull();
    // Edit first waiting message -> moves back into composer box.
    const editButtons = [
      ...container.querySelectorAll<HTMLButtonElement>(".conversation-waiting-act"),
    ].filter((b) => b.textContent === "Edit");
    await act(async () => editButtons[0]?.click());
    for (let i = 0; i < 3; i += 1) await act(async () => {});
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(
      "First waiting note",
    );
    // Remove remaining waiting message -> removes it cleanly.
    const removeButtons = [
      ...container.querySelectorAll<HTMLButtonElement>(".conversation-waiting-act"),
    ].filter((b) => b.textContent === "Remove");
    await act(async () => removeButtons[0]?.click());
    for (let i = 0; i < 3; i += 1) await act(async () => {});
    expect(container.querySelector(".conversation-waiting")).toBeNull();
  } finally {
    setStagedAttachmentStore(undefined);
  }
});

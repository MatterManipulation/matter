// @vitest-environment jsdom

import { AgentConversation, type AgentConversationProps, NewConversation } from "@matter/ui";
import {
  ComputerAwayContext,
  type ConversationHost,
  ConversationHostContext,
  GluonHostContext,
  QuarkScopeContext,
} from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentView, FirstUseView } from "../src/agent/view.ts";
import { AgentSettings as AgentSettingsReader } from "../src/renderer/AgentSettings.tsx";
import { firstUseReadiness, firstUseWords } from "../src/renderer/first-use.ts";
import type {
  AgentControlsBridge,
  AgentWindowRequest,
  ConversationNews,
} from "../src/sdk/agent-controls.ts";
import type { AgentEntry, AgentSnapshot } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { Problem } from "../src/sdk/errors.ts";
import { type GluonRef, gluonKey } from "../src/sdk/gluons.ts";
import { useAttachments } from "../src/ui/conversation/attaching.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import type { GluonShowing } from "../src/ui/gluons/showing.ts";
import { fakeAgent, INSTALLED, onPage, viewOf } from "./agent-store-fixture.tsx";
import {
  conversationHost,
  gluonHost,
  noBranching,
  noConversation,
  noCopyBack,
  noSchedules,
  noTakeBack,
} from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { boxText, layoutStubs, messageBox, writeIn } from "./message-box-fixture.ts";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: ReturnType<typeof hostedRoot>;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = hostedRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  forgetConversations();
  delete window.matterAgent;
});

const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const said = (id: string, text: string): AgentEntry => ({
  kind: "reply",
  id,
  at: 1,
  turn: "t1",
  text,
});

/** The record of the life of the agent under `key` that a test's Matter reads. */
const lifeOf = (key: string) => `life-${key}`;

/** Which agent a test's Matter is asked about. */
type Owner = { installation: string; key: string };
/** A quark agent's news, as its quark hears it, with the life it is of. */
type Told =
  | {
      type: "agents-change";
      change: { key: string } & Omit<
        Extract<ConversationNews, { type: "change" }>["change"],
        "feed"
      >;
      record: string;
    }
  | { type: "agents-reopened"; key: string; snapshot: AgentSnapshot; record: string }
  | { type: "agents-reopen-failed"; key: string; problem: Problem };
/** What a test's Matter is asked of an agent: a read, or the person's request. */
type Asked = { op: "snapshot" } | AgentWindowRequest;
type Answer =
  | { ok: true; snapshot?: AgentSnapshot; record?: string }
  | { ok: false; problem: Problem };

/** Matter's side of the window's bridge: what it was asked, its answers,
 * and a way to bring news, as main does. */
function matter(
  answer: (request: Asked, owner: Owner) => Answer,
  takeBack: AgentControlsBridge["takeBack"] = noTakeBack,
) {
  const asked: { owner: Owner; request: Asked }[] = [];
  const listeners = new Set<(news: ConversationNews) => void>();
  const bridge: AgentControlsBridge = {
    takeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: async (source) => ({ ok: false, name: source.name, message: "Not here" }),
    openAttachment: async () => ({ ok: true }),
    act: async () => ({ ok: true }),
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => {
        if (conversation.kind !== "quark") throw new Error("Matter's agent isn't in these tests.");
        const owner = { installation: conversation.installation, key: conversation.key };
        asked.push({ owner, request: { op: "snapshot" } });
        const result = answer({ op: "snapshot" }, owner);
        if (!result.ok) return result;
        if (!result.snapshot) throw new Error("The test's Matter sent no journal.");
        // As main answers a snapshot: with the address of the agent's life it read.
        return {
          ok: true,
          address: { ...conversation, record: result.record ?? lifeOf(owner.key) },
          snapshot: { ...result.snapshot, feed: "f", last: 0, older: {} },
          asks: { approvals: [], questions: [] },
        };
      },
      request: async (to, request) => {
        if (to.kind !== "quark") throw new Error("Matter's agent isn't in these tests.");
        asked.push({ owner: to, request });
        const result = answer(request, to);
        return result.ok ? { ok: true } : result;
      },
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  const bring = (installation: string, told: Told) =>
    act(async () => {
      const key = told.type === "agents-change" ? told.change.key : told.key;
      const quark = { kind: "quark" as const, installation, key };
      const news: ConversationNews =
        told.type === "agents-change"
          ? {
              type: "change",
              address: { ...quark, record: told.record },
              change: { ...told.change, feed: "f" },
            }
          : told.type === "agents-reopened"
            ? {
                type: "reopened",
                address: { ...quark, record: told.record },
                snapshot: { ...told.snapshot, feed: "f", last: 0, older: {} },
                asks: { approvals: [], questions: [] },
              }
            : { type: "reopen-failed", conversation: quark, problem: told.problem };
      for (const listener of listeners) listener(news);
    });
  return { asked, bring, bridge };
}

const draw = (key: string) =>
  act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
        <AgentConversation agent={{ key, name: "Guide" }} onOpenLink={() => {}} />
      </QuarkScopeContext.Provider>,
    ),
  );
const shown = () => container.textContent ?? "";

test("a quark's window shows the agent its quark made again under the key, never one's news in the other's journal", async () => {
  let life = { record: "life-a", seq: 5, entries: [said("a1", "From the first")] };
  const { asked, bring } = matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: { seq: life.seq, state: ready, entries: life.entries },
          record: life.record,
        }
      : { ok: true },
  );
  await draw("guide");
  expect(shown()).toContain("From the first");
  // Its quark deletes it and makes it again, whose news is numbered afresh.
  life = { record: "life-b", seq: 6, entries: [said("b1", "From the second")] };
  await bring("inst-t", {
    type: "agents-change",
    record: "life-b",
    change: { key: "guide", seq: 6, entries: [said("b1", "From the second")] },
  });
  expect(shown()).toContain("From the second");
  expect(shown()).not.toContain("From the first");
  // The first one's last news, late, is no longer the window's.
  await bring("inst-t", {
    type: "agents-change",
    record: "life-a",
    change: { key: "guide", seq: 7, entries: [said("a2", "The first's last")] },
  });
  expect(shown()).not.toContain("The first's last");
  await typeInto("Message Guide", "Hello");
  await act(async () => buttonNamed("Send")?.click());
  expect(asked.at(-1)).toMatchObject({
    owner: { record: "life-b" },
    request: { op: "send", text: "Hello" },
  });
});

test("what one quark attaches to a conversation another quark's of the same name never sees", async () => {
  matter(() => ({ ok: true }));
  const adds = new Map<string, (files: readonly File[]) => void>();
  const Draft = ({ quark }: { quark: string }) => {
    const { composer } = useAttachments({
      kind: "quark",
      installation: `inst-${quark}`,
      key: "chat",
    });
    adds.set(quark, composer.addFiles);
    return (
      <p>
        {quark}: {composer.items.map((item) => ("name" in item ? item.name : "")).join(", ")}
      </p>
    );
  };
  await act(async () =>
    root.render(
      ["notes", "board"].map((quark) => (
        <QuarkScopeContext.Provider
          key={quark}
          value={{ id: quark, installation: `inst-${quark}` }}
        >
          <Draft quark={quark} />
        </QuarkScopeContext.Provider>
      )),
    ),
  );
  await act(async () => adds.get("notes")?.([new File(["x"], "plan.md")]));
  expect(shown()).toContain("notes: plan.md");
  expect(shown()).toContain("board: ");
  expect(shown()).not.toContain("board: plan.md");
});

const buttonNamed = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  ) ?? null;

/** Draws the agent as a quark's window in Matter's page does. */
const drawInMatter = (key: string, host: ConversationHost) =>
  act(async () =>
    root.render(
      <ConversationHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key, name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );

test("the item open beside follows the newer one its owner names, and that one's newer in turn", async () => {
  const round = (id: string, title: string): GluonRef => ({
    quark: { id: "review", installation: "inst-r", title: "Review" },
    kind: "round",
    id,
    title,
  });
  // What the owner says of each round now: a later round supersedes it once it is made.
  const said = new Map<string, GluonShowing>([
    ["r-1", { state: "live", title: "Logo, round 1", needsYou: false }],
  ]);
  const tellers = new Map<string, Set<(showing: GluonShowing) => void>>();
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      const heard = tellers.get(gluon.id) ?? new Set();
      tellers.set(gluon.id, heard.add(listener));
      listener(said.get(gluon.id) ?? { state: "opening" });
      return () => void heard.delete(listener);
    },
    Box: ({ gluon }: { gluon: GluonRef }) => <p>{`The box of ${gluon.id}`}</p>,
  };
  const say = (id: string, showing: GluonShowing) => {
    said.set(id, showing);
    for (const tell of tellers.get(id) ?? []) tell(showing);
  };
  matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [
        {
          kind: "tool",
          id: "c1",
          at: 2,
          turn: "t1",
          title: "Post a round",
          status: "completed",
          gluons: [round("r-1", "Logo, round 1")],
        },
        { kind: "turn", id: "t1", at: 3, outcome: "completed" },
      ] as AgentEntry[],
    },
  }));
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "rounds", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
  const beside = () =>
    [...container.querySelectorAll("aside")].map((panel) => [
      panel.getAttribute("aria-label"),
      panel.querySelector(".conversation-held-view")?.textContent,
    ]);
  await act(async () => buttonNamed("Open Logo, round 1 beside")?.click());
  expect(beside()).toEqual([["Logo, round 1", "The box of r-1"]]);
  // The agent makes round 2: the panel goes to it by itself.
  await act(async () => {
    say("r-2", { state: "live", title: "Logo, round 2", needsYou: false });
    say("r-1", { state: "live", title: "Logo, round 1", needsYou: false, newer: "r-2" });
  });
  expect(beside()).toEqual([["Logo, round 2", "The box of r-2"]]);
  // And round 3 supersedes round 2: it follows again.
  await act(async () => {
    say("r-3", { state: "live", title: "Logo, round 3", needsYou: false });
    say("r-2", { state: "live", title: "Logo, round 2", needsYou: false, newer: "r-3" });
  });
  expect(beside()).toEqual([["Logo, round 3", "The box of r-3"]]);
  // The call's card in the transcript stays round 1's, open again as it is no longer the one beside.
  expect(buttonNamed("Open Logo, round 1 beside")).not.toBeNull();
  await act(async () => buttonNamed("Close Logo, round 3")?.click());
  expect(beside()).toEqual([]);
});

test("the item open beside stops on the last new one when `newer` leads back to one it showed", async () => {
  const round = (id: string, title: string): GluonRef => ({
    quark: { id: "review", installation: "inst-r", title: "Review" },
    kind: "round",
    id,
    title,
  });
  // Each round names the other as newer: a loop its owner got wrong.
  const said = new Map<string, GluonShowing>([
    ["r-a", { state: "live", title: "Round A", needsYou: false, newer: "r-b" }],
    ["r-b", { state: "live", title: "Round B", needsYou: false, newer: "r-a" }],
  ]);
  const watched: string[] = [];
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      watched.push(gluon.id);
      listener(said.get(gluon.id) ?? { state: "opening" });
      return () => {};
    },
    Box: ({ gluon }: { gluon: GluonRef }) => <p>{`The box of ${gluon.id}`}</p>,
  };
  matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [
        {
          kind: "tool",
          id: "c1",
          at: 2,
          turn: "t1",
          title: "Post a round",
          status: "completed",
          gluons: [round("r-a", "Round A")],
        },
        { kind: "turn", id: "t1", at: 3, outcome: "completed" },
      ] as AgentEntry[],
    },
  }));
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "rounds", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
  const beside = () =>
    [...container.querySelectorAll("aside")].map((panel) => [
      panel.getAttribute("aria-label"),
      panel.querySelector(".conversation-held-view")?.textContent,
    ]);
  await act(async () => buttonNamed("Open Round A beside")?.click());
  // A goes on to B, and B's way back to A is not taken: the panel stays on B.
  expect(beside()).toEqual([["Round B", "The box of r-b"]]);
  const panelWatches = watched.filter((id) => id === "r-b").length;
  await act(async () => {});
  expect(beside()).toEqual([["Round B", "The box of r-b"]]);
  expect(watched.filter((id) => id === "r-b")).toHaveLength(panelWatches);
  // Opened again, it starts afresh from A and follows to B once more.
  await act(async () => buttonNamed("Close Round B")?.click());
  await act(async () => buttonNamed("Open Round A beside")?.click());
  expect(beside()).toEqual([["Round B", "The box of r-b"]]);
});

test("items opened beside stay as tabs, mount only the front box, watch back tabs, and close to a neighbour", async () => {
  const item = (id: string, title: string): GluonRef => ({
    quark: { id: "screens", installation: "inst-s", title: "Screens" },
    kind: "screen",
    id,
    title,
  });
  const first = item("s-1", "Chat — Active");
  const second = item("s-2", "Matter for Desktop");
  const third = item("s-3", "Settings");
  const said = new Map<string, GluonShowing>([
    ["s-1", { state: "live", title: "Chat — Active", status: "Screens", needsYou: false }],
    ["s-2", { state: "live", title: "Matter for Desktop", needsYou: false }],
    ["s-3", { state: "live", title: "Settings", needsYou: false }],
  ]);
  const tellers = new Map<string, Set<(showing: GluonShowing) => void>>();
  const opened: string[] = [];
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      const heard = tellers.get(gluon.id) ?? new Set();
      tellers.set(gluon.id, heard.add(listener));
      listener(said.get(gluon.id) ?? { state: "opening" });
      return () => void heard.delete(listener);
    },
    Box: ({ gluon }: { gluon: GluonRef }) => <p>{`The box of ${gluon.id}`}</p>,
    open: (gluon: GluonRef) => void opened.push(gluon.id),
  };
  const say = (id: string, showing: GluonShowing) => {
    said.set(id, showing);
    for (const tell of tellers.get(id) ?? []) tell(showing);
  };
  matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [
        {
          kind: "tool",
          id: "c1",
          at: 2,
          turn: "t1",
          title: "Show screens",
          status: "completed",
          gluons: [first, second, third],
        },
        { kind: "turn", id: "t1", at: 3, outcome: "completed" },
      ] as AgentEntry[],
    },
  }));
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "tabs", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
  const pane = () => container.querySelector<HTMLElement>("aside");
  const tabButtons = () =>
    [...(pane()?.querySelectorAll<HTMLButtonElement>("header button") ?? [])].filter(
      (btn) => !btn.getAttribute("aria-label"),
    );
  const opener = container.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Message Guide"]',
  );
  opener?.focus();
  await act(async () => buttonNamed("Open Chat — Active beside")?.click());
  await act(async () => buttonNamed("Open Matter for Desktop beside")?.click());
  await act(async () => buttonNamed("Open Settings beside")?.click());
  expect(tabButtons().map((btn) => btn.textContent)).toEqual([
    "Chat — ActiveScreens",
    "Matter for Desktop",
    "Settings",
  ]);
  // Only the front item's box is mounted in the pane.
  expect(pane()?.textContent).toContain("The box of s-3");
  expect(pane()?.textContent).not.toContain("The box of s-1");
  expect(pane()?.textContent).not.toContain("The box of s-2");

  // A back tab stays watched and shows its waiting state in the strip.
  await act(async () => say("s-2", { state: "live", title: "Matter for Desktop", needsYou: true }));
  expect(tabButtons()[1]?.textContent).toContain("Waits for you");

  // Pressing a back tab switches to it without duplicating tabs; ways act on the front tab.
  await act(async () => tabButtons()[1]?.click());
  expect(pane()?.getAttribute("aria-label")).toBe("Matter for Desktop");
  expect(pane()?.textContent).toContain("The box of s-2");
  expect(pane()?.textContent).not.toContain("The box of s-3");
  await act(async () => buttonNamed("Open Matter for Desktop in Screens")?.click());
  expect(opened).toEqual(["s-2"]);

  // Re-opening an already-open tab from chat fronts it instead of adding a duplicate.
  await act(async () => buttonNamed("Open Chat — Active beside")?.click());
  expect(tabButtons()).toHaveLength(3);
  expect(pane()?.getAttribute("aria-label")).toBe("Chat — Active");

  // Closing the front tab fronts its right neighbour; closing the last tab closes the pane and returns focus.
  await act(async () => tabButtons()[1]?.click());
  await act(async () => buttonNamed("Close Matter for Desktop")?.click());
  expect(tabButtons().map((btn) => btn.textContent)).toEqual(["Chat — ActiveScreens", "Settings"]);
  expect(pane()?.getAttribute("aria-label")).toBe("Settings");
  await act(async () => buttonNamed("Close Settings")?.click());
  expect(tabButtons().map((btn) => btn.textContent)).toEqual(["Chat — ActiveScreens"]);
  expect(pane()?.getAttribute("aria-label")).toBe("Chat — Active");
  await act(async () => buttonNamed("Close Chat — Active")?.click());
  expect(pane()).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("newer updates a back tab in place, and opening a side question closes all tabs without remembering them", async () => {
  const item = (id: string, title: string): GluonRef => ({
    quark: { id: "review", installation: "inst-r", title: "Review" },
    kind: "round",
    id,
    title,
  });
  const round1 = item("r-1", "Logo, round 1");
  const other = item("other", "Notes");
  const said = new Map<string, GluonShowing>([
    ["r-1", { state: "live", title: "Logo, round 1", needsYou: false }],
    ["other", { state: "live", title: "Notes", needsYou: false }],
  ]);
  const tellers = new Map<string, Set<(showing: GluonShowing) => void>>();
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      const heard = tellers.get(gluon.id) ?? new Set();
      tellers.set(gluon.id, heard.add(listener));
      listener(said.get(gluon.id) ?? { state: "opening" });
      return () => void heard.delete(listener);
    },
    Box: ({ gluon }: { gluon: GluonRef }) => <p>{`The box of ${gluon.id}`}</p>,
  };
  const say = (id: string, showing: GluonShowing) => {
    said.set(id, showing);
    for (const tell of tellers.get(id) ?? []) tell(showing);
  };
  const { bridge } = matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [
        {
          kind: "reply",
          id: "rep-1",
          at: 1,
          turn: "t1",
          text: "Here are both.",
        },
        {
          kind: "tool",
          id: "c1",
          at: 2,
          turn: "t1",
          title: "Attach items",
          status: "completed",
          gluons: [round1, other],
        },
        { kind: "turn", id: "t1", at: 3, outcome: "completed" },
      ] as AgentEntry[],
    },
  }));
  Object.defineProperty(window, "matterAgent", {
    configurable: true,
    value: {
      ...bridge,
      conversation: {
        ...bridge.conversation,
        snapshot: async (conversation: { kind: string; side?: string }) =>
          conversation.kind === "side"
            ? {
                ok: true as const,
                address: { kind: "side" as const, side: conversation.side ?? "s1" },
                snapshot: { seq: 0, state: ready, entries: [], feed: "f", last: 0, older: {} },
                asks: { approvals: [], questions: [] },
              }
            : bridge.conversation.snapshot(conversation as never),
      },
      side: {
        open: async () => ({
          ok: true as const,
          conversation: { kind: "side" as const, side: "s1" },
        }),
        close: async () => ({ ok: true as const }),
      },
    },
  });
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "back-newer", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
  const pane = () => container.querySelector<HTMLElement>("aside");
  const tabButtons = () =>
    [...(pane()?.querySelectorAll<HTMLButtonElement>("header button") ?? [])].filter(
      (btn) => !btn.getAttribute("aria-label"),
    );
  await act(async () => buttonNamed("Open Logo, round 1 beside")?.click());
  await act(async () => buttonNamed("Open Notes beside")?.click());
  expect(pane()?.getAttribute("aria-label")).toBe("Notes");

  // Back tab r-1 gets a newer item while Notes stays in front.
  await act(async () => {
    say("r-2", { state: "live", title: "Logo, round 2", needsYou: false });
    say("r-1", { state: "live", title: "Logo, round 1", needsYou: false, newer: "r-2" });
  });
  expect(pane()?.getAttribute("aria-label")).toBe("Notes");
  expect(tabButtons().map((btn) => btn.textContent)).toEqual(["Logo, round 2", "Notes"]);
  await act(async () => tabButtons()[0]?.click());
  expect(pane()?.getAttribute("aria-label")).toBe("Logo, round 2");
  expect(pane()?.textContent).toContain("The box of r-2");

  // Opening a side question closes the pane, tabs and all; reopening remembers no old tab.
  const more = [...container.querySelectorAll("button")].find((btn) =>
    btn.getAttribute("aria-label")?.startsWith("More for "),
  );
  await act(async () => more?.click());
  const sideMenuItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
    item.textContent?.includes("Side question"),
  ) as HTMLElement | undefined;
  await act(async () => sideMenuItem?.click());
  expect(pane()?.getAttribute("aria-label")).toBe("Side question");
  await act(async () => buttonNamed("Open Notes beside")?.click());
  expect(tabButtons().map((btn) => btn.textContent)).toEqual(["Notes"]);
});

test("a window's own Beside takes every item's: its open card, its chip's peek and its large view open there, the conversation opens no pane, and the item shown there is pressed", async () => {
  const item = (id: string, title: string): GluonRef => ({
    quark: { id: "screens", installation: "inst-s", title: "Screens" },
    kind: "screen",
    id,
    title,
  });
  const older = item("s-old", "Old screen");
  const newer = item("s-new", "New screen");
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      listener({ state: "live", title: gluon.title, needsYou: false });
      return () => {};
    },
    Box: ({ gluon }: { gluon: GluonRef }) => <p>{`The box of ${gluon.id}`}</p>,
  };
  const tool = (id: string, turn: string, at: number, gluon: GluonRef): AgentEntry[] => [
    { kind: "tool", id, at, turn, title: "Show a screen", status: "completed", gluons: [gluon] },
    { kind: "turn", id: turn, at: at + 1, outcome: "completed" },
  ];
  matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [...tool("c1", "t1", 2, older), ...tool("c2", "t2", 4, newer)],
    },
  }));
  const opened: string[] = [];
  const drawWith = (shown: string | undefined) =>
    act(async () =>
      root.render(
        <GluonHostContext.Provider value={host}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation
              agent={{ key: "window-beside", name: "Guide" }}
              onOpenLink={() => {}}
              beside={{ shown, open: (gluon) => void opened.push(gluon.id) }}
            />
          </QuarkScopeContext.Provider>
        </GluonHostContext.Provider>,
      ),
    );
  const anywhere = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (each) => each.getAttribute("aria-label") === name,
    );
  const chip = (title: string) =>
    [...container.querySelectorAll("button")].find(
      (each) => each.textContent?.startsWith(title) && each.closest("li"),
    );
  await drawWith(undefined);
  // The latest answer's open card.
  await act(async () => anywhere("Open New screen beside")?.click());
  // An older answer's chip, through its peek.
  await act(async () => chip("Old screen")?.click());
  await act(async () => anywhere("Open Old screen beside")?.click());
  // The large view.
  await act(async () => anywhere("Open New screen large")?.click());
  await act(async () =>
    document
      .querySelector('[role="dialog"][aria-label="New screen"]')
      ?.querySelector<HTMLButtonElement>('button[aria-label="Open New screen beside"]')
      ?.click(),
  );
  expect(opened).toEqual(["s-new", "s-old", "s-new"]);
  expect(document.querySelector("aside")).toBeNull();
  // What the window says it shows is pressed, and a press shows it there again.
  await drawWith(gluonKey(older));
  expect(chip("Old screen")?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => chip("Old screen")?.click());
  expect(opened).toEqual(["s-new", "s-old", "s-new", "s-old"]);
  expect(document.querySelector("aside")).toBeNull();
});

test("a refused start in a conversation shows the engine's words with both Sign in and Try again", async () => {
  const signedIn: string[] = [];
  const { asked } = matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 1,
            state: {
              ...ready,
              engine: "claude",
              connection: "failed",
              problem: "Login expired · Please run /login Try again, or sign in to Claude.",
            },
            entries: [],
          },
        }
      : { ok: true },
  );
  await drawInMatter(
    "guide",
    conversationHost({
      signInAction: (engine) => () => {
        signedIn.push(engine);
      },
    }),
  );
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Login expired · Please run /login");
  expect(alert?.textContent).toContain("Try again, or sign in to Claude.");
  const signIn = alert?.querySelector<HTMLButtonElement>('button[aria-label="Sign in to Claude"]');
  const tryAgain = [...(alert?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === "Try again",
  );
  expect(signIn).not.toBeNull();
  expect(tryAgain).not.toBeNull();
  await act(async () => signIn?.click());
  expect(signedIn).toEqual(["claude"]);
  await act(async () => tryAgain?.click());
  expect(asked.at(-1)?.request).toEqual({ op: "reconnect" });
});

test("a start its engine refused as too old says how to update it, with no Try again that would fail the same way", async () => {
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 1,
            state: {
              ...ready,
              engine: "claude",
              connection: "failed",
              problem:
                "This Claude Code version is too old Update Claude Code in Settings → Providers, or the way you installed it.",
            },
            entries: [],
          },
        }
      : { ok: true },
  );
  await drawInMatter("guide", conversationHost({ tooOld: (engine) => engine === "claude" }));
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Update Claude Code in Settings → Providers");
  expect([...(alert?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([]);
});

test("a message on its way shows at once and stays on its way when its window opens again, and goes once", async () => {
  let keep: (() => void) | undefined;
  let sends = 0;
  matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] } }
      : { ok: true },
  );
  // Matter takes its time with the send.
  const bridge = window.matterAgent;
  if (!bridge) throw new Error("No bridge");
  const answer = bridge.conversation.request;
  bridge.conversation.request = (owner, request) =>
    request.op === "send"
      ? new Promise((resolve) => {
          sends += 1;
          keep = () => void answer(owner, request).then(resolve);
        })
      : answer(owner, request);
  const typeAndSend = async () => {
    await typeInto("Message Keeper", "Once");
    await act(async () => buttonNamed("Send")?.click());
  };
  const drawKeeper = () =>
    act(async () =>
      root.render(
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "keeper", name: "Keeper" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>,
      ),
    );
  await drawKeeper();
  await typeAndSend();
  // Closed and opened again while it goes: it is still on its way.
  await act(async () => root.render(null));
  await drawKeeper();
  expect(shown()).toContain("Once");
  await act(async () => keep?.());
  expect(sends).toBe(1);
});

/** One agent's conversation, drawn again with what changed. */
const conversation = (
  key: string,
  props: Partial<AgentConversationProps> = {},
  host?: ConversationHost,
) =>
  act(async () =>
    root.render(
      <ConversationHostContext.Provider value={host ?? conversationHost()}>
        <QuarkScopeContext.Provider value={{ id: "team", installation: "inst-k" }}>
          <AgentConversation agent={{ key, name: "Ada" }} onOpenLink={() => {}} {...props} />
        </QuarkScopeContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
const journals =
  (each: Record<string, { state?: AgentState; entries?: AgentEntry[] }>) =>
  (request: Asked, owner: Owner): Answer => {
    if (request.op !== "snapshot") return { ok: true };
    const found = each[owner.key];
    return found
      ? {
          ok: true,
          snapshot: { seq: 0, state: found.state ?? ready, entries: found.entries ?? [] },
        }
      : {
          ok: false,
          problem: { code: "AGENT_NOT_OPEN", message: `No agent ${owner.key} is open.` },
        };
  };
/** The box named `label` holding `text`, as the person typed it. */
const typeInto = async (label: string, text: string) => {
  const field = await messageBox(container, label);
  await writeIn(field, text);
  return field;
};
const press = async (name: string) => {
  const button = buttonNamed(name);
  if (!button) throw new Error(`No ${name} button`);
  await act(async () => button.click());
};
/** Its alert's button: a message refused also has the pencil under it (`GiveBack`). */
const inAlert = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="alert"] button')].find(
    (item) => item.textContent?.trim() === name,
  );
const person = (id: string, text: string, at: number): AgentEntry => ({
  kind: "message",
  id,
  at,
  from: { kind: "person" },
  text,
  delivery: { state: "accepted" },
});

test("the person's message shows at once and stays until it is taken; one whose outcome is unknown says why, and Send again sends it again as it was", async () => {
  const sent: { id: string; text: string }[] = [];
  let fail = true;
  const { bring } = matter((request, owner) => {
    if (request.op !== "send") return journals({ writer: {} })(request, owner);
    sent.push({ id: request.id, text: request.text });
    return fail
      ? {
          ok: false,
          problem: {
            code: "AGENT_REQUEST_FAILED",
            message: "Matter couldn't reach the agent.",
            guidance: "Try again.",
          },
        }
      : { ok: true };
  });
  await conversation("writer");
  const field = await typeInto("Message Ada", "Hello team");
  await press("Send");
  expect(boxText(field)).toBe("");
  expect(shown()).toContain("Hello team");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Matter couldn't reach the agent.",
  );
  // It may be there, so it never goes back into the box: only as it was.
  expect(inAlert("Edit")).toBeUndefined();

  fail = false;
  await press("Send again");
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  // Taken, it is the conversation's, whose news of it came first: the outbox holds it no more.
  expect(shown()).not.toContain("Hello team");
  // Held, it shows once, as the journal's.
  await bring("inst-k", {
    type: "agents-change",
    record: lifeOf("writer"),
    change: {
      key: "writer",
      seq: 1,
      entries: [person(sent[0]?.id ?? "", "Hello team", 9)],
    },
  });
  expect(shown().split("Hello team").length - 1).toBe(1);
});

test("a message Matter surely refused goes straight back into the box, ahead of what was typed since, its reason over the box once", async () => {
  const { bridge } = matter(journals({ writer: {} }));
  const asked = bridge.conversation.request;
  let refuse = () => {};
  bridge.conversation.request = async (to, request) => {
    if (request.op !== "send") return asked(to, request);
    await new Promise<void>((resolve) => {
      refuse = resolve;
    });
    return {
      ok: false,
      problem: {
        code: "QUARK_STOPPING",
        message: "The quark is stopping.",
        guidance: "Send it when it's back.",
      },
    };
  };
  await conversation("writer");
  const field = await typeInto("Message Ada", "Hello team");
  await press("Send");
  expect(boxText(field)).toBe("");
  await writeIn(field, "And one more thing");
  await act(async () => refuse());
  expect(boxText(field)).toBe("Hello team\n\nAnd one more thing");
  const reasons = [...container.querySelectorAll('[role="alert"]')].filter((alert) =>
    alert.textContent?.includes("The quark is stopping."),
  );
  expect(reasons).toHaveLength(1);
  expect(reasons[0]?.textContent).toContain("Send it when it's back.");
  // One home: no row under it saying it wasn't delivered, no second Edit, no Send again.
  expect(shown()).not.toContain("Not delivered");
  expect(buttonNamed("Edit")).toBeNull();
  expect(buttonNamed("Send again")).toBeNull();
  expect(container.querySelectorAll(".conversation-user").length).toBe(0);
});

/** Matter starting again: a new window with only what window storage kept. */
async function startAgain() {
  await act(async () => root.render(null));
  const stored = Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index) ?? "";
    return [key, localStorage.getItem(key) ?? ""] as const;
  });
  forgetConversations();
  for (const [key, value] of stored) localStorage.setItem(key, value);
}

test("after a refusal, Matter starting again finds its words in the draft, and nothing in the outbox", async () => {
  let failure: string | undefined = "QUARK_STOPPING";
  const sent: string[] = [];
  matter((request, owner) => {
    if (request.op !== "send") return journals({ writer: {} })(request, owner);
    sent.push(request.id);
    return failure
      ? { ok: false, problem: { code: failure, message: "The quark is stopping." } }
      : { ok: true };
  });
  await conversation("writer");
  await typeInto("Message Ada", "Unsaved work to send");
  await press("Send");
  // Its words have one home, the draft: no row of it in the conversation.
  expect(container.querySelectorAll(".conversation-user").length).toBe(0);
  expect(keptDraft(HERE, { kind: "quark", installation: "inst-k", key: "writer" }).text).toBe(
    "Unsaved work to send",
  );
  await startAgain();
  await conversation("writer");
  expect(boxText(await messageBox(container, "Message Ada"))).toBe("Unsaved work to send");
  // Nothing on its way, and no reason left over from before.
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(shown()).not.toContain("Not delivered");
  // Sent now, it goes once.
  failure = undefined;
  await press("Send");
  expect(sent).toHaveLength(2);
  expect(boxText(await messageBox(container, "Message Ada"))).toBe("");

  // One that may have got there stays out of the box, so it can't go twice.
  failure = "AGENT_ENDED";
  await typeInto("Message Ada", "Maybe there");
  await press("Send");
  await startAgain();
  await conversation("writer");
  expect(boxText(await messageBox(container, "Message Ada"))).toBe("");
});

test("while its engine gets ready to start, the conversation says so once, under the message waiting to go or in its own line, and the box keeps its own words", async () => {
  // Each way a person waits on Claude's first download meets this: a
  // conversation moved to Claude, one started from Matter's engine tiles or
  // its first open, a quark's first message from a box, and a conversation
  // reopened after an update pinned a newer SDK, which has its history.
  const downloading = "Getting Claude ready";
  const host = conversationHost({
    engineReadiness: (engine) =>
      engine === "claude"
        ? {
            kind: "readying",
            why: downloading,
            detail: "A one-time download",
            queued: "Waits for Claude",
          }
        : undefined,
  });
  const waitingToGo: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "Plan my week",
    delivery: { state: "queued", position: [1] },
  };
  for (const [key, entries, connection] of [
    ["fresh", [], "connecting"],
    ["sent", [waitingToGo], "connecting"],
    ["reopened", [said("r1", "Earlier work"), waitingToGo], "connecting"],
    // Its Try again after a failed download: still failed as it starts again.
    ["again", [waitingToGo], "failed"],
  ] as const) {
    matter(journals({ [key]: { state: { ...ready, connection }, entries: [...entries] } }));
    await conversation(key, {}, host);
    // Said once, by the conversation: the box keeps its own words for the next message.
    expect((await messageBox(container, "Message Ada")).placeholder, key).not.toContain(
      downloading,
    );
    if (entries.length) {
      expect(shown(), key).toContain(connection === "connecting" ? `${downloading}…` : downloading);
      expect(shown(), key).not.toContain("Starting");
    }
    await act(async () => root.render(null));
  }
  // Connecting with nothing to ready, it says it connects, and starts.
  matter(
    journals({ plain: { state: { ...ready, connection: "connecting" }, entries: [waitingToGo] } }),
  );
  await conversation("plain", {}, conversationHost());
  expect((await messageBox(container, "Message Ada")).placeholder).toBe("Connecting to Claude…");
  expect(shown()).toContain("Starting");
});

test("a message starting says Claude is getting ready as soon as it is, not only when that was so as the row first drew", async () => {
  let gettingReady = false;
  const host = conversationHost({
    engineReadiness: (engine) =>
      engine === "claude" && gettingReady
        ? {
            kind: "readying",
            why: "Getting Claude ready",
            detail: "A one-time download",
            queued: "Waits for Claude",
          }
        : undefined,
  });
  const waitingToGo: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "Plan my week",
    delivery: { state: "queued", position: [1] },
  };
  matter(
    journals({
      starts: { state: { ...ready, connection: "connecting" }, entries: [waitingToGo] },
    }),
  );
  await conversation("starts", {}, host);
  expect(shown()).toContain("Starting");
  gettingReady = true;
  await conversation("starts", {}, host);
  expect(shown()).toContain("Getting Claude ready…");
  expect(shown()).not.toContain("Starting");
});

test("while Claude gets ready, a conversation's Send is taken: the message waits in the conversation, saying it waits for Claude, and the conversation says Claude is getting ready in a line of its own", async () => {
  const host = conversationHost({
    engineReadiness: (engine) =>
      engine === "claude"
        ? {
            kind: "readying",
            why: "Getting Claude ready",
            detail: "A one-time download",
            queued: "Waits for Claude",
          }
        : undefined,
  });
  for (const connection of ["stopped", "connecting"] as const) {
    const { asked } = matter(journals({ open: { state: { ...ready, connection } } }));
    await conversation("open", {}, host);
    // Said in its own line, not only in the box's placeholder.
    const line = container.querySelector("[data-first-use]");
    expect(line?.textContent, connection).toContain("Getting Claude ready");
    expect(line?.textContent, connection).toContain("A one-time download");
    await typeInto("Message Ada", "Make me a habit tracker");
    expect(buttonNamed("Send")?.disabled, connection).toBe(false);
    await press("Send");
    expect(asked.filter(({ request }) => request.op === "send").length, connection).toBe(1);
    await act(async () => root.render(null));
  }
  // What was sent waits in the conversation, saying why, until Claude is ready.
  const waiting: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "Make me a habit tracker",
    delivery: { state: "queued", position: [1] },
  };
  matter(
    journals({
      sent: { state: { ...ready, connection: "connecting" }, entries: [waiting] },
    }),
  );
  await conversation("sent", {}, host);
  expect(shown()).toContain("Make me a habit tracker");
  expect(shown()).toContain("Waits for Claude");
});

test("a message waiting for Claude to get ready has the one shape every waiting message has: a dashed bubble, why it waits, Edit and Remove, and the box keeps Send", async () => {
  const host = conversationHost({
    engineReadiness: (engine) =>
      engine === "claude"
        ? {
            kind: "readying",
            why: "Getting Claude ready",
            detail: "A one-time download",
            queued: "Waits for Claude",
          }
        : undefined,
  });
  const waiting: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "Make me a habit tracker",
    delivery: { state: "queued", position: [1] },
  };
  const taken: string[] = [];
  const takeBack: AgentControlsBridge["takeBack"] = async (_owner, id) => {
    taken.push(id);
    return { ok: true, message: { id, text: "Make me a habit tracker" } };
  };
  const { asked } = matter(
    journals({ sent: { state: { ...ready, connection: "connecting" }, entries: [waiting] } }),
    takeBack,
  );
  await conversation("sent", {}, host);
  const row = container.querySelector(".conversation-waiting-message");
  expect(row?.textContent).toContain("Make me a habit tracker");
  expect(row?.textContent).toContain("Waits for Claude");
  // Drawn once, as a waiting message: not also as a sent one.
  expect(container.querySelectorAll('[data-entry="m1"]')).toHaveLength(0);
  // Nothing runs: the box keeps Send, for a next message to wait behind it.
  expect(buttonNamed("Stop")).toBeNull();
  await typeInto("Message Ada", "And a reading list");
  expect(buttonNamed("Send")?.disabled).toBe(false);
  // Edit puts it back in the box, taken out of the queue.
  await act(async () => root.render(null));
  await conversation("sent", {}, host);
  await press("Edit");
  expect(taken).toEqual(["m1"]);
  expect(boxText(await messageBox(container, "Message Ada"))).toContain("Make me a habit tracker");
  // Remove takes it out of the queue, and puts nothing in the box.
  await act(async () => root.render(null));
  await conversation("sent", {}, host);
  await press("Remove");
  expect(taken).toEqual(["m1", "m1"]);
  expect(asked.filter(({ request }) => request.op === "stop")).toEqual([]);
});

test("a download that failed leaves a message sent meanwhile waiting, with the failure and its Try again beside it, in the look every surface gives that failure", async () => {
  let tried = 0;
  const host = conversationHost({
    engineReadiness: (engine, connection) =>
      engine === "claude" && connection === "stopped"
        ? {
            kind: "failed",
            problem: {
              code: "ENGINE_START_FAILED",
              message:
                "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
              guidance: "Check your connection, then try again.",
            },
            tryAgain: () => {
              tried += 1;
            },
            queued: "Waits for Claude",
          }
        : undefined,
  });
  const waiting: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "Make me a habit tracker",
    delivery: { state: "queued", position: [1] },
  };
  matter(journals({ kept: { state: { ...ready, connection: "stopped" }, entries: [waiting] } }));
  await conversation("kept", {}, host);
  expect(shown()).toContain("Make me a habit tracker");
  expect(shown()).toContain("Waits for Claude");
  const failure = container.querySelector(".conversation-problem[role='alert']");
  expect(failure?.textContent).toContain("Matter couldn't connect to registry.npmjs.org");
  await press("Try again");
  expect(tried).toBe(1);
});

test("a conversation resting on Claude with no SDK here says in its box that Claude gets ready when the person sends, and its Send sends", async () => {
  const { asked } = matter(journals({ rests: { state: { ...ready, connection: "stopped" } } }));
  const host = conversationHost({
    engineReadiness: (engine, connection) =>
      engine === "claude" && connection === "stopped"
        ? { kind: "note", placeholder: "Claude gets ready when you send" }
        : undefined,
  });
  await conversation("rests", {}, host);
  expect((await messageBox(container, "Message Ada")).placeholder).toBe(
    "Claude gets ready when you send",
  );
  await typeInto("Message Ada", "Plan my week");
  expect(buttonNamed("Send")?.disabled).toBe(false);
  await press("Send");
  expect(asked.filter(({ request }) => request.op === "send")).toHaveLength(1);
});

test("a conversation resting on Claude after its download failed elsewhere says that failure, with Try again, and its Send still sends", async () => {
  const { asked } = matter(journals({ rests: { state: { ...ready, connection: "stopped" } } }));
  let tried = 0;
  const host = conversationHost({
    engineReadiness: (engine, connection) =>
      engine === "claude" && connection === "stopped"
        ? {
            kind: "failed",
            problem: {
              code: "ENGINE_START_FAILED",
              message: "Claude's download from registry.npmjs.org stopped before it was whole",
              guidance: "Check your connection, then try again.",
            },
            tryAgain: () => {
              tried += 1;
            },
          }
        : undefined,
  });
  await conversation("rests", {}, host);
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain(
    "Claude's download from registry.npmjs.org stopped before it was whole",
  );
  expect(shown()).not.toContain("Claude gets ready when you send");
  await press("Try again");
  expect(tried).toBe(1);
  await typeInto("Message Ada", "Plan my week");
  expect(buttonNamed("Send")?.disabled).toBe(false);
  await press("Send");
  expect(asked.filter(({ request }) => request.op === "send")).toHaveLength(1);
});

test("Settings can retry a failed model list on an older supported engine", async () => {
  const AgentSettings = onPage(AgentSettingsReader, "agent");
  const view = viewOf();
  view.engines.claude = {
    ...INSTALLED,
    identity: { signedIn: true },
    program: {
      by: "person",
      version: "2.1.330",
      path: "~/bin/claude",
      manager: "native",
      older: { line: "Older than the tested version" },
    },
    release: { latest: "2.1.336", by: "native" },
    optionsDiscovery: {
      state: "failed",
      problem: { code: "ENGINE_OPTIONS_FAILED", message: "Claude's choices couldn't be read." },
    },
  };
  const agent = fakeAgent(view);
  await act(async () =>
    root.render(
      <AgentSettings
        agent={agent.store}
        openExternal={() => {}}
        connectCommands={async () => []}
      />,
    ),
  );
  const before = agent.asked.length;
  await press("Read Claude's choices again");
  expect(agent.asked.slice(before)).toEqual([{ type: "discover-options", engine: "claude" }]);
});

test("as the SDK's one state goes from resting through downloading, failed, downloading to ready, the conversation, a new box and Settings say the same words of it at each step", async () => {
  const problem = {
    code: "ENGINE_START_FAILED",
    message: "registry.npmjs.org answered 503 to Claude's one download",
    guidance: "Try again later.",
  };
  const downloading = { state: "downloading" as const, doing: "Downloading Claude's SDK from npm" };
  const steps: (FirstUseView | undefined)[] = [
    { state: "needed" },
    downloading,
    { state: "failed", problem },
    downloading,
    undefined,
  ];
  const every = steps.flatMap((step) => (step ? [firstUseWords("claude", step)] : []));
  /** What a surface says of the SDK: the words of `every` it holds. */
  const sdkWords = (text: string) => [...new Set(every.filter((words) => text.includes(words)))];
  const readinessAt = (step: FirstUseView | undefined) =>
    conversationHost({
      engine: () => "claude",
      engineOptions: async () => ({ options: [] }),
      engineReadiness: (engine, connection) =>
        firstUseReadiness(engine, step, connection, undefined, () => {}),
    });
  for (const step of steps) {
    const expected = step ? [firstUseWords("claude", step)] : [];
    const host = readinessAt(step);
    // A conversation at rest on Claude: its box, its Send and its setup line.
    matter(journals({ rests: { state: { ...ready, connection: "stopped" } } }));
    await conversation("rests", {}, host);
    const box = await messageBox(container, "Message Ada");
    const sendLabels = [...container.querySelectorAll("button")]
      .map((button) => button.getAttribute("aria-label") ?? "")
      .join(" ");
    const inConversation = `${box.placeholder} ${sendLabels} ${container.textContent}`;
    await act(async () => root.render(null));
    // A new box following Claude.
    await act(async () =>
      root.render(
        <ConversationHostContext.Provider value={host}>
          <QuarkScopeContext.Provider value={{ id: "team", installation: "inst-k" }}>
            <NewConversation draft="walk" label="New thread" onSend={async () => {}} />
          </QuarkScopeContext.Provider>
        </ConversationHostContext.Provider>,
      ),
    );
    await act(async () => {});
    const inBox = container.textContent ?? "";
    await act(async () => root.render(null));
    // Settings → Providers's row for Claude, drawn on Matter's page.
    const AgentSettings = onPage(AgentSettingsReader, "agent");
    const view: AgentView = {
      engines: {
        ...viewOf().engines,
        claude: {
          ...INSTALLED,
          identity: { signedIn: true, label: "sam@example.com" },
          ...(step ? { firstUse: step } : {}),
        },
      },
      session: null,
    };
    const store = fakeAgent(view).store;
    await act(async () =>
      root.render(
        <AgentSettings
          agent={{
            ...store,
            request: async () => ({ ok: true as const }),
            models: async () => ({ ok: true as const, models: [] }),
          }}
          openExternal={() => {}}
          connectCommands={async () => []}
        />,
      ),
    );
    const inSettings = container.textContent ?? "";
    await act(async () => root.render(null));
    const at = step?.state ?? "ready";
    expect(sdkWords(inConversation), `the conversation, ${at}`).toEqual(expected);
    expect(sdkWords(inBox), `the box, ${at}`).toEqual(expected);
    expect(sdkWords(inSettings), `Settings, ${at}`).toEqual(expected);
  }
});

test("a message that may have gone, or failed unexpectedly, can only go again as it was", async () => {
  let unexpected = false;
  matter((request, owner) => {
    if (request.op !== "send") return journals({ unsure: {} })(request, owner);
    if (unexpected) throw new Error("Something broke");
    return {
      ok: false,
      problem: { code: "ABORTED", message: "The call was stopped.", detail: { mayHaveRun: true } },
    };
  });
  await conversation("unsure");
  await typeInto("Message Ada", "Maybe sent");
  await press("Send");
  expect(inAlert("Send again")).toBeDefined();
  expect(inAlert("Edit")).toBeUndefined();
  unexpected = true;
  await press("Send again");
  expect(inAlert("Send again")).toBeDefined();
  expect(inAlert("Edit")).toBeUndefined();
});

/** A life's record as Matter mints one. */
const LIFE = "a".repeat(32);
/** `key`'s conversation, read as one life (`LIFE`) holding `entries`, working while `working`. */
const oneLife =
  (entries: AgentEntry[], state: AgentState = ready) =>
  (request: Asked): Answer =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state, entries }, record: LIFE }
      : { ok: true };

/** A quark's conversation under `key`, its computer away while `away` says,
 * in `windows` windows of it at once. */
const awayOrNot = (key: string, away: boolean, windows = 1) =>
  act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost()}>
        <ComputerAwayContext value={away}>
          <QuarkScopeContext.Provider value={{ id: "team", installation: "inst-k" }}>
            {Array.from({ length: windows }, (_, at) => (
              <AgentConversation
                // biome-ignore lint/suspicious/noArrayIndexKey: the same conversation, drawn again.
                key={at}
                agent={{ key, name: "Ada" }}
                onOpenLink={() => {}}
              />
            ))}
          </QuarkScopeContext.Provider>
        </ComputerAwayContext>
      </ConversationHostContext.Provider>,
    ),
  );
const sendsTo = (asked: { owner: Owner; request: Asked }[]) =>
  asked.filter((each) => each.request.op === "send");
const waitingLines = () =>
  [...container.querySelectorAll(".conversation-waiting-line")].map((each) => each.textContent);
const waitingActs = () =>
  [...container.querySelectorAll(".conversation-waiting-message button")].map(
    (each) => each.textContent,
  );

test("a message waiting for a quark's conversation never goes to the one its quark made again under the key", async () => {
  // What the conversation's computer answers a read: its life as it is then.
  let life = oneLife([said("r1", "Done")]);
  const { asked } = matter((request) => life(request));
  await awayOrNot("fix", false);
  await awayOrNot("fix", true);
  const box = await typeInto("Message Ada", "Ship it");
  await act(async () => box.form?.requestSubmit());
  expect(sendsTo(asked)).toEqual([]);
  // Meanwhile its quark made the agent again under the key: a new, empty
  // life, which the window reads once its computer is back.
  life = (request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] }, record: "b".repeat(32) }
      : { ok: true };
  await awayOrNot("fix", false);
  await act(async () => {});
  expect(sendsTo(asked)).toEqual([]);
  expect(waitingLines()).toEqual([
    "The conversation it was written in is gone, so it wasn't sent.",
  ]);
  expect(waitingActs()).toEqual(["Edit", "Remove"]);
});

test("a message dropped in flight whose conversation was replaced while away says so without claiming it wasn't sent, and can be removed", async () => {
  let life = oneLife([said("r1", "Done")]);
  const { asked, bridge } = matter((request) => life(request));
  let lose: (() => void) | undefined;
  const dropping: AgentControlsBridge = {
    ...bridge,
    conversation: {
      ...bridge.conversation,
      request: (to, request) => {
        if (request.op !== "send") return bridge.conversation.request(to, request);
        asked.push({
          owner:
            to.kind === "quark"
              ? { installation: to.installation, key: to.key }
              : { installation: "", key: "" },
          request,
        });
        return new Promise((done) => {
          lose = () =>
            done({
              ok: false,
              problem: { code: "COMPUTER_DIDNT_ANSWER", message: "studio didn't answer." },
            });
        });
      },
    },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: dropping });
  await awayOrNot("dropped", false);
  const box = await typeInto("Message Ada", "Ship it");
  await act(async () => box.form?.requestSubmit());
  expect(sendsTo(asked)).toHaveLength(1);
  // Its computer drops while the send is under way: it waits as resending.
  await awayOrNot("dropped", true);
  await act(async () => lose?.());
  await act(async () => {});
  expect(waitingLines()).toEqual(["Waits for its computer"]);
  expect(waitingActs()).toEqual([]);
  // Meanwhile its quark made the agent again under the key: a new life.
  Object.defineProperty(window, "matterAgent", { configurable: true, value: bridge });
  life = (request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] }, record: "b".repeat(32) }
      : { ok: true };
  await awayOrNot("dropped", false);
  await act(async () => {});
  expect(sendsTo(asked)).toHaveLength(1);
  expect(waitingLines()).toEqual([
    "The conversation it was written in is gone. It may have arrived there, so it wasn't sent again.",
  ]);
  expect(waitingActs()).toEqual(["Remove"]);
  await act(async () =>
    container.querySelector<HTMLButtonElement>(".conversation-waiting-message button")?.click(),
  );
  expect(waitingLines()).toEqual([]);
  const keys = Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at));
  expect(keys.some((key) => key?.startsWith("matter:ui:outbox:v1:"))).toBe(false);
});

test("two windows of one conversation: a waiting message goes once, whichever window claims it first", async () => {
  const { asked } = matter(oneLife([said("r1", "Done")]));
  await awayOrNot("two", false, 2);
  await awayOrNot("two", true, 2);
  const [first] = [...container.querySelectorAll<HTMLTextAreaElement>("textarea")];
  if (!first) throw new Error("No box");
  await writeIn(first, "Ship it");
  await act(async () => first.form?.requestSubmit());
  expect(container.querySelectorAll(".conversation-waiting-message")).toHaveLength(2);
  await awayOrNot("two", false, 2);
  await act(async () => {});
  expect(sendsTo(asked)).toHaveLength(1);
});

test("back over a new connection, Stop waits until the conversation is read over it: the turn shown may have ended", async () => {
  const working: AgentState = { ...ready, running: true, settled: false };
  const { asked, bridge } = matter(oneLife([], working));
  await awayOrNot("busy", false);
  expect(buttonNamed("Stop")).not.toBeNull();
  // The same computer over a new connection, whose read hasn't answered yet.
  const reading: AgentControlsBridge = {
    ...bridge,
    conversation: { ...bridge.conversation, snapshot: () => new Promise(() => {}) },
  };
  Object.defineProperty(window, "matterAgent", { configurable: true, value: reading });
  await awayOrNot("busy", false);
  expect(buttonNamed("Stop")).toBeNull();
  expect(asked.filter((each) => each.request.op === "stop")).toEqual([]);
});

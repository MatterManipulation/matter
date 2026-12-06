// @vitest-environment jsdom

import { AgentConversation, type AgentConversationProps, NewConversation } from "@matter/ui";
import {
  ComputerAwayContext,
  type ConversationHost,
  ConversationHostContext,
  GluonHostContext,
  intoDraft,
  QuarkScopeContext,
  WindowRouteContext,
} from "@matter/ui/host";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { engineChoice } from "../src/agent/engines.ts";
import type { AgentView, FirstUseView } from "../src/agent/view.ts";
import { AgentSettings as AgentSettingsReader } from "../src/renderer/AgentSettings.tsx";
import { drawnConversations } from "../src/renderer/drawn-conversations.ts";
import { firstUseReadiness, firstUseWords } from "../src/renderer/first-use.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { QuarkScope } from "../src/renderer/quark-runtime.tsx";
import { handOf } from "../src/renderer/touch.ts";
import type {
  AgentControlResult,
  AgentControlsBridge,
  AgentWindowRequest,
  ConversationNews,
} from "../src/sdk/agent-controls.ts";
import type { AgentEntry, AgentSnapshot } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { type Attachment, publicAttachment } from "../src/sdk/attachments.ts";
import type {
  ConfirmationRequest,
  ConfirmationResolution,
  RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { Problem } from "../src/sdk/errors.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { secretCard } from "../src/server/agent-secrets.ts";
import { useAttachments } from "../src/ui/conversation/attaching.ts";
import {
  KEPT_WITHIN_MS,
  keepAttached,
  keptAttached,
  keptDraft,
} from "../src/ui/conversation/kept-drafts.ts";
import { OTHER_BOX_WAIT_MS } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import type { GluonShowing } from "../src/ui/gluons/showing.ts";
import { HandContext } from "../src/ui/hand.ts";
import { agentStore, INSTALLED, onPage, viewOf } from "./agent-store-fixture.tsx";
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
import { pageStorage, scriptedPhone } from "./phone-fixture.ts";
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
  vi.useRealTimers();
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
  keep: AgentControlsBridge["attach"] = async (source) => ({
    ok: false,
    name: source.name,
    message: "Not here",
  }),
  opening: AgentControlResult = { ok: true },
  takeBack: AgentControlsBridge["takeBack"] = noTakeBack,
) {
  const opened: { id: string; name: string }[] = [];
  const asked: { owner: Owner; request: Asked }[] = [];
  const listeners = new Set<(news: ConversationNews) => void>();
  const bridge: AgentControlsBridge = {
    takeBack,
    copyBack: noCopyBack,
    schedules: noSchedules,
    ...noBranching,
    attach: keep,
    openAttachment: async (attachment) => {
      opened.push(attachment);
      return opening;
    },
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
  return { asked, bring, opened, bridge };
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

test.each(["words", "attached"])(
  "a closed agent box keeps its %s on disk without starting a timer",
  async (change) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { bridge } = matter(() => ({
      ok: true,
      snapshot: { seq: 0, state: ready, entries: [] },
    }));
    const target = { kind: "quark", installation: "inst-t", key: `closed-${change}` } as const;
    const writes: { text: string; files: readonly string[] }[] = [];
    // A box shown once, then closed: its agents write the page's storage.
    await act(async () =>
      root.render(
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "shown", name: "Shown" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>,
      ),
    );
    await act(async () => root.render(null));
    bridge.keepDrafts = async () => {
      writes.push({ text: keptDraft(HERE, target).text, files: keptAttached(HERE, target).files });
    };
    if (change === "words") intoDraft(HERE, target, "Keep me");
    else keepAttached(HERE, target, { files: ["notes.md"], gluons: [] });
    expect(writes).toEqual([
      {
        text: change === "words" ? "Keep me" : "",
        files: change === "attached" ? ["notes.md"] : [],
      },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each(["words", "attached"])(
  "the last agent box closing flushes its %s and ends the pending disk write",
  async (change) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { bridge } = matter(() => ({
      ok: true,
      snapshot: { seq: 0, state: ready, entries: [] },
    }));
    const target = { kind: "quark", installation: "inst-t", key: `kept-${change}` } as const;
    const writes: { text: string; files: readonly string[] }[] = [];
    bridge.keepDrafts = async () => {
      writes.push({ text: keptDraft(HERE, target).text, files: keptAttached(HERE, target).files });
    };
    const boxes = (names: string[]) =>
      act(async () =>
        root.render(
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            {names.map((name) => (
              <AgentConversation
                key={name}
                agent={{ key: target.key, name }}
                onOpenLink={() => {}}
              />
            ))}
          </QuarkScopeContext.Provider>,
        ),
      );
    await boxes(["First", "Second"]);
    if (change === "words") await writeIn(await messageBox(container, "Message First"), "Keep me");
    else keepAttached(HERE, target, { files: ["notes.md"], gluons: [] });
    await boxes(["Second"]);
    expect(writes).toEqual([]);
    await boxes([]);
    expect(vi.getTimerCount()).toBe(0);
    expect(writes).toEqual([
      {
        text: change === "words" ? "Keep me" : "",
        files: change === "attached" ? ["notes.md"] : [],
      },
    ]);
    // The next bridge must never receive a write from the box that closed.
    let unexpected = 0;
    bridge.keepDrafts = async () => {
      unexpected += 1;
    };
    delete window.matterAgent;
    await act(async () => vi.advanceTimersByTime(KEPT_WITHIN_MS));
    expect(unexpected).toBe(0);
    expect(writes).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

/** One of Tour's agents, in the life of its conversation this window reads. */
const tourAgent = (key: string): RequestCaller => ({
  kind: "quark-agent",
  quark: "Tour",
  name: key,
  conversation: { kind: "quark", installation: "inst-t", key, record: lifeOf(key) },
});
/** Main's requests as Matter's window holds them, the answers given, and a
 * way to push what waits now, as main does. */
function heldRequests(waiting: ConfirmationRequest[]) {
  const answers: ConfirmationResolution[] = [];
  let listener: ((requests: ConfirmationRequest[]) => void) | undefined;
  (globalThis as { matter?: unknown }).matter = {
    confirmations: {
      snapshot: async () => waiting,
      subscribe(next: (requests: ConfirmationRequest[]) => void) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
      resolve: async (answer: ConfirmationResolution) => {
        answers.push(answer);
        return { ok: true };
      },
    },
  };
  return {
    answers,
    push: (requests: ConfirmationRequest[]) => act(async () => listener?.(requests)),
  };
}

test("a quark's secret its agent asked for shows in that agent's conversation, and the answer goes to main", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [said("r1", "I need your token")] } }
      : { ok: true },
  );
  // One of a family: its card names the exact key, which tells it from the family's others.
  const card = secretCard(
    { prefix: "tour:", title: "Tour token", description: "From the tour site." },
    "tour:prod",
  );
  const asked = (id: string, key: string): ConfirmationRequest => ({
    ...card,
    id,
    requester: { id: "tour", installation: "inst-t", title: "Tour" },
    caller: tourAgent(key),
    askedAt: Date.now(),
  });
  const { answers, push } = heldRequests([
    asked("mine", "guide"),
    asked("another agent's", "other"),
  ]);
  try {
    await draw("guide");
    const cards = () => container.querySelectorAll('[aria-label="Waiting for your answer"]');
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.textContent).toContain("Tour");
    expect(cards()[0]?.textContent).toContain("From the tour site.");
    expect(cards()[0]?.textContent).toContain("tour:prod");
    await press("Decline");
    expect(answers).toEqual([]);
    // Its answers wait a moment after it appears, as every card's do.
    await act(async () => vi.advanceTimersByTime(700));
    await press("Decline");
    expect(answers).toEqual([{ id: "mine", decision: "cancelled" }]);
    // Answered on the waiting card instead, it leaves here too.
    await push([asked("another agent's", "other")]);
    expect(cards()).toHaveLength(0);
  } finally {
    delete (globalThis as { matter?: unknown }).matter;
  }
});

test("a request its agent's call raised shows in that agent's conversation as Matter's card does, and a decline takes the person's note to the agent", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [said("r1", "Deploying")] } }
      : { ok: true },
  );
  const deploy: ConfirmationRequest = {
    id: "deploy",
    title: "Deploy web-app?",
    rows: [{ label: "Env", value: "production", warn: true }],
    details: { label: "Changes", items: [{ title: "Fix login", body: "Sessions last a day." }] },
    confirmLabel: "Deploy",
    requester: { id: "tour", installation: "inst-t", title: "Tour" },
    caller: tourAgent("guide"),
    askedAt: Date.now(),
  };
  const { answers } = heldRequests([deploy]);
  try {
    await draw("guide");
    const card = container.querySelector('[aria-label="Waiting for your answer"]');
    for (const fact of [
      "Tour, for Tour · guide",
      "Env",
      "production",
      "Fix login",
      "Sessions last a day.",
    ])
      expect(card?.textContent).toContain(fact);
    // It stays where it was asked: nothing puts it away for later.
    expect(buttonNamed("Later")).toBeNull();
    await act(async () => vi.advanceTimersByTime(700));
    await press("Add a note for the agent");
    const note = card?.querySelector("textarea");
    if (!note) throw new Error("No note field");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        note,
        "Deploy to staging first",
      );
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press("Decline with note");
    expect(answers).toEqual([
      { id: "deploy", decision: "cancelled", note: "Deploy to staging first" },
    ]);
  } finally {
    delete (globalThis as { matter?: unknown }).matter;
  }
});

test("a quark's window shows its agent's conversation from Matter, and sends the person's message to it", async () => {
  const { asked, bring } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [said("r1", "Here is the plan")] } }
      : { ok: true },
  );
  await draw("guide");
  expect(shown()).toContain("Here is the plan");
  await bring("inst-t", {
    type: "agents-change",
    record: lifeOf("guide"),
    change: { key: "guide", seq: 1, entries: [said("r2", "Step two")] },
  });
  // Another installation's agent of the same key is another agent.
  await bring("inst-other", {
    type: "agents-change",
    record: lifeOf("guide"),
    change: { key: "guide", seq: 2, entries: [said("r3", "Not this one")] },
  });
  expect(shown()).toContain("Step two");
  expect(shown()).not.toContain("Not this one");

  const field = await typeInto("Message Guide", "Go on");
  const send = [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === "Send",
  );
  if (!send) throw new Error("No Send button");
  await act(async () => send.click());
  // To the life of the agent the window read, which another under its key isn't.
  expect(asked.at(-1)).toMatchObject({
    owner: { kind: "quark", installation: "inst-t", key: "guide", record: lifeOf("guide") },
    request: { op: "send", text: "Go on" },
  });
  expect(boxText(field)).toBe("");
});

test.each([true, false])(
  "a path in an answer opens where the quark says, with its line and column (quark opens: %s)",
  async (quarkOpens) => {
    const { bridge } = matter((request) =>
      request.op === "snapshot"
        ? {
            ok: true,
            snapshot: { seq: 0, state: ready, entries: [said("r1", "See `src/a.ts:42:7`.")] },
          }
        : { ok: true },
    );
    const matterOpened: string[] = [];
    bridge.files.open = async (_owner, path) => {
      matterOpened.push(path);
      return { ok: true };
    };
    const quarkOpened: unknown[] = [];
    await act(async () =>
      root.render(
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation
            agent={{ key: "guide", name: "Guide" }}
            onOpenLink={() => {}}
            {...(quarkOpens ? { onOpenFile: (file) => void quarkOpened.push(file) } : {})}
          />
        </QuarkScopeContext.Provider>,
      ),
    );
    const path = container.querySelector<HTMLButtonElement>("button.conversation-path");
    await act(async () => path?.click());
    if (quarkOpens) {
      expect(quarkOpened).toEqual([{ path: "src/a.ts", line: 42, column: 7 }]);
      expect(matterOpened).toEqual([]);
    } else {
      expect(matterOpened).toEqual(["src/a.ts"]);
    }
  },
);

test("a quark's window hears which of its agents' conversations it draws, and where", async () => {
  matter(() => ({ ok: true, snapshot: { seq: 0, state: ready, entries: [] } }));
  const windows = drawnConversations();
  const at = { view: "chat", params: { agent: "guide" } };
  const inWindow = (key: string) =>
    act(async () =>
      root.render(
        <WindowRouteContext.Provider
          value={{
            location: at,
            navigate: () => {},
            open: () => {},
            drawn: (conversation) => windows.drawn("quark:tour", conversation, at),
          }}
        >
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation agent={{ key, name: "Guide" }} onOpenLink={() => {}} />
          </QuarkScopeContext.Provider>
        </WindowRouteContext.Provider>,
      ),
    );
  const guide = { kind: "quark", installation: "inst-t", key: "guide" } as const;
  const scout = { kind: "quark", installation: "inst-t", key: "scout" } as const;
  await inWindow("guide");
  expect(windows.drawsIn("quark:tour", guide)).toBe(true);
  expect(windows.drawsIn("quark:tour", scout)).toBe(false);
  await inWindow("scout");
  expect(windows.drawsIn("quark:tour", guide)).toBe(false);
  expect(windows.drawsIn("quark:tour", scout)).toBe(true);
  expect(windows.placeOf(guide)).toEqual(at);
});

test("a quark agent's answers offer New chat from here only where its quark's manifest declares a fork hook, and a side question in every quark's conversation", async () => {
  const answered: AgentEntry[] = [
    said("r1", "Here is the plan"),
    { kind: "turn", id: "t1", at: 2, outcome: "completed", fork: {} } as AgentEntry,
  ];
  matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: answered } }
      : { ok: true },
  );
  const window = (forks: boolean) =>
    act(async () =>
      root.render(
        <QuarkScope
          quark={{
            installation: "inst-t",
            manifest: { id: "tour", title: "Tour", ...(forks ? { forks: true as const } : {}) },
          }}
          className="tour"
        >
          <AgentConversation agent={{ key: "guide", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScope>,
      ),
    );
  const more = () => container.querySelector('button[aria-label^="More for"]');
  const offered = async () => {
    const button = more();
    if (!(button instanceof HTMLButtonElement)) throw new Error("No More button");
    await act(async () => button.click());
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (item) => item.textContent,
    );
    await act(async () => button.click());
    return items;
  };
  await window(false);
  expect(shown()).toContain("Here is the plan");
  // A side question needs nothing of the quark: its engine keeps it.
  expect(await offered()).toEqual(["Side questionAsk about this without adding to the chat"]);
  await window(true);
  expect(await offered()).toEqual([
    "New chat from here",
    "Side questionAsk about this without adding to the chat",
  ]);
});

test("an engine that answers no side question offers none", async () => {
  // OpenCode makes no throwaway copy of a conversation.
  const opencode = engineChoice("opencode");
  expect(opencode.side).toBe(false);
  expect(engineChoice("claude").side).toBe(true);
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 0,
            state: { ...ready, engine: opencode.id, engines: [opencode] },
            entries: [
              said("r1", "Here is the plan"),
              { kind: "turn", id: "t1", at: 2, outcome: "completed" } as AgentEntry,
            ],
          },
        }
      : { ok: true },
  );
  await act(async () =>
    root.render(
      <QuarkScope
        quark={{ installation: "inst-t", manifest: { id: "tour", title: "Tour" } }}
        className="tour"
      >
        <AgentConversation agent={{ key: "guide", name: "Guide" }} onOpenLink={() => {}} />
      </QuarkScope>,
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="More for"]')?.click(),
  );
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((each) => each.textContent);
  expect(items.some((text) => text?.startsWith("Side question"))).toBe(false);
});

test("an agent drawn with its own mark and colour shows them as it works, in place of its quark's icon", async () => {
  const thinking: AgentEntry = { kind: "thought", id: "th", at: 2, turn: "t1", text: "Weighing" };
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 0,
            state: { ...ready, running: true, settled: false },
            entries: [said("r1", "Here is the plan"), thinking],
          },
        }
      : { ok: true },
  );
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
        <AgentConversation
          agent={{
            key: "guide-at-work",
            name: "Guide",
            color: "#ff8800",
            mark: <svg aria-label="Guide's mark" />,
          }}
          onOpenLink={() => {}}
        />
      </QuarkScopeContext.Provider>,
    ),
  );
  const answer = container.querySelector('section[aria-label="Guide"]');
  expect(answer?.textContent).toContain("Here is the plan");
  expect(answer?.querySelector('[aria-label="Guide\'s mark"]')).not.toBeNull();
  expect(answer?.getAttribute("style")).toContain("#ff8800");
});

test("what Stop gave back while a quark's window was closed goes into its box whole as it opens again, ahead of what was typed, and out of the conversation", async () => {
  // Typed into no box this page holds: it waits for the box it was typed into first.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const copy: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000009",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  const spec = {
    quark: { id: "notes", installation: "inst-n", title: "Notes" },
    kind: "note",
    id: "n-1",
    title: "The spec",
  };
  let entries: AgentEntry[] = [said("a1", "Working on it")];
  const { asked, bridge } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries } }
      : { ok: true },
  );
  // Main answers the box that asks first with the message whole.
  const took: string[] = [];
  bridge.takeBack = async (_owner, id) => {
    took.push(id);
    return { ok: true, message: { text: "use pnpm", gluons: [spec], attachments: [copy] } };
  };
  await draw("stopped");
  await typeInto("Message Guide", "and the docs");
  await act(async () => root.render(null));
  // Stop gave the person's message back with no window open.
  const back: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "use pnpm",
    gluons: [spec],
    attachments: [publicAttachment(copy)],
    delivery: { state: "returning" },
  };
  entries = [...entries, back];
  await draw("stopped");
  await act(async () => vi.advanceTimersByTime(OTHER_BOX_WAIT_MS));
  await vi.waitFor(async () =>
    expect(boxText(await messageBox(container, "Message Guide"))).toBe("use pnpm\n\nand the docs"),
  );
  expect(took).toEqual(["m1"]);
  // What it carried sits over the words as chips again.
  expect(
    [...container.querySelectorAll('[aria-label="Attached"] li')].map((chip) => chip.textContent),
  ).toEqual(["shot.png", "The spec"]);
  expect(container.querySelector('[role="log"]')?.textContent).not.toContain("use pnpm");
  // It goes again whole: its words, the copy Matter keeps and its gluon.
  await act(async () => buttonNamed("Send")?.click());
  expect(asked.at(-1)?.request).toMatchObject({
    op: "send",
    text: "use pnpm\n\nand the docs",
    attachments: [copy],
    gluons: [spec],
  });
});

test("a message Stop may have come before its agent read says so, and Edit puts it into the box whole, leaving it in the conversation", async () => {
  const copy: Attachment = {
    id: "7c6b1d1e-0000-4000-8000-000000000009",
    name: "shot.png",
    kind: "image",
    type: "image/png",
    size: 3,
  };
  const spec = {
    quark: { id: "notes", installation: "inst-n", title: "Notes" },
    kind: "note",
    id: "n-1",
    title: "The spec",
  };
  const steer = (turn: string, text: string, at: number): AgentEntry => ({
    kind: "message",
    id: `m-${turn}`,
    at,
    from: { kind: "person" },
    text,
    gluons: [spec],
    attachments: [publicAttachment(copy)],
    delivery: { state: "accepted", turn, steered: true },
  });
  const ended = (turn: string, at: number): AgentEntry => ({
    kind: "turn",
    id: turn,
    at,
    outcome: "cancelled",
  });
  const { bridge } = matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 0,
            state: ready,
            entries: [
              said("a1", "Working on it"),
              steer("t1", "use pnpm", 2),
              ended("t1", 3),
              // Its agent answered after this one: it read it.
              { ...said("a2", "Using npm"), at: 4, turn: "t2" },
              steer("t2", "use npm", 5),
              { ...said("a3", "Switching"), at: 6, turn: "t2" },
              ended("t2", 7),
            ],
          },
        }
      : { ok: true },
  );
  // Main copies back the message whole, its attachment as Matter's record.
  const copied: string[] = [];
  bridge.copyBack = async (_owner, id) => {
    copied.push(id);
    return { ok: true, message: { text: "use pnpm", gluons: [spec], attachments: [copy] } };
  };
  await draw("unsure");
  const lines = () =>
    [...container.querySelectorAll(".conversation-user")].map((message) =>
      message.textContent?.includes("You pressed Stop, maybe before the agent read this"),
    );
  expect(lines()).toEqual([true, false]);
  await act(async () => buttonNamed("Edit")?.click());
  expect(copied).toEqual(["m-t1"]);
  expect(boxText(await messageBox(container, "Message Guide"))).toBe("use pnpm");
  expect(
    [...container.querySelectorAll('[aria-label="Attached"] li')].map((chip) => chip.textContent),
  ).toEqual(["shot.png", "The spec"]);
  // The message itself stays as it was.
  expect(container.querySelector('[role="log"]')?.textContent).toContain("use pnpm");
});

test("what Stop gave back of the person's in an agent's journal goes back into its box with the gluons it carried", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const checkout = {
    quark: { id: "code", installation: "inst-c", title: "Code" },
    kind: "session",
    id: "s-1",
    title: "Checkout",
  };
  const back: AgentEntry = {
    kind: "message",
    id: "m1",
    at: 2,
    from: { kind: "person" },
    text: "use pnpm",
    gluons: [checkout],
    delivery: { state: "returning" },
  };
  const { bridge } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [said("a1", "On it"), back] } }
      : { ok: true },
  );
  bridge.takeBack = async () => ({ ok: true, message: { text: "use pnpm", gluons: [checkout] } });
  await draw("stopped-gluons");
  await act(async () => vi.advanceTimersByTime(OTHER_BOX_WAIT_MS));
  await vi.waitFor(async () =>
    expect(boxText(await messageBox(container, "Message Guide"))).toBe("use pnpm"),
  );
  expect(buttonNamed("Remove Checkout")).not.toBeNull();
});

test("a refused message says why, and Edit puts it into the box to change and send again, leaving it in the conversation", async () => {
  const { bridge } = matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 0,
            state: ready,
            entries: [
              {
                kind: "message",
                id: "m-1",
                at: 1,
                from: { kind: "person" },
                text: "What's in this picture?",
                delivery: { state: "rejected", reason: "lighthouse.png is gone" },
              },
            ],
          },
        }
      : { ok: true },
  );
  const copied: string[] = [];
  bridge.copyBack = async (_owner, id) => {
    copied.push(id);
    return { ok: true, message: { text: "What's in this picture?" } };
  };
  await draw("refused");
  expect(container.querySelector('[role="log"]')?.textContent).toContain("lighthouse.png is gone");
  await act(async () => buttonNamed("Edit")?.click());
  expect(copied).toEqual(["m-1"]);
  expect(boxText(await messageBox(container, "Message Guide"))).toBe("What's in this picture?");
  expect(container.querySelector('[role="log"]')?.textContent).toContain("What's in this picture?");
});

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

test("an agent its quark hasn't opened shows why and takes no message, and shows its conversation once news of it comes", async () => {
  let opened = false;
  const { bring } = matter(() =>
    opened
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [said("r1", "Ready now")] } }
      : { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "This agent isn't open." } },
  );
  await draw("guide");
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(buttonNamed("Send")?.disabled ?? true).toBe(true);
  opened = true;
  await bring("inst-t", {
    type: "agents-change",
    record: lifeOf("guide"),
    change: { key: "guide", seq: 1, entries: [] },
  });
  expect(shown()).toContain("Ready now");
});

test("a resting agent takes the person's message, and one whose engine failed says why and takes it too", async () => {
  const resting: AgentState = { ...ready, connection: "stopped" };
  const { asked, bring } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: resting, entries: [] } }
      : { ok: true },
  );
  await draw("guide");
  const type = async (text: string) => {
    await typeInto("Message Guide", text);
    const send = [...container.querySelectorAll("button")].find(
      (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === "Send",
    );
    if (!send) throw new Error("No Send button");
    await act(async () => send.click());
  };
  await type("Wake up");
  expect(asked.at(-1)?.request).toMatchObject({ op: "send", text: "Wake up" });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await bring("inst-t", {
    type: "agents-change",
    record: lifeOf("guide"),
    change: {
      key: "guide",
      seq: 1,
      state: { ...ready, connection: "failed", problem: "The engine stopped" },
      entries: [],
    },
  });
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  await type("Try again");
  expect(asked.at(-1)?.request).toMatchObject({ op: "send", text: "Try again" });
});

test("an agent opened while the window's first read was on its way shows once read again", async () => {
  let reads = 0;
  let bring: ((installation: string, news: Told) => Promise<void>) | undefined;
  let brought: Promise<void> | undefined;
  const fake = matter((request) => {
    if (request.op !== "snapshot") return { ok: true };
    reads += 1;
    // Its quark opens it while the first read is on its way.
    if (reads === 1) {
      brought = bring?.("inst-t", {
        type: "agents-change",
        record: lifeOf("guide"),
        change: { key: "guide", seq: 1, entries: [] },
      });
      return { ok: false, problem: { code: "AGENT_NOT_OPEN", message: "This agent isn't open." } };
    }
    return { ok: true, snapshot: { seq: 1, state: ready, entries: [said("r1", "Opened")] } };
  });
  bring = fake.bring;
  await draw("guide");
  await brought;
  expect(shown()).toContain("Opened");
});

test("the person attaches a file to a quark's agent as to Matter's agent: it goes with their message, and opens from it", async () => {
  const kept = {
    id: "0b6f3c1e-7d2a-4c55-9a1e-3f8b2d6c4e90",
    name: "plan.txt",
    kind: "file" as const,
    type: "text/plain",
    size: 3,
  };
  const { asked, opened } = matter(
    (request) =>
      request.op === "snapshot"
        ? {
            ok: true,
            snapshot: {
              seq: 0,
              state: ready,
              entries: [
                {
                  kind: "message",
                  id: "u1",
                  at: 1,
                  from: { kind: "person" },
                  text: "Earlier",
                  delivery: { state: "accepted" },
                  attachments: [{ id: kept.id, name: "old.txt" }],
                },
              ],
            },
          }
        : { ok: true },
    async () => ({ ok: true, attachment: kept }),
  );
  await draw("planner");
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
  await act(async () => {
    if (!picker) throw new Error("No file picker");
    Object.defineProperty(picker, "files", {
      value: [new File([new Uint8Array([1, 2, 3])], "plan.txt")],
      configurable: true,
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
  const send = [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === "Send",
  );
  if (!send) throw new Error("No Send button");
  await act(async () => send.click());
  expect(asked.at(-1)).toMatchObject({ request: { op: "send", text: "", attachments: [kept] } });
  const earlier = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("old.txt"),
  );
  if (!earlier) throw new Error("The sent attachment isn't shown");
  await act(async () => earlier.click());
  expect(opened).toEqual([{ id: kept.id, name: "old.txt" }]);
});

test.each([
  [
    "its computer never answered",
    { code: "COMPUTER_DIDNT_ANSWER", message: "Mac didn't answer." },
    "Its computer never confirmed it got this. Attach it again.",
  ],
  [
    "it failed otherwise",
    { code: "ATTACHMENT_UNREADABLE", message: "Unreadable." },
    "Couldn't be attached",
  ],
])("a file whose upload %s says so on its chip", async (_, failure, words) => {
  matter(
    (request) =>
      request.op === "snapshot"
        ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] } }
        : { ok: true },
    async () => {
      throw failure;
    },
  );
  await draw("planner");
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
  await act(async () => {
    if (!picker) throw new Error("No file picker");
    Object.defineProperty(picker, "files", {
      value: [new File([new Uint8Array([1, 2, 3])], "plan.txt")],
      configurable: true,
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
  const chip = [...container.querySelectorAll("li")].find((item) =>
    item.textContent?.includes("plan.txt"),
  );
  expect(chip?.textContent).toContain(words);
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

test("a sent attachment that can't be opened says why where it was clicked", async () => {
  matter(
    (request) =>
      request.op === "snapshot"
        ? {
            ok: true,
            snapshot: {
              seq: 0,
              state: ready,
              entries: [
                {
                  kind: "message",
                  id: "u1",
                  at: 1,
                  from: { kind: "person" },
                  text: "Earlier",
                  delivery: { state: "accepted" },
                  attachments: [{ id: "a".repeat(32), name: "old.txt" }],
                },
              ],
            },
          }
        : { ok: true },
    undefined,
    { ok: false, problem: { code: "ATTACHMENT_NOT_FOUND", message: "Gone from Matter" } },
  );
  await draw("keeper");
  const earlier = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes("old.txt"),
  );
  await act(async () => earlier?.click());
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Gone from Matter");
});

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
const buttonNamed = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name,
  ) ?? null;

test("a held item is one card: Matter's head with its live name, its state and two ways, over what its owner adds, drawn once in a reply, opening beside at a press", async () => {
  const thread = {
    quark: { id: "code", installation: "inst-c", title: "Code" },
    kind: "thread-gluon",
    id: "t-1",
    title: "Find heaviest particle",
  };
  const spec = { ...thread, id: "t-3", title: "Spec" };
  // The owner's words, which it changes as the thread is renamed.
  const titles = new Map<string, string>();
  const tellers = new Map<string, Set<(showing: GluonShowing) => void>>();
  const said = (id: string, title: string): GluonShowing => ({
    state: "live",
    title: titles.get(id) ?? title,
    status: "particles · Done",
    needsYou: false,
  });
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      const heard = tellers.get(gluon.id) ?? new Set();
      tellers.set(gluon.id, heard.add(listener));
      listener(said(gluon.id, gluon.title));
      return () => void heard.delete(listener);
    },
  };
  const rename = (id: string, title: string) => {
    titles.set(id, title);
    for (const tell of tellers.get(id) ?? []) tell(said(id, title));
  };
  const call = (id: string, title: string) => ({
    kind: "tool",
    id,
    at: 2,
    turn: "t1",
    title,
    status: "completed",
    gluons: [thread],
  });
  matter(() => ({
    ok: true,
    snapshot: {
      seq: 0,
      state: ready,
      entries: [
        {
          kind: "message",
          id: "m1",
          at: 1,
          from: { kind: "person" },
          text: "Start it and rename it",
          delivery: { state: "accepted", turn: "t1" },
        },
        call("c1", "Start a Code thread"),
        call("c2", "Rename a Code thread"),
        { kind: "reply", id: "r1", at: 3, turn: "t1", text: "Renamed." },
        { kind: "turn", id: "t1", at: 4, outcome: "completed" },
      ] as AgentEntry[],
    },
  }));
  keepAttached(
    HERE,
    { kind: "quark", installation: "inst-t", key: "beside" },
    { files: [], gluons: [spec] },
  );
  await act(async () =>
    root.render(
      <GluonHostContext.Provider value={host}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation agent={{ key: "beside", name: "Guide" }} onOpenLink={() => {}} />
        </QuarkScopeContext.Provider>
      </GluonHostContext.Provider>,
    ),
  );
  const cards = () => [...container.querySelectorAll<HTMLElement>(".conversation-held li")];
  // Two calls of one reply brought it: one card, under the last.
  expect(cards()).toHaveLength(1);
  const [card] = cards();
  if (!card) throw new Error("No card");
  const parts = () => ({
    names: [...card.querySelectorAll(".matter-gluon-title")].map((each) => each.textContent),
    states: [...card.querySelectorAll(".matter-gluon-status")].map((each) => each.textContent),
    ways: [...card.querySelectorAll("button[aria-label]")].map((each) =>
      each.getAttribute("aria-label"),
    ),
    owner: card.textContent?.match(/The box of/g)?.length ?? 0,
  });
  expect(parts()).toEqual({
    names: ["Find heaviest particle"],
    states: ["particles · Done"],
    ways: ["Open Find heaviest particle beside", "Open Find heaviest particle in Code"],
    owner: 1,
  });
  // Renamed by its owner, the card and the message box's chip say the new name.
  await act(async () => {
    rename("t-1", "Particle masses");
    rename("t-3", "Spec v2");
  });
  expect(parts().names).toEqual(["Particle masses"]);
  expect(buttonNamed("Remove Spec v2")).not.toBeNull();
  const besideNow = () =>
    [...container.querySelectorAll("aside")].map((panel) => [
      panel.getAttribute("aria-label"),
      panel.textContent?.includes("The box of"),
    ]);
  expect(besideNow()).toEqual([]);
  // A press on its head opens it beside; its own preview folds meanwhile.
  const head = card.querySelector<HTMLButtonElement>(".matter-gluon-main");
  await act(async () => head?.click());
  expect(besideNow()).toEqual([["Particle masses", true]]);
  expect(parts().owner).toBe(0);
  expect(buttonNamed("Open Particle masses beside")?.getAttribute("aria-pressed")).toBe("true");
  // The chip's peek is the same card, and Open beside puts the peek away.
  await act(async () => buttonNamed("Spec v2")?.click());
  const peek = document.querySelector('[role="dialog"][aria-label="Spec v2"]');
  expect(peek?.querySelectorAll(".matter-gluon-card")).toHaveLength(1);
  await act(async () =>
    peek?.querySelector<HTMLButtonElement>('[aria-label="Open Spec v2 beside"]')?.click(),
  );
  expect(document.querySelector('[role="dialog"][aria-label="Spec v2"]')).toBeNull();
  expect(besideNow()).toEqual([["Spec v2", true]]);
  // Its own window is an icon in the panel's head, named for its quark.
  const toWindow = [...container.querySelectorAll("aside button")].find(
    (each) => each.getAttribute("aria-label") === "Open in Code",
  );
  expect(toWindow?.closest("aside")?.getAttribute("aria-label")).toBe("Spec v2");
  await act(async () => buttonNamed("Close Spec v2")?.click());
  expect(besideNow()).toEqual([]);
});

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
  // The call's card in the transcript stays round 1's, no longer the one beside.
  expect(buttonNamed("Open Logo, round 1 beside")?.getAttribute("aria-pressed")).toBe("false");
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

test("a quark agent's conversation offers Matter's access switches and sends the gluons the person added with the message", async () => {
  const { asked } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] } }
      : { ok: true },
  );
  const checkout = {
    quark: { id: "code", installation: "inst-c", title: "Code" },
    kind: "session",
    id: "s-1",
    title: "Checkout",
  };
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost({ allowed: true })}>
        <GluonHostContext.Provider value={gluonHost([checkout])}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation agent={{ key: "guide", name: "Guide" }} onOpenLink={() => {}} />
          </QuarkScopeContext.Provider>
        </GluonHostContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  await act(async () => buttonNamed("Show agent controls")?.click());
  expect(buttonNamed("Allowed actions")).not.toBeNull();
  await act(async () => buttonNamed("Add to the message")?.click());
  const menu = container.querySelector('[role="menu"][aria-label="Add to the message"]');
  const item = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find((entry) =>
    entry.textContent?.startsWith("Add from a quark"),
  );
  await act(async () => item?.click());
  // The picker's first look asks as it opens.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const option = [...container.querySelectorAll<HTMLElement>('[role="option"]')].find((entry) =>
    entry.textContent?.includes("Checkout"),
  );
  await act(async () => option?.click());
  expect(buttonNamed("Remove Checkout")).not.toBeNull();
  await act(async () => buttonNamed("Send")?.click());
  expect(asked.at(-1)).toMatchObject({ request: { op: "send", gluons: [checkout] } });
  // Sent, it leaves the next message.
  expect(buttonNamed("Remove Checkout")).toBeNull();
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
                "This Claude Code version is too old Update Claude Code in Settings → Agent, or the way you installed it.",
            },
            entries: [],
          },
        }
      : { ok: true },
  );
  await drawInMatter("guide", conversationHost({ tooOld: (engine) => engine === "claude" }));
  const alert = container.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Update Claude Code in Settings → Agent");
  expect([...(alert?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([]);
});

test("a quark agent whose engine needs setting up is set up where its conversation is", async () => {
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: { seq: 0, state: { ...ready, connection: "needsSignIn" }, entries: [] },
        }
      : { ok: true },
  );
  const asked: [string | undefined, string][] = [];
  await drawInMatter(
    "guide",
    conversationHost({
      engineSetup: (engine, connection) => {
        asked.push([engine, connection]);
        return <p>Sign in to Claude here</p>;
      },
    }),
  );
  expect(shown()).toContain("Sign in to Claude here");
  expect(asked.at(-1)).toEqual(["claude", "needsSignIn"]);
});

test("what shows before anything is said shows in Matter's page, once the journal is read and the engine needs nothing", async () => {
  matter(journals({ hello: { state: ready } }));
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={conversationHost()}>
        <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
          <AgentConversation
            agent={{ key: "hello", name: "Guide" }}
            onOpenLink={() => {}}
            empty={<p>Say hello</p>}
          />
        </QuarkScopeContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  expect(shown()).toContain("Say hello");
});

test("a quark agent waiting for how agents work offers the choice where its conversation is", async () => {
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: { seq: 0, state: { ...ready, connection: "needsAccess" }, entries: [] },
        }
      : { ok: true },
  );
  await drawInMatter("guide", conversationHost({ accessChoice: () => <p>Choose here</p> }));
  expect(shown()).toContain("Choose here");
  // Nothing goes to it before the choice.
  expect((await messageBox(container)).disabled).toBe(true);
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

test("a quark's own composer keeps the gluons added for the quark to send, and lets go of those that went", async () => {
  matter(() => ({ ok: true }));
  const checkout = {
    quark: { id: "code", installation: "inst-c", title: "Code" },
    kind: "session",
    id: "s-1",
    title: "Checkout",
  };
  let draft: ReturnType<typeof useAttachments> | undefined;
  const Draft = () => {
    draft = useAttachments({ kind: "quark", installation: "inst-p", key: "chat" });
    return <p>Adding: {draft.gluons.items.map((each) => each.title).join(", ")}</p>;
  };
  const drawDraft = () =>
    act(async () =>
      root.render(
        <QuarkScopeContext.Provider value={{ id: "planner", installation: "inst-p" }}>
          <Draft />
        </QuarkScopeContext.Provider>,
      ),
    );
  await drawDraft();
  await act(async () => draft?.gluons.change([checkout]));
  // Kept while the window closes and opens again.
  await act(async () => root.render(null));
  await drawDraft();
  expect(shown()).toContain("Adding: Checkout");
  // As a quark keeps it with a queued message: a copy.
  await act(async () => draft?.sent({ ready: [], gluons: [{ ...checkout }] }));
  expect(shown()).not.toContain("Checkout");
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

test("Stop stops an agent at work or holding a message", async () => {
  const working: AgentState = { ...ready, running: true, settled: false };
  const connecting: AgentState = { ...ready, connection: "connecting", settled: false };
  const { asked } = matter(
    journals({
      working: { state: working },
      // Still connecting, with a message waiting for it.
      holding: {
        state: connecting,
        entries: [
          {
            kind: "message",
            id: "m1",
            at: 1,
            from: { kind: "person" },
            text: "When you can",
            delivery: { state: "queued", position: [1] },
          },
        ],
      },
      // Only connecting, there's nothing to stop.
      idle: { state: connecting },
    }),
  );
  const stops = () =>
    asked.filter(({ request }) => request.op === "stop").map(({ owner }) => owner.key);
  await conversation("working");
  await press("Stop");
  expect(stops()).toEqual(["working"]);
  await conversation("holding");
  await press("Stop");
  expect(stops()).toEqual(["working", "holding"]);
  await conversation("idle");
  expect(buttonNamed("Stop")).toBeNull();
});

test("a journal that can't be written is tried again through Matter", async () => {
  const { asked } = matter(
    journals({ full: { state: { ...ready, journalProblem: "The disk is full." } } }),
  );
  await conversation("full");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("The disk is full.");
  await press("Try again");
  expect(asked.at(-1)).toMatchObject({ owner: { key: "full" }, request: { op: "retry" } });
});

test("a conversation Matter's tools don't reach says so with Reconnect, and the line goes when they are back", async () => {
  const line = "Matter's tools aren't reaching this conversation.";
  const { asked } = matter(journals({ lost: { state: { ...ready, toolsProblem: line } } }));
  await conversation("lost");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(line);
  await press("Reconnect");
  expect(asked.at(-1)).toMatchObject({ owner: { key: "lost" }, request: { op: "reconnect" } });
  await act(async () => root.render(null));
  matter(journals({ lost: { state: ready } }));
  await conversation("lost");
  expect(buttonNamed("Reconnect")).toBeNull();
});

test("while its agent works, Matter's tools line says Reconnect stops that work, and reads as reconnecting once pressed", async () => {
  const line = "Matter's tools aren't reaching this conversation.";
  const lost = { ...ready, toolsProblem: line };
  const { asked } = matter(journals({ working: { state: { ...lost, running: true } } }));
  await conversation("working");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Reconnecting stops the work under way.",
  );
  await press("Stop and reconnect");
  expect(asked.at(-1)).toMatchObject({ owner: { key: "working" }, request: { op: "reconnect" } });
  await act(async () => root.render(null));
  const { asked: after } = matter(
    journals({ working: { state: { ...lost, toolsReconnecting: true } } }),
  );
  await conversation("working");
  const busy = buttonNamed("Reconnecting…");
  expect(busy?.getAttribute("aria-busy")).toBe("true");
  const count = after.length;
  await press("Reconnecting…");
  expect(after).toHaveLength(count);
});

test("while its agent installs, the box takes words, Send says why it is off, and the words wait for the agent", async () => {
  const { asked } = matter(journals({ waits: { state: { ...ready, connection: "needsSetup" } } }));
  let readiness: ReturnType<NonNullable<ConversationHost["engineReadiness"]>> = {
    kind: "waiting",
    why: "Claude is still installing",
  };
  const heard = new Set<() => void>();
  const host = conversationHost({
    engineReadiness: () => readiness,
    setupChanges: {
      subscribe: (listener) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
      get: () => readiness,
    },
  });
  await conversation("waits", {}, host);
  const box = await messageBox(container, "Message Ada");
  // Its own words, quiet: nothing is asked of the person.
  expect(box.placeholder).not.toMatch(/Claude|above|below/);
  expect(box.closest("[data-blocked]")).toBeNull();
  await typeInto("Message Ada", "Plan my week");
  const send = buttonNamed("Claude is still installing");
  expect(send?.getAttribute("aria-disabled")).toBe("true");
  expect(send?.disabled).toBe(false);
  await act(async () => send?.click());
  expect(asked.filter(({ request }) => request.op === "send")).toEqual([]);
  // Once the person must act, the box says what to do, in the warning look.
  readiness = { kind: "blocked", placeholder: "Sign in to Claude to start" };
  await act(async () => {
    for (const listener of heard) listener();
  });
  expect((await messageBox(container, "Message Ada")).placeholder).toBe(
    "Sign in to Claude to start",
  );
  expect(box.closest("[data-blocked]")).not.toBeNull();
  // Ready, the words are still there, and Send sends them.
  await act(async () => root.render(null));
  matter(journals({ waits: { state: ready } }));
  await conversation("waits", {}, conversationHost());
  expect((await messageBox(container, "Message Ada")).value).toBe("Plan my week");
  expect(buttonNamed("Send")?.disabled).toBe(false);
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
    undefined,
    undefined,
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
    // Settings → Agent's row for Claude, drawn on Matter's page.
    const AgentSettings = onPage(AgentSettingsReader, "agent");
    const store = agentStore(undefined);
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
    await act(async () =>
      root.render(
        <AgentSettings
          agent={{
            ...store,
            get: () => ({ ...store.get(), view }),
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

test("one agent's conversation the person only watches says why its input is closed, and keeps Stop while the agent works", async () => {
  const { asked } = matter(
    journals({ watched: { state: { ...ready, running: true, settled: false } } }),
  );
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
        <AgentConversation
          agent={{ key: "watched", name: "Thread" }}
          closed="The main agent writes here"
          onOpenLink={() => {}}
        />
      </QuarkScopeContext.Provider>,
    ),
  );
  expect((await messageBox(container, "Message Thread")).placeholder).toBe(
    "The main agent writes here",
  );
  expect(buttonNamed("Send")?.disabled ?? true).toBe(true);
  await press("Stop");
  expect(asked.at(-1)).toMatchObject({ owner: { key: "watched" }, request: { op: "stop" } });
});

test("Matter's access key shows once in the message box, and opens the allowed actions in place", async () => {
  const model = {
    id: "model",
    name: "Model",
    value: "fast",
    values: [
      { value: "fast", name: "Fast" },
      { value: "deep", name: "Deep" },
    ],
  };
  let opened = 0;
  const access = conversationHost({
    allowed: true,
    allowedActions: () => <p>The allowed actions</p>,
    openAllowed: () => opened++,
  });
  // Keys the person sees: none inside what is hidden.
  const keys = () =>
    [...container.querySelectorAll("button")].filter(
      (item) => item.getAttribute("aria-label") === "Allowed actions" && !item.closest("[hidden]"),
    ).length;
  matter(journals({ keyed: { state: { ...ready, options: [model] } } }));
  await conversation("keyed", {}, access);
  expect(keys()).toBe(1);
  await press("Allowed actions");
  const list = container.querySelector('[role="dialog"][aria-label="Allowed actions"]');
  expect(list?.textContent).toContain("The allowed actions");
  expect(opened).toBe(0);
  // Its last row leads to the page.
  await press("Open in Settings");
  expect(opened).toBe(1);
  // The agent's picker beside it adds none.
  await press("Agent and model");
  expect(keys()).toBe(1);
});

test("a refused message comes back into the box with what it carried", async () => {
  const kept = {
    id: "0b6f3c1e-7d2a-4c55-9a1e-3f8b2d6c4e90",
    name: "plan.txt",
    kind: "file" as const,
    type: "text/plain",
    size: 3,
  };
  const sent: { id: string; attachments?: unknown }[] = [];
  matter(
    (request, owner) => {
      if (request.op !== "send") return journals({ long: {} })(request, owner);
      sent.push({ id: request.id, attachments: request.attachments });
      return {
        ok: false,
        problem: { code: "MESSAGE_TOO_LONG", message: "That message is too long." },
      };
    },
    async () => ({ ok: true, attachment: kept }),
  );
  await conversation("long");
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]');
  await act(async () => {
    if (!picker) throw new Error("No file picker");
    Object.defineProperty(picker, "files", {
      value: [new File([new Uint8Array([1, 2, 3])], "plan.txt")],
      configurable: true,
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
  const field = await typeInto("Message Ada", "A very long plan");
  await press("Send");
  expect(boxText(field)).toBe("A very long plan");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "That message is too long.",
  );
  expect(buttonNamed("Remove plan.txt")).not.toBeNull();
  await typeInto("Message Ada", "A short plan");
  await press("Send");
  // Refused again, its reason shows once, not beside the one before.
  expect(
    [...container.querySelectorAll('[role="alert"]')].filter((alert) =>
      alert.textContent?.includes("That message is too long."),
    ),
  ).toHaveLength(1);
  expect(sent[1]?.attachments).toEqual([kept]);
  expect(sent[1]?.id).not.toBe(sent[0]?.id);
});

test("one agent's conversation names its answers as the quark names the agent, and shows what it shows before anything is said", async () => {
  const { bring } = matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: ready, entries: [] } }
      : { ok: true },
  );
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
        <AgentConversation
          agent={{ key: "docent", name: "Guide" }}
          onOpenLink={() => {}}
          empty={<p>Ask the guide anything</p>}
        />
      </QuarkScopeContext.Provider>,
    ),
  );
  expect(shown()).toContain("Ask the guide anything");
  await bring("inst-t", {
    type: "agents-change",
    record: lifeOf("docent"),
    change: {
      key: "docent",
      seq: 1,
      entries: [
        {
          kind: "reply",
          id: "r1",
          at: 1,
          turn: "t1",
          text: "Hello",
          agent: { id: "claude", name: "Claude" },
        },
      ],
    },
  });
  expect(container.querySelector('section[aria-label="Guide"]')?.textContent).toContain("Hello");
});

test("the quark hears when the person has read a conversation to its latest entry, once for each later one", async () => {
  const { bring } = matter(journals({ reader: { entries: [said("r1", "First")] } }));
  const read: number[] = [];
  const onCaughtUp = (at: number) => read.push(at);
  await conversation("reader", { onCaughtUp });
  expect(read).toEqual([1]);
  await conversation("reader", { onCaughtUp });
  expect(read).toEqual([1]);
  await bring("inst-k", {
    type: "agents-change",
    record: lifeOf("reader"),
    change: {
      key: "reader",
      seq: 1,
      entries: [{ kind: "reply", id: "r2", at: 7, turn: "t2", text: "Second" }],
    },
  });
  expect(read).toEqual([1, 7]);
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

test("the quark hears the conversation read only once the journal is", async () => {
  matter(
    journals({
      slow: { entries: [{ kind: "reply", id: "r1", at: 90, turn: "t1", text: "Late" }] },
    }),
  );
  const bridge = window.matterAgent;
  if (!bridge) throw new Error("No bridge");
  const answer = bridge.conversation.snapshot;
  let release: (() => void) | undefined;
  bridge.conversation.snapshot = (owner) =>
    new Promise((resolve) => {
      release = () => void answer(owner).then(resolve);
    });
  const read: number[] = [];
  await conversation("slow", { onCaughtUp: (at) => read.push(at) });
  expect(read).toEqual([]);
  await act(async () => release?.());
  expect(read).toEqual([90]);
  expect(shown()).toContain("Late");
});

test("a quark agent's box shows its context and its plan's limits, as Matter's own agent's does", async () => {
  matter((request) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: {
            seq: 0,
            state: {
              ...ready,
              usage: { used: 50_000, size: 200_000 },
              quota: {
                state: "ok",
                extraUsage: false,
                windows: [
                  { id: "five_hour", label: "5-hour", short: "5h", scope: "plan", usedPercent: 40 },
                ],
              },
            },
            entries: [],
          },
        }
      : { ok: true },
  );
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-u" }}>
        <AgentConversation agent={{ key: "meter", name: "Meter" }} onOpenLink={() => {}} />
      </QuarkScopeContext.Provider>,
    ),
  );
  await press("Usage");
  const usage = container.querySelector('[role="dialog"][aria-label="Usage"]')?.textContent ?? "";
  expect(usage).toContain("Context");
  expect(usage).toContain("5-hour");
});

test("the person moves a quark's agent to another engine from its picker, and a move that failed says so under the box", async () => {
  const failed: AgentState = {
    ...ready,
    engineChoice: {
      state: "failed",
      value: "codex",
      problem: { code: "AGENT_ENGINE_REFUSED", message: "The disk is full." },
    },
  };
  const { asked } = matter((request, owner) =>
    request.op === "snapshot"
      ? {
          ok: true,
          snapshot: { seq: 0, state: owner.key === "guide" ? ready : failed, entries: [] },
        }
      : { ok: true },
  );
  await draw("guide");
  await press("Agent and model");
  // The rail only shows Codex; its row moves the agent there.
  await press("Codex");
  await press("Use Codex");
  expect(asked.at(-1)).toEqual({
    owner: { kind: "quark", installation: "inst-t", key: "guide", record: lifeOf("guide") },
    request: { op: "switch-engine", engine: "codex" },
  });
  await draw("stuck");
  const alert = container.querySelector('[role="alert"][aria-label="Agent choice"]');
  expect(alert).not.toBeNull();
  expect(alert?.closest("[hidden]")).toBeNull();
});

test("in a conversation with one agent, a message to it names no receiver", async () => {
  // As Matter's journal names the agent each went to: by its engine.
  const claude = { id: "claude", name: "Claude" };
  matter(
    journals({
      main: {
        entries: [
          {
            kind: "message",
            id: "m1",
            at: 1,
            from: { kind: "agent", name: "Ada" },
            to: claude,
            text: "The draft is ready.",
            delivery: { state: "accepted", turn: "t1" },
          },
          {
            kind: "message",
            id: "m2",
            at: 2,
            from: { kind: "quark" },
            quark: { id: "notes", title: "Notes" },
            to: claude,
            text: "Field Notes was handed to you.",
            delivery: { state: "accepted", turn: "t2" },
          },
        ],
      },
    }),
  );
  await draw("main");
  const fromAda = container.querySelector('[aria-label="Ada"]')?.textContent;
  expect(fromAda).toContain("The draft is ready.");
  const fromNotes = container.querySelector('[aria-label="From Notes"]')?.textContent;
  expect(fromNotes).toContain("Field Notes was handed to you.");
  for (const text of [fromAda, fromNotes]) expect(text).not.toMatch(/Guide|Claude/);
});

test("a quark's conversation at rest shows its engine's setup line as soon as the engine needs it", async () => {
  matter(journals({ resting: { state: ready } }));
  let needs = false;
  const listeners = new Set<() => void>();
  await drawInMatter(
    "resting",
    conversationHost({
      engineSetup: () => (needs ? <p>Sign in to Claude here</p> : null),
      setupChanges: {
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        get: () => needs,
      },
    }),
  );
  expect(shown()).not.toContain("Sign in to Claude here");
  needs = true;
  await act(async () => {
    for (const listener of listeners) listener();
  });
  expect(shown()).toContain("Sign in to Claude here");
});

test("while its runtime says Stop is under way, the conversation's Stop reads Stopping and takes no second press", async () => {
  const stopping: AgentState = {
    ...ready,
    running: true,
    settled: false,
    stopping: true,
  };
  matter((request) =>
    request.op === "snapshot"
      ? { ok: true, snapshot: { seq: 0, state: stopping, entries: [said("r1", "Working")] } }
      : { ok: true },
  );
  await draw("guide");
  const stop = buttonNamed("Stopping");
  expect(stop?.disabled).toBe(true);
  // It waits by itself: an engine that doesn't stop is started again, with nothing to press.
  expect(shown()).toContain("Stopping…");
  expect(buttonNamed("Force stop")).toBeNull();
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

test("a waiting message as long as the box takes is kept; one the device can't keep says so, and what was kept stays", async () => {
  matter(oneLife([said("r1", "Done")]));
  await awayOrNot("long", false);
  await awayOrNot("long", true);
  const long = "x".repeat(150_000);
  const box = await typeInto("Message Ada", long);
  await act(async () => box.form?.requestSubmit());
  const outbox = () =>
    Array.from({ length: localStorage.length }, (_, at) => localStorage.key(at) ?? "")
      .filter((key) => key.startsWith("matter:ui:outbox:v1:"))
      .map((key) => localStorage.getItem(key) ?? "");
  expect(outbox()).toHaveLength(1);
  expect(outbox()[0]).toContain(long);
  // The device's storage full: the next one isn't kept, and says so; the first stays kept.
  const setItem = Storage.prototype.setItem;
  const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key.startsWith("matter:ui:outbox:v1:"))
      throw new DOMException("Full", "QuotaExceededError");
    setItem.call(this, key, value);
  });
  await writeIn(box, "And this");
  await act(async () => box.form?.requestSubmit());
  full.mockRestore();
  expect(outbox()[0]).toContain(long);
  expect(outbox()[0]).not.toContain("And this");
  expect(waitingLines().at(-1)).toContain("It isn't kept: it waits only while Matter stays open.");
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

/** Ada's conversation in a phone's hand, under a finger: what it touched. */
async function inAPhonesHand(key: string) {
  const phone = scriptedPhone();
  let at = 0;
  const hand = handOf(phoneDevice(phone.bridge, pageStorage()), true, () => (at += 1_000));
  await act(async () =>
    root.render(
      <HandContext value={hand}>
        <ConversationHostContext.Provider value={conversationHost()}>
          <QuarkScopeContext.Provider value={{ id: "team", installation: "inst-k" }}>
            <AgentConversation agent={{ key, name: "Ada" }} onOpenLink={() => {}} />
          </QuarkScopeContext.Provider>
        </ConversationHostContext.Provider>
      </HandContext>,
    ),
  );
  return phone.asked.touches;
}
/** A finger's press on a touch screen, as a phone's web view gives it. */
const tap = async (name: string) => {
  const button = buttonNamed(name);
  if (!button) throw new Error(`No ${name} button`);
  await act(async () => {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(click, "pointerType", { value: "touch" });
    button.dispatchEvent(click);
  });
};

test("a finger's Send touches done once its message is taken; one refused, or a mouse's, touches nothing", async () => {
  let refuse = false;
  matter((request, owner) => {
    if (request.op !== "send") return journals({ writer: {} })(request, owner);
    return refuse
      ? { ok: false, problem: { code: "QUARK_STOPPING", message: "The quark is stopping." } }
      : { ok: true };
  });
  const touches = await inAPhonesHand("writer");
  await typeInto("Message Ada", "By mouse");
  await press("Send");
  expect(touches).toEqual([]);
  await typeInto("Message Ada", "Hello team");
  await tap("Send");
  expect(touches).toEqual(["done"]);
  refuse = true;
  await typeInto("Message Ada", "Once more");
  await tap("Send");
  expect(touches).toEqual(["done"]);
});

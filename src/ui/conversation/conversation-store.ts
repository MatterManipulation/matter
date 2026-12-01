import { useCallback, useContext, useSyncExternalStore } from "react";
import type {
  AgentControlResult,
  AgentControlsBridge,
  AgentWindowRequest,
  ConversationAsks,
  ConversationNews,
  ConversationRead,
} from "../../sdk/agent-controls.ts";
import type { AgentJournal } from "../../sdk/agent-entries.ts";
import { AgentJournalKeeper, keptWhereEqual, stateAfter } from "../../sdk/agent-journal.ts";
import {
  type ConversationAddress,
  type ConversationTarget,
  sameConversation,
  targetKey,
} from "../../sdk/conversations.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { useComputerAway } from "./away.ts";
import {
  ConversationHostContext,
  type KeptConversations,
  type KeptJournal,
  useConversationComputer,
} from "./host.ts";
import { perConversation } from "./per-conversation.ts";
import { conversationPlace } from "./place.ts";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";

/** A conversation as its window shows it: its journal once read, with what its
 * agent asks and the address of the life it is of, which what the person does
 * to it names, or why it couldn't be read, such as its quark not having opened
 * its agent. While it is read, what the device kept of it (`kept`), which
 * nothing acts on: a phone's app shows it until the read answers. */
export type ConversationView =
  | { status: "loading"; kept?: KeptJournal }
  | { status: "failed"; problem: Problem }
  | {
      status: "ready";
      journal: AgentJournal;
      owner: ConversationAddress;
      asks: ConversationAsks;
      earlier?: EarlierPart;
    };

/** What of a conversation's journal isn't held, before what is: its entries
 * kept from there (`older`), which lists and the turn read and the transcript
 * draws with their part; and the part on its way, or why it didn't come. */
export interface EarlierPart {
  older: ReadonlySet<string>;
  /** What isn't held has a subagent, which the Subagents list offers to read. */
  subagents: boolean;
  loading: boolean;
  problem?: Problem;
}

interface Shown {
  view: ConversationView;
  /** The connection its journal was read over, whole: a newer one (its
   * computer back after it was away) has it read again, the view before
   * shown meanwhile. */
  over?: AgentControlsBridge;
}

const LOADING: ConversationView = { status: "loading" };

/** What a read refused as its connection went says (`notSent`, `didntAnswer`). */
const CONNECTION_GONE = new Set([COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER]);

/** Asked before the window read the conversation: it names no life to take it yet. */
const notRead: Problem = {
  code: "AGENT_NOT_OPEN",
  message: "This agent isn't read yet.",
  guidance: "Try again once its conversation shows.",
};
const unavailable: Problem = {
  code: "AGENT_BRIDGE_UNAVAILABLE",
  message: "Matter's agent controls are unavailable.",
  guidance: "Open this window in Matter.",
};

const nothingHeld = (): {
  readonly keeper: AgentJournalKeeper;
  owner?: ConversationAddress;
  asks: ConversationAsks;
} => ({ keeper: new AgentJournalKeeper(), asks: { approvals: [], questions: [] } });

/**
 * One conversation, read from Matter while anything shows it, Matter's agent's
 * and a quark agent's alike: its journal from a snapshot and the news numbered
 * after it, news heard while the snapshot was on its way included. An agent its
 * quark hasn't opened yet is read again once news of it comes.
 */
class ConversationStore {
  private shown: Shown = { view: LOADING };
  /** The journal as it heard it, over whichever connections, with the life it
   * is of and what its agent asks: a newer connection, or being shown again,
   * asks only for what it missed, and the earlier parts read stay. */
  private held = nothingHeld();
  private listeners = new Set<() => void>();
  private disconnect: (() => void) | undefined;
  private name: string;
  /** Its computer's agents, through the connection it was last shown over. */
  private bridge: AgentControlsBridge | undefined;
  /** Reads the part before what is held, over it: whether one came. */
  private readEarlier: (() => Promise<boolean>) | undefined;
  /** That connection is gone, its bridge retired: nothing is read over it,
   * and what was shown stays until a newer one reads it again. */
  private away = false;
  /** What the device keeps of its computer's conversations, where it keeps any. */
  private kept: KeptConversations | undefined;

  constructor(
    private conversation: ConversationTarget,
    readonly computer: string,
  ) {
    this.name = targetKey(conversation);
    stores.add(this);
  }

  get = () => this.shown;
  /** Shows it over `bridge`, its computer's agents as its window reaches
   * them now: a newer connection to that computer reads it again over it. */
  subscribe = (
    bridge: AgentControlsBridge | undefined,
    away: boolean,
    kept: KeptConversations | undefined,
    listener: () => void,
  ) => {
    if (bridge !== this.bridge || away !== this.away || kept !== this.kept) {
      this.disconnect?.();
      // Gone away, what it shows was read over a connection it no longer has.
      if (away && !this.away) this.shown = { view: this.shown.view };
      this.bridge = bridge;
      this.away = away;
      this.kept = kept;
      this.disconnect = this.listeners.size > 0 ? this.connected() : undefined;
    }
    this.listeners.add(listener);
    unshown.delete(this);
    if (this.listeners.size === 1) this.disconnect = this.connected();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.disconnect?.();
      this.disconnect = undefined;
      letGo(this);
    };
  };
  /** Read again from nothing while something shows it: the life it showed
   * ended there and another began, its journal numbered afresh, which news
   * after the one held would never reach. What it shows stays until the read
   * answers. */
  afresh = () => {
    if (!this.disconnect) return;
    this.disconnect();
    this.disconnect = this.connected();
  };
  /** Nothing shows it now: its journal goes, and is read again if something does. */
  forget() {
    if (this.listeners.size > 0) return;
    this.shown = { view: LOADING };
    this.held = nothingHeld();
  }
  /** Its journal goes whether or not something shows it: its computer isn't
   * connected and the person cleared what the device holds of it. What
   * shows it waits for a read; its computer back, it is read again. */
  letGoWhole() {
    unshown.delete(this);
    this.held = nothingHeld();
    this.publish({ view: LOADING });
  }
  /** The person's request, to the life of the conversation the window shows:
   * one its quark made again under the key since never takes it. */
  request = async (request: AgentWindowRequest): Promise<AgentControlResult> => {
    const { bridge } = this;
    if (!bridge) return { ok: false, problem: unavailable };
    const { view } = this.shown;
    if (view.status !== "ready") return { ok: false, problem: notRead };
    return bridge.conversation.request(view.owner, request);
  };

  /** The person's request to one life of the conversation, as named: none
   * other ever takes it, whichever the window reads now. */
  requestAt = async (
    owner: ConversationAddress,
    request: AgentWindowRequest,
  ): Promise<AgentControlResult> => {
    const { bridge } = this;
    if (!bridge) return { ok: false, problem: unavailable };
    return bridge.conversation.request(owner, request);
  };

  /** Reads the part of the journal before what is held, or parts until one
   * holds the entry `through`: whether it did. */
  loadEarlier = async (through?: string): Promise<boolean> => {
    const read = this.readEarlier;
    const holds = () => {
      const { view } = this.shown;
      return (
        view.status === "ready" &&
        view.journal.entries.some(({ id }) => id === through) &&
        !view.earlier?.older.has(through ?? "")
      );
    };
    while (read && read === this.readEarlier && (await read()))
      if (through === undefined || holds()) return true;
    return false;
  };

  /** Loading, with what the device kept of it while it has nothing newer. */
  private waiting(): ConversationView {
    const kept = this.kept?.read(this.conversation);
    return kept ? { status: "loading", kept } : LOADING;
  }

  /** Read and heard over its bridge, unless that connection is away; while
   * nothing is read, what the device kept of it shows, as soon as the device
   * has read it, and goes as the device drops it. */
  private connected() {
    const showKept = () => {
      if (this.shown.view.status === "loading") this.publish({ view: this.waiting() });
    };
    showKept();
    const unkept = this.kept?.subscribe(showKept);
    const read = this.away ? undefined : this.connect();
    return () => {
      read?.();
      unkept?.();
    };
  }

  private connect() {
    const { bridge } = this;
    if (!bridge) {
      this.publish({ view: { status: "failed", problem: unavailable } });
      return undefined;
    }
    let live = true;
    const { held } = this;
    const { keeper } = held;
    /** Whether the journal holds all that was told over this connection:
     * until it is read over it, news would hide what was missed. */
    let current = false;
    /** Changes heard while a snapshot is on its way, applied after it when of the life it read. */
    let reading: Extract<ConversationNews, { type: "change" }>[] | undefined;
    let asking: Promise<boolean> | undefined;
    let problem: Problem | undefined;
    const show = () => {
      const journal = keeper.value;
      const { owner, asks } = held;
      if (!journal || !owner) return;
      const earlier: EarlierPart | undefined =
        keeper.start === undefined
          ? undefined
          : {
              older: keeper.older,
              subagents: keeper.subagents,
              loading: asking !== undefined,
              ...(problem ? { problem } : {}),
            };
      this.publish({
        view: { status: "ready", journal, owner, asks, ...(earlier ? { earlier } : {}) },
        ...(current ? { over: bridge } : this.shown.over ? { over: this.shown.over } : {}),
      });
    };
    /** The part before what the keeper holds: one at a time, whoever asks. */
    const earlier = async () => {
      const { start } = keeper;
      const of = held.owner;
      if (start === undefined || !of) return false;
      try {
        const answer = await bridge.conversation.earlier(of, start);
        if (!answer.ok) problem = answer.problem;
        else if (live && answer.page.feed !== keeper.since?.feed && !reading) read();
        // Another life read since has none of it.
        return (
          answer.ok &&
          held.owner !== undefined &&
          sameConversation(held.owner, of) &&
          keeper.earlier(start, answer.page)
        );
      } catch (cause) {
        problem = problemOf(cause);
        return false;
      }
    };
    const readEarlier = () => {
      if (asking) return asking;
      problem = undefined;
      asking = earlier().finally(() => {
        asking = undefined;
        if (live) show();
      });
      show();
      return asking;
    };
    this.readEarlier = readEarlier;
    /** Whether a change is of the life held, numbered by the feed that numbers it. */
    const ofHeld = (news: Extract<ConversationNews, { type: "change" }>) =>
      held.owner !== undefined &&
      sameConversation(news.address, held.owner) &&
      news.change.feed === keeper.since?.feed;
    /** A change of the life kept: what its agent asks goes with its state. */
    const heard = (news: Extract<ConversationNews, { type: "change" }>) => {
      const { state, ...change } = news.change;
      const kept = keeper.value?.state;
      if (
        !keeper.changed({ ...change, ...(state && kept ? { state: stateAfter(kept, state) } : {}) })
      )
        return false;
      if (news.asks) held.asks = keptWhereEqual(held.asks, news.asks);
      return true;
    };
    const read = () => {
      const meanwhile: Extract<ConversationNews, { type: "change" }>[] = [];
      reading = meanwhile;
      current = false;
      // What it held shows until this read answers, so going back to it draws
      // at once; before any read, what the device kept of it.
      if (this.shown.view.status !== "ready") this.publish({ view: this.waiting() });
      const answered = async (result: ConversationRead) => {
        if (!live || reading !== meanwhile) return;
        if (!result.ok) {
          reading = undefined;
          // News of it came meanwhile: its quark opened it, so read it again.
          if (meanwhile.length > 0) return read();
          return this.publish({ view: { status: "failed", problem: result.problem } });
        }
        const { address } = result;
        // All it missed, or the journal in place of the one before, of another
        // life its quark made under the key, or numbered afresh.
        if (result.change) keeper.changed(result.change);
        else keeper.read(result.snapshot);
        held.owner = address;
        held.asks = result.asks;
        // Opened where the person left it, before what it holds: the part
        // before comes first, and what shows stays until then.
        const left = conversationPlace(this.computer, address).scroll?.row;
        const holds = keeper.value?.entries.some(({ id }) => id === left);
        if (left && this.shown.view.status !== "ready" && (!holds || keeper.older.has(left)))
          await earlier();
        if (!live || reading !== meanwhile) return;
        reading = undefined;
        current = true;
        for (const each of meanwhile)
          if (ofHeld(each)) {
            heard(each);
            // Newer than what it read, even when the journal already had it.
            if (each.asks) held.asks = each.asks;
          }
        show();
        // A life made after the one it read, or an agent process started since,
        // was heard of meanwhile: read that one.
        if (meanwhile.some((each) => !ofHeld(each))) read();
      };
      const failed = (cause: unknown) => {
        if (!live || reading !== meanwhile) return;
        reading = undefined;
        const problem = problemOf(cause);
        // Its connection went as it read: what was shown stays, and the
        // connection that comes back reads it again.
        if (problem.code !== undefined && CONNECTION_GONE.has(problem.code)) return;
        this.publish({ view: { status: "failed", problem } });
      };
      void bridge.conversation.snapshot(this.conversation, keeper.since).then(answered, failed);
    };
    const receive = (news: ConversationNews) => {
      if (news.type === "change") {
        reading?.push(news);
        if (current && ofHeld(news)) {
          if (heard(news)) show();
        }
        // Another life under its key, one its quark opens after the window
        // asked, or another agent process, comes in with its first news.
        else if (!reading) read();
      } else if (news.type === "reopened") {
        // Newer than any read on its way, whose answer is let go.
        reading = undefined;
        keeper.read(news.snapshot);
        held.owner = news.address;
        held.asks = news.asks;
        current = true;
        show();
      } else if (keeper.failed(news.problem)) show();
    };
    const stop = bridge.conversation.news((news) => {
      if (
        live &&
        targetKey(news.type === "reopen-failed" ? news.conversation : news.address) === this.name
      )
        receive(news);
    });
    read();
    return () => {
      live = false;
      if (this.readEarlier === readEarlier) this.readEarlier = undefined;
      stop();
      // A part on its way over it never comes.
      const { view } = this.shown;
      if (view.status === "ready" && view.earlier?.loading)
        this.publish({
          ...this.shown,
          view: { ...view, earlier: { ...view.earlier, loading: false } },
        });
    };
  }

  private publish(next: Shown) {
    this.shown = next;
    for (const listener of [...this.listeners]) listener();
  }
}

/** The conversations shown last that nothing shows now, whose journals stay held:
 * going back to one draws at once, and a long day of threads doesn't fill the page. */
const HELD_UNSHOWN = 8;
const unshown = new Set<ConversationStore>();
function letGo(store: ConversationStore) {
  unshown.delete(store);
  unshown.add(store);
  for (const oldest of unshown) {
    if (unshown.size <= HELD_UNSHOWN) break;
    unshown.delete(oldest);
    oldest.forget();
  }
}

/** Every conversation's store, for letting go of a computer's. */
const stores = new Set<ConversationStore>();
const storeOf = perConversation(
  (conversation, computer) => new ConversationStore(conversation, computer),
);

/** Lets go of every conversation the page holds of `computer`, which isn't
 * connected: the person cleared what the device holds of it. Each is read
 * again once something shows it over that computer's next connection. */
export function forgetConversationsOf(computer: string): void {
  for (const store of stores) if (store.computer === computer) store.letGoWhole();
}

/** One conversation, read from Matter, and a way to ask Matter of it. */
export function useConversation(conversation: ConversationTarget) {
  const store = storeOf(useConversationComputer(), conversation);
  // Its computer's agents, as the host it is drawn under reaches them: away,
  // over a connection gone, whose bridge refuses everything; and what the
  // device keeps of that computer's conversations.
  const host = useContext(ConversationHostContext);
  const bridge = host?.connection.agent;
  const kept = host?.kept;
  const away = useComputerAway();
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(bridge, away, kept, listener),
    [store, bridge, away, kept],
  );
  const { view, over } = useSyncExternalStore(subscribe, store.get);
  /** Whether what it shows was read over the connection its window has now:
   * after its computer was away, once it is read again. */
  const read = over !== undefined && over === bridge;
  const { request, requestAt, afresh, loadEarlier } = store;
  return { view, request, requestAt, read, afresh, loadEarlier };
}

import { useCallback, useContext, useSyncExternalStore } from "react";
import type {
  AgentControlResult,
  AgentControlsBridge,
  TakeBackResult,
  TakenBack,
} from "../../sdk/agent-controls.ts";
import type { AgentAuthor, AgentEntry, AgentJournal } from "../../sdk/agent-entries.ts";
import { type AgentMessage, agentEngineName } from "../../sdk/agents.ts";
import { publicAttachment } from "../../sdk/attachments.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import {
  type ConversationAddress,
  type ConversationTarget,
  sameConversation,
} from "../../sdk/conversations.ts";
import { failureError, type Problem, problemOf } from "../../sdk/errors.ts";
import type { GluonRef } from "../../sdk/gluons.ts";
import type { ConversationView } from "./conversation-store.ts";
import type { DraftPlace } from "./draft-place.ts";
import { turnOf } from "./entry-facts.ts";
import { ConversationHostContext, useConversationComputer } from "./host.ts";
import { keepDraft, keepDraftsWhileShown, keptDraft } from "./kept-drafts.ts";
import { keepOutgoing, keptOutgoing, placesOutgoingOn, placesWaitingOn } from "./kept-outbox.ts";
import {
  type Chip,
  chipsOf,
  EMPTY_DRAFT,
  followedBy,
  type MessageDraft,
  type TakenAt,
  takenBack,
  unquoted,
} from "./message-draft.ts";
import { perConversation } from "./per-conversation.ts";
import {
  clearStagedForComputer,
  type StagedAttachmentRef,
  stagedAttachmentStore,
} from "./staged-attachments.ts";
import type { ConversationActivity } from "./Transcript.tsx";
import type { JournalMessage } from "./types.ts";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";

/** The person's message, as Matter sends it to the agent. */
type PersonMessage = Omit<AgentMessage, "from">;

/** Sent, its outcome unknown: it may be in the journal, so only the same ID
 * may go again (Send again, while `again` is true): one that went as its
 * computer stopped answering waits as `Resending` first, then lands here
 * with `again` true once its automatic tries run out or a try answers with
 * a failure. */
type Unknown = { readonly state: "unknown"; readonly problem: Problem; readonly again: boolean };

/** How many times a message its computer didn't answer goes again by itself. */
const RESENDS = 2;
/** Sent as its computer stopped answering (`COMPUTER_DIDNT_ANSWER`): it may
 * be there. Once that computer is back and the conversation read again, one
 * the journal holds leaves the outbox (`kept`), and one it doesn't goes again
 * by itself under its ID, which the conversation never takes twice
 * (`goesByItself`). `tries`: how many times it went again so far, fewer than
 * `RESENDS`. */
type Resending = { readonly state: "resending"; readonly tries: number };

/** Where one of the person's messages stands until its conversation's
 * journal holds it, each state with what it shows. One Matter surely refused
 * isn't here: it went back into the box (`refuse`). */
export type Standing =
  /** Never sent: its computer was away as the person pressed Send. It goes
   * under its ID once that computer is back, the conversation read again,
   * the page in front, and nothing came after it (`goesByItself`); else at
   * the person's own Send. `after`: the journal's last entry as it was typed,
   * what "after it" is measured from, on its computer's own order. */
  | { readonly state: "waiting"; readonly after?: string }
  /** On its way. A try again of one whose outcome was unknown carries that
   * (`was`), which it stays at whatever this try says (`afterFailure`): it
   * never goes back into the box to go twice. */
  | { readonly state: "sending"; readonly was?: Unknown | Resending }
  | Unknown
  | Resending;

/** The person's message until the journal holds it: what it is, when it was
 * typed, where it stands, and the life of the conversation it was written
 * in (`owner`, as its window read it then), the only one it ever goes to:
 * one its quark made again under the key, or a new conversation started
 * meanwhile, is another. None where the window hadn't read it yet. */
export type Outgoing = {
  message: PersonMessage;
  /** Files kept in this device's storage while the computer was away, uploaded
   * via the attach route before sending once the computer is back. */
  stagedAttachments?: readonly StagedAttachmentRef[];
  at: number;
  standing: Standing;
  owner?: ConversationAddress;
};

/** Whether the life a message was written in is no longer the one its
 * window reads: it goes to no other. */
export const lifeGone = (going: Outgoing, now: ConversationAddress | undefined): boolean =>
  going.owner !== undefined && now !== undefined && !sameConversation(going.owner, now);

/** A failure on the way to the agent, or as it went: the message may be there. */
const OUTCOME_UNKNOWN = new Set([
  "ABORTED",
  "AGENT_ENDED",
  "AGENT_CLOSED",
  "AGENT_REQUEST_FAILED",
  COMPUTER_DIDNT_ANSWER,
]);
/** Whether a failed send was refused for sure, as a coded refusal is, or one
 * its computer was known away for, which never left the page (`COMPUTER_AWAY`):
 * one that may have got there may be in the journal, so only the same ID may
 * go again. */
function surelyRefused(error: unknown): boolean {
  if (problemOf(error).code === COMPUTER_AWAY) return true;
  return isCodedFailure(error) && !OUTCOME_UNKNOWN.has(error.code);
}

/** Where a message stands after a try of it failed with `error`: back into
 * the box ("back") only when surely refused and never sent before; one that
 * may already be there stays as it was; one its computer didn't answer goes
 * again by itself, and one going again counts each try, whatever its end:
 * another without an answer goes again while it has tries left
 * (`RESENDS`), and an answer that is a failure, or its last try, ends that
 * with why, offered again at a press; one whose outcome this try doesn't
 * know is unknown, offered again at a press. */
export function afterFailure(going: Outgoing, error: unknown): Standing | "back" {
  const was = going.standing.state === "sending" ? going.standing.was : undefined;
  const problem = problemOf(error);
  if (was?.state === "resending") {
    const tries = was.tries + 1;
    const unanswered = problem.code === COMPUTER_DIDNT_ANSWER || problem.code === COMPUTER_AWAY;
    return unanswered && tries < RESENDS
      ? { state: "resending", tries }
      : { state: "unknown", problem, again: true };
  }
  if (surelyRefused(error)) return was ?? "back";
  if (problem.code === COMPUTER_DIDNT_ANSWER) return { state: "resending", tries: 0 };
  return { state: "unknown", problem, again: true };
}

/** Whether the conversation went on after a waiting message was typed: a
 * message of the person's, or a turn's end, after `after` in the journal as
 * it reads now. A mark the journal no longer holds means it went on, an
 * empty journal included (the conversation was replaced); only a message
 * typed into an empty conversation, with no mark, finds nothing to go on
 * from in an empty one. */
export function wentOn(entries: readonly AgentEntry[], after: string | undefined): boolean {
  if (after === undefined) return entries.length > 0;
  const from = entries.findIndex((entry) => entry.id === after);
  if (from < 0) return true;
  return entries
    .slice(from + 1)
    .some(
      (entry) =>
        entry.kind === "turn" || (entry.kind === "message" && entry.from.kind === "person"),
    );
}

/** Whether a message goes now, by itself, once: its computer is back
 * (`live`) and its conversation read again over that connection (`read`),
 * which doesn't hold it. One waiting, never sent, goes only with the page in
 * front and nothing after it in the journal as read; one going again was
 * sent as the person pressed Send, and goes whatever came meanwhile. */
export const goesByItself = (
  going: Outgoing,
  now: {
    live: boolean;
    read: boolean;
    front: boolean;
    entries: readonly AgentEntry[];
    owner: ConversationAddress | undefined;
  },
): boolean => {
  const { standing } = going;
  if (!now.live || !now.read || lifeGone(going, now.owner)) return false;
  if (now.entries.some((entry) => entry.id === going.message.id)) return false;
  if (standing.state === "resending") return true;
  return standing.state === "waiting" && now.front && !wentOn(now.entries, standing.after);
};

/**
 * A conversation as it reads: its one agent's journal, and the person's
 * messages still on their way until it holds them, which `kept` names. With an
 * `author`, every answer reads under that name, whatever engine gave it, and
 * no message names who it goes to; without one, as in Matter's agent's, each
 * reads under the engine that gave it, and what still waits goes to the engine
 * it runs on now.
 */
const authored = new WeakMap<AgentEntry, { author: AgentAuthor | undefined; entry: AgentEntry }>();

export function conversationTranscript(
  author: AgentAuthor | undefined,
  view: ConversationView,
  outgoing: readonly Outgoing[],
): {
  entries: AgentEntry[];
  active: ConversationActivity | undefined;
  kept: ReadonlySet<string>;
  /** When the latest entry the journal holds came: none on its way counts. */
  latest: number;
} {
  const journal = view.status === "ready" ? view.journal : undefined;
  const engine = journal && {
    id: journal.state.engine,
    name: agentEngineName(journal.state.engine),
  };
  // Before it is read, what the device kept of it, drawn as it was.
  const read = journal?.entries ?? (view.status === "loading" ? view.kept?.entries : undefined);
  const shown = (read ?? []).map((entry) => {
    const known = authored.get(entry);
    if (known && known.author === author) return known.entry;
    let next = entry;
    if (entry.kind !== "message")
      next = author ? Object.assign({}, entry, { agent: author }) : entry;
    else if (author) {
      const { to: _to, ...unnamed } = entry;
      next = unnamed;
    } else if (entry.from.kind !== "person" && entry.delivery.state === "queued" && engine)
      next = { ...entry, to: engine };
    // An unnamed queued message can change its addressee with the engine.
    if (author || entry.kind !== "message" || entry.delivery.state !== "queued")
      authored.set(entry, { author, entry: next });
    return next;
  });
  const kept = new Set(
    (journal?.entries ?? []).flatMap((entry) => (entry.kind === "message" ? [entry.id] : [])),
  );
  // A waiting message isn't in the conversation yet: its window draws it after.
  const onItsWay = outgoing.flatMap((going): JournalMessage[] => {
    const { message, stagedAttachments, at, standing } = going;
    // One waiting or going again is drawn with those that wait (`WaitingMessages`).
    if (kept.has(message.id) || standing.state === "waiting" || standing.state === "resending") {
      return [];
    }
    const attachments = [
      ...(message.attachments ? message.attachments.map((each) => publicAttachment(each)) : []),
      ...(stagedAttachments ? stagedAttachments.map(({ id, name }) => ({ id, name })) : []),
    ];
    return [
      {
        kind: "message",
        id: message.id,
        at,
        from: { kind: "person" },
        text: message.text,
        ...(attachments.length ? { attachments } : {}),
        ...(message.context ? { context: message.context } : {}),
        ...(message.gluons ? { gluons: message.gluons } : {}),
        delivery: { state: standing.state === "sending" ? "sending" : "unknown" },
      },
    ];
  });
  const latest = shown.reduce((at, entry) => Math.max(at, entry.at), 0);
  // The journal's order, in which a message that waited reads where it went;
  // each one on its way before what came after it.
  const entries: AgentEntry[] = [...shown];
  for (const message of onItsWay) {
    const after = entries.findIndex((entry) => entry.at > message.at);
    entries.splice(after < 0 ? entries.length : after, 0, message);
  }
  const answering = author ?? engine;
  const active =
    journal && answering ? turnActivity(entries, kept, journal.state, answering) : undefined;
  return { entries, active, kept, latest };
}

/**
 * The turn at work, as the transcript draws its live row, from what the
 * journal holds as a Send goes (seen in `turn-starting-join.test.ts`): the
 * message on its way, then kept `queued`, then written `sending` with its
 * turn's ID while the journal already says a turn runs, then that turn's
 * `start`, written as the engine begins it. So: `sending` until the journal
 * holds the message; `starting` while it is queued as the next to go, or its
 * turn has no `start` yet, and only while nothing but its engine coming up
 * holds the queue: none while the conversation shows what holds it instead
 * (its engine to sign in to, set up or choose for, a start that failed, a
 * journal that can't be written, a switch that failed), so the row never says
 * Starting beside that or for ever; then the turn itself, the latest named while it
 * hasn't ended, never an ended turn brought back with its old clock. A
 * message that waits for an away computer isn't on its way
 * (`conversationTranscript`), and one sent while a turn runs goes into it or
 * waits behind it: neither starts a row of its own.
 */
export function turnActivity(
  entries: readonly AgentEntry[],
  kept: ReadonlySet<string>,
  state: Pick<
    AgentJournal["state"],
    "running" | "waiting" | "retrying" | "connection" | "journalProblem" | "engineChoice"
  >,
  agent: AgentAuthor,
): ConversationActivity | undefined {
  const at = (turn: string | null, starting?: "sending" | "starting"): ConversationActivity => ({
    agent,
    turn,
    waiting: state.waiting.length > 0,
    ...(state.retrying ? { retrying: state.retrying } : {}),
    ...(starting ? { starting } : {}),
  });
  const named = entries.findLast(
    (entry) =>
      turnOf(entry) &&
      !(entry.kind === "message" && "steered" in entry.delivery && entry.delivery.steered),
  );
  const turn = named && turnOf(named);
  const ended = entries.some((entry) => entry.kind === "turn" && entry.id === turn);
  const begun = entries.some((entry) => entry.kind === "start" && entry.turn === turn);
  // The person's message that starts the next turn: the last entry, waiting to go.
  const last = entries.at(-1);
  const next =
    last?.kind === "message" &&
    last.from.kind === "person" &&
    (last.delivery.state === "queued" ||
      (last.delivery.state === "sending" && last.delivery.turn === undefined))
      ? last
      : undefined;
  if (state.running) {
    if (turn && !ended) return begun ? at(turn) : at(turn, "starting");
    return next ? at(null, "starting") : at(null);
  }
  if (!next) return undefined;
  if (!kept.has(next.id)) return at(null, "sending");
  const held =
    (state.connection !== "stopped" &&
      state.connection !== "connecting" &&
      state.connection !== "ready") ||
    state.journalProblem !== undefined ||
    state.engineChoice?.state === "failed";
  return held ? undefined : at(null, "starting");
}

interface Held {
  draft: MessageDraft;
  outgoing: readonly Outgoing[];
  /** The messages this device couldn't keep as they last changed (its
   * storage full or blocked): they wait only while Matter stays open, which
   * their rows say. None once a later write keeps them. */
  unkept?: ReadonlySet<string>;
  /** What of a message Stop gave back couldn't come back with it, and why:
   * one line, until the next message goes. */
  notBack?: string;
  /** Why the message Matter last refused for sure is back in the box: said
   * over it, until the next message goes. */
  refused?: Problem;
  /** First sends still on their way that the box holds no outgoing for: a
   * new conversation's, which waits on its quark (`starting`). */
  starting?: number;
}
/** What a message Stop gave back carried, put back where the draft keeps
 * attachments and gluons (`useAttachments`'s `giveBack`), and what couldn't
 * come back, said. */
export type Carry = (
  message: TakenBack,
  staged?: readonly StagedAttachmentRef[],
) => {
  /** The keys its attachments came back under. */
  files: readonly string[];
  /** Its gluons the draft didn't hold yet, held now. */
  gluons: readonly GluonRef[];
  missing: readonly string[];
};

/** How long a box leaves words Stop gave back that weren't typed into it
 * for the box they were typed into: long enough for another computer's
 * window to hear of them and ask. */
export const OTHER_BOX_WAIT_MS = 5_000;

/** One conversation's draft and the person's messages on their way, for
 * as long as Matter's window runs: they stay while the window closes, and
 * the draft's words, quotes and paths are kept for when it starts again. */
class Outbox {
  held: Held;
  constructor(
    private conversation: DraftPlace,
    private computer: string,
  ) {
    this.held = {
      draft: keptDraft(computer, conversation),
      outgoing: keptOutgoing(computer, conversation),
    };
  }
  private listeners = new Set<() => void>();
  get = () => this.held;
  subscribe = (listener: () => void, keep?: AgentControlsBridge["keepDrafts"]) => {
    this.listeners.add(listener);
    const stopKeeping = keepDraftsWhileShown(keep);
    return () => {
      stopKeeping();
      return this.listeners.delete(listener);
    };
  };
  setDraft = (draft: MessageDraft) => this.publish({ ...this.held, draft });
  /** A first send that goes through the quark, not the outbox: on its way
   * until `work` settles, so nothing moves the box's words meanwhile. */
  starting = async <A>(work: () => Promise<A>): Promise<A> => {
    const by = (step: number) =>
      this.publish({ ...this.held, starting: (this.held.starting ?? 0) + step });
    by(1);
    try {
      return await work();
    } finally {
      by(-1);
    }
  };
  /** It shows at once; the draft clears unless the person typed on since. */
  add = (outgoing: Outgoing) => {
    this.typedHere.add(outgoing.message.id);
    this.publish({
      draft: this.held.draft.text === outgoing.message.text ? EMPTY_DRAFT : this.held.draft,
      outgoing: [...this.held.outgoing, outgoing],
    });
  };
  set = (id: string, next: (outgoing: Outgoing) => Outgoing) =>
    this.publish({
      ...this.held,
      outgoing: this.held.outgoing.map((each) => (each.message.id === id ? next(each) : each)),
    });
  /** One Matter surely refused: back into the draft whole, ahead of what was
   * typed since, with what it carried by `carry`, and no longer on its way.
   * The draft is its one home, through a restart too. */
  refuse = (id: string, problem: Problem, carry: Carry) => {
    const going = this.held.outgoing.find((each) => each.message.id === id);
    if (!going) return;
    this.takes = this.takes.then(() => {
      const current = this.held.outgoing.find((each) => each.message.id === id) ?? going;
      this.publish({
        ...this.held,
        outgoing: this.held.outgoing.filter((each) => each.message.id !== id),
        refused: problem,
      });
      this.giveBack([{ message: current.message, staged: current.stagedAttachments }], carry);
    });
  };
  /** The person's messages that went back into the draft, or are being
   * taken: each goes back once. */
  private taken = new Set<string>();
  /** Those the conversation took: its news of each came first. */
  private answered = new Set<string>();
  /** Where the last one given back ends, while the draft is as it left it. */
  private given: { draft: MessageDraft; end: TakenAt } | undefined;
  /** Take-backs in the order heard, so their words keep the order sent. */
  private takes = Promise.resolve();
  /** The person's messages typed into this box while this page runs: what
   * Stop gives back of them comes back here first. */
  private typedHere = new Set<string>();
  /** What Stop gave back of the person's in the journal (`returning`), heard
   * live or as the window opens: each is taken through `take`, which main
   * grants the first box to ask and answers with the message whole, and it
   * goes back once, in the order sent. Every window showing the conversation
   * hears it, the one on the agent's own computer soonest, so a box takes at
   * once only what was typed into it, and the rest after `OTHER_BOX_WAIT_MS`:
   * the words return where the person typed them, or, with that box gone,
   * to one they see. */
  returning = (
    entries: readonly AgentEntry[],
    take: (id: string) => Promise<TakenBack | undefined>,
    carry: Carry,
  ) => {
    const back = entries
      .filter(
        (entry) =>
          entry.kind === "message" &&
          entry.from.kind === "person" &&
          entry.delivery.state === "returning" &&
          !this.taken.has(entry.id),
      )
      .sort((a, b) => a.at - b.at);
    for (const { id } of back) this.taken.add(id);
    const ids = back.map(({ id }) => id);
    const mine = ids.filter((id) => this.typedHere.has(id));
    const others = ids.filter((id) => !this.typedHere.has(id));
    this.takeBack(mine, take, carry);
    if (others.length) setTimeout(() => this.takeBack(others, take, carry), OTHER_BOX_WAIT_MS);
  };
  private takeBack(
    ids: readonly string[],
    take: (id: string) => Promise<TakenBack | undefined>,
    carry: Carry,
  ) {
    if (!ids.length) return;
    this.takes = this.takes.then(async () => {
      const whole: TakenBack[] = [];
      for (const id of ids) {
        const taken = await take(id);
        // Another box has it, or main couldn't be reached: heard again, it goes then.
        if (taken) whole.push(taken);
        else this.taken.delete(id);
      }
      this.giveBack(
        whole.map((message) => ({ message })),
        carry,
      );
    });
  }
  /** One of the person's messages back into the draft whole, as Stop's
   * give-back puts one (Edit): `copy` brings it from main, and the
   * message itself stays as it is. What went wrong, if it couldn't. */
  putBack = (copy: () => Promise<TakeBackResult>, carry: Carry): Promise<Problem | undefined> => {
    const put = this.takes.then(async () => {
      const copied = await copy();
      if (!copied.ok) return copied.problem;
      this.giveBack([{ message: copied.message }], carry);
      return undefined;
    });
    this.takes = put.then(() => {});
    return put;
  };
  /** These messages back into the draft whole, in the order given, ahead of
   * what is typed and after what went back just before while the draft is
   * unchanged: their words and chips here, what they carried by `carry`, in
   * the same moment so each chip finds its item. */
  private giveBack(
    back: readonly { message: TakenBack; staged?: readonly StagedAttachmentRef[] | undefined }[],
    carry: Carry,
  ) {
    let draft = this.held.draft;
    const missing: string[] = [];
    for (const { message, staged } of back) {
      const carried = carry(message, staged);
      missing.push(...carried.missing, ...unquoted(message.context));
      const chips = chipsOf(carried.files, message.context ?? [], carried.gluons);
      const at = this.given?.draft === draft ? this.given.end : undefined;
      this.given = takenBack(draft, { text: message.text, chips }, at);
      draft = this.given.draft;
    }
    if (draft !== this.held.draft || missing.length)
      this.publish({
        ...this.held,
        draft,
        ...(missing.length ? { notBack: missing.join(" ") } : {}),
      });
  }
  /** The ones the journal holds now leave: it shows them. So do those the
   * conversation took, once it is `read` over the connection it has now: one
   * taken long ago may be in an earlier part than the page holds. Answers
   * which left. */
  kept = (ids: ReadonlySet<string>, read: boolean): readonly string[] => {
    const left = this.held.outgoing.flatMap(({ message: { id } }) =>
      ids.has(id) || (read && this.answered.has(id)) ? [id] : [],
    );
    if (left.length)
      this.publish({
        ...this.held,
        outgoing: this.held.outgoing.filter((each) => !left.includes(each.message.id)),
      });
    for (const id of left) this.answered.delete(id);
    return left;
  };
  /** Sends one of the person's messages through `send`, under its own ID,
   * which the conversation never takes twice: the one way any goes (its
   * first press, by itself after a wait or a drop, Send on its row, Send
   * again). It claims the message as it stands here now, so of two windows,
   * or a press and its row going by itself, one sends and the other finds it
   * on its way and does nothing: only one not on its way goes. Then out of
   * the outbox once the journal holds it (`kept`), back into the box when
   * surely refused and never sent before, else as `afterFailure` says. */
  deliver = async (
    id: string,
    send: (going: Outgoing) => Promise<AgentControlResult | { readonly ok: "wait" }>,
    carry: Carry,
  ): Promise<void> => {
    const going = this.held.outgoing.find((each) => each.message.id === id);
    if (!going || going.standing.state === "sending") return;
    // One that may be there already carries that, whatever this try says.
    const was = going.standing.state === "waiting" ? undefined : going.standing;
    const sending = { state: "sending", ...(was ? { was } : {}) } as const;
    this.set(id, (each) => ({ ...each, standing: sending }));
    try {
      const result = await send(going);
      if (result.ok === "wait") {
        this.set(id, (each) => ({ ...each, standing: going.standing }));
        return;
      }
      if (!result.ok) throw failureError(result.problem);
      this.answered.add(id);
      this.set(id, (each) => ({ ...each }));
    } catch (error) {
      const after = afterFailure({ ...going, standing: sending }, error);
      // Refused for sure and never sent before, it goes back into the box.
      if (after === "back") {
        const problem = problemOf(error);
        this.refuse(
          id,
          problem.code === COMPUTER_AWAY
            ? { ...problem, message: `${problem.message} Nothing was sent.` }
            : problem,
          carry,
        );
      } else this.set(id, (each) => ({ ...each, standing: after }));
    }
  };
  /** A waiting message back into the box, whole, ahead of what is typed,
   * with what it carried by `carry`, and not waiting any more: the person's
   * Edit. It was never sent, so nothing of it is anywhere else. */
  editBack = (id: string, carry: Carry) => {
    const going = this.held.outgoing.find(
      (each) => each.message.id === id && each.standing.state === "waiting",
    );
    if (!going) return;
    this.takes = this.takes.then(() => {
      this.publish({
        ...this.held,
        outgoing: this.held.outgoing.filter((each) => each.message.id !== id),
      });
      this.giveBack([{ message: going.message, staged: going.stagedAttachments }], carry);
    });
  };
  /** A waiting message gone, unsent, or a resending one whose conversation
   * life is gone: the person's Remove. Deletes any kept staged file bytes. */
  remove = (id: string, shownOwner?: ConversationAddress) => {
    const removed = this.held.outgoing.filter(
      (each) =>
        each.message.id === id &&
        (each.standing.state === "waiting" ||
          (each.standing.state === "resending" && lifeGone(each, shownOwner))),
    );
    const stagedIds = removed.flatMap((each) =>
      (each.stagedAttachments ?? []).map((file) => file.id),
    );
    if (stagedIds.length) {
      void stagedAttachmentStore()
        .removeMany(stagedIds)
        .catch(() => {});
    }
    this.publish({
      ...this.held,
      outgoing: this.held.outgoing.filter((each) => !removed.includes(each)),
    });
  };
  /** Every message waiting for its computer (or still retrying / of unknown
   * delivery) back into the draft, ahead of what is typed, its words and its
   * quotes: as its computer is removed here, or ends this device's way in,
   * so nothing is dropped in silence. Answers the messages that went back. */
  waitingBack = (): readonly Outgoing[] => {
    const returning = this.held.outgoing.filter(
      (each) =>
        each.standing.state === "waiting" ||
        each.standing.state === "resending" ||
        each.standing.state === "unknown",
    );
    if (!returning.length) return returning;
    let draft = this.held.draft;
    let end: TakenAt | undefined;
    for (const { message } of returning) {
      const given = takenBack(
        draft,
        { text: message.text, chips: chipsOf([], message.context ?? [], []) },
        end,
      );
      draft = given.draft;
      end = given.end;
    }
    this.publish({
      ...this.held,
      draft,
      outgoing: this.held.outgoing.filter(
        (each) =>
          each.standing.state !== "waiting" &&
          each.standing.state !== "resending" &&
          each.standing.state !== "unknown",
      ),
    });
    return returning;
  };
  private publish(next: Held) {
    let held = next;
    if (held.draft !== this.held.draft)
      keepDraft(this.computer, this.conversation, held.draft, Date.now());
    if (held.outgoing !== this.held.outgoing) {
      const kept = keepOutgoing(this.computer, this.conversation, held.outgoing);
      const { unkept: _was, ...rest } = held;
      held = kept
        ? rest
        : { ...rest, unkept: new Set(held.outgoing.map((each) => each.message.id)) };
    }
    this.held = held;
    for (const listener of [...this.listeners]) listener();
  }
}

/** One conversation's draft and messages on their way, on `computer`: the
 * one every window drawing that conversation shares. */
export const outboxOf = perConversation(
  (conversation: DraftPlace, computer) => new Outbox(conversation, computer),
);

/** A conversation's draft and the person's messages on their way, and its
 * outbox, kept on disk by its own computer's agents (its host's). */
export function useOutbox(conversation: DraftPlace) {
  const outbox = outboxOf(useConversationComputer(), conversation);
  const agent = useContext(ConversationHostContext)?.connection.agent;
  const subscribe = useCallback(
    (listener: () => void) => outbox.subscribe(listener, agent && (() => agent.keepDrafts())),
    [outbox, agent],
  );
  return { outbox, held: useSyncExternalStore(subscribe, outbox.get) };
}

/** The messages waiting for a computer: how many, and whether any carries
 * files or items, which don't go back into a box with its words. */
export interface WaitingMail {
  readonly count: number;
  readonly files: boolean;
  readonly items: boolean;
}

const mailOf = (messages: readonly Outgoing[]): WaitingMail => ({
  count: messages.length,
  files: messages.some(
    ({ message, stagedAttachments }) =>
      !!message.attachments?.length || !!stagedAttachments?.length,
  ),
  items: messages.some(({ message }) => !!message.gluons?.length),
});

/** The messages waiting for `computer` in each of its conversations back
 * into their boxes' drafts, none sent: as it is removed here, or ends this
 * device's way in. Answers what went back, for the person to be told. */
export function waitingBack(computer: string): WaitingMail {
  const returned = placesOutgoingOn(computer).flatMap((place) =>
    outboxOf(computer, place).waitingBack(),
  );
  clearStagedForComputer(computer);
  return mailOf(returned);
}

/** The messages that wait for `computer` in its conversations, as kept. */
export const waitingOn = (computer: string): WaitingMail =>
  mailOf(
    placesWaitingOn(computer).flatMap((place) =>
      outboxOf(computer, place).held.outgoing.filter((each) => each.standing.state === "waiting"),
    ),
  );

/** Whether a message of the person's in a conversation on `computer` is on
 * its way, from the press of Send until the journal holds it, or failed
 * with its outcome unknown: it may be there. */
export function useOnItsWay(computer: string, conversation: DraftPlace): boolean {
  const outbox = outboxOf(computer, conversation);
  const subscribe = useCallback((listener: () => void) => outbox.subscribe(listener), [outbox]);
  return useSyncExternalStore(subscribe, () => goingIn(outbox.held));
}

const goingIn = (held: Held) => held.outgoing.length > 0 || (held.starting ?? 0) > 0;

/** `useOnItsWay` now, as an act checks it again at the moment it acts. */
export const isOnItsWay = (computer: string, conversation: DraftPlace): boolean =>
  goingIn(outboxOf(computer, conversation).held);

/** Words for a conversation's box on `computer` to send or change, after
 * what it holds: Matter never sends one for the person, nor drops their words. */
export function intoDraft(computer: string, conversation: ConversationTarget, text: string) {
  const outbox = outboxOf(computer, conversation);
  outbox.setDraft(followedBy(outbox.held.draft, text));
}

/** How many quotes a conversation's draft carries now. */
export function quotesIn(computer: string, conversation: ConversationTarget): number {
  return outboxOf(computer, conversation).held.draft.chips.filter((chip) => chip.kind === "quote")
    .length;
}

/** Chips after the ones a conversation's draft holds, its words as they are. */
export function withChips(
  computer: string,
  conversation: ConversationTarget,
  chips: readonly Chip[],
) {
  const outbox = outboxOf(computer, conversation);
  const { draft } = outbox.held;
  outbox.setDraft({ ...draft, chips: [...draft.chips, ...chips] });
}

/** A box on a computer: its place there (`DraftPlace`). */
export interface DraftOn {
  readonly computer: string;
  readonly place: DraftPlace;
}

/** Moves what the box `from` holds that is no computer's own (its words and
 * quoted passages) into the box `to`, after what that holds, as the person
 * moves a quark's new conversation between its two installations. Files and paths
 * are `from`'s and stay there: their count is answered, for the person to be told. */
export function retargetDraft(from: DraftOn, to: DraftOn): { readonly left: number } {
  const source = outboxOf(from.computer, from.place);
  const target = outboxOf(to.computer, to.place);
  const { draft } = source.held;
  const quotes = draft.chips.filter((chip) => chip.kind === "quote");
  const left = draft.chips.filter((chip) => chip.kind !== "quote");
  const words = draft.text ? followedBy(target.held.draft, draft.text) : target.held.draft;
  target.setDraft({ ...words, chips: [...words.chips, ...quotes] });
  source.setDraft({ text: "", chips: left });
  return { left: left.length };
}

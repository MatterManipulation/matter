import { randomUUID } from "node:crypto";
import type * as Deferred from "effect/Deferred";
import type * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import type { StoredFailure } from "../../home/file.ts";
import { MISSED_MS } from "../../home/schedules.ts";
import type {
  Delivery,
  Entry,
  MessageDraft,
  MessageEntry,
  PlanEntry,
  QueuedEntry,
  QueuePlace,
  ToolEntry,
  TurnEntry,
} from "../../home/transcript.ts";
import { agentWords, capitalized, quarkWords } from "../../sdk/agent-stamp.ts";
import type { Attachment } from "../../sdk/attachments.ts";
import type { ToolImage } from "../../sdk/images.ts";
import { contextText } from "../context-text.ts";
import type {
  CallFailure,
  InputPart,
  ReportedImage,
  Speaker,
  SteerOutcome,
} from "../drivers/engine.ts";

/** What a turn may do to its engine's session; it never sees more of it. */
/** A schedule's run is the person's, sent for them; Matter's own message, or a
 * quark's or another agent's, never is. */
export const speakerOf = (message: MessageEntry): Speaker =>
  message.kind === "user" ? "person" : "other";

/** The send a prompt is for, as its turn stands now. */
export interface PromptSend {
  /** Done once Stop reached it. */
  readonly stopped: Effect.Effect<void>;
  /** Whether it may still go: not stopped, and its message still on its way. */
  readonly live: Effect.Effect<boolean>;
}

export interface TurnPort {
  /** Makes ready what the message needs, then hands the engine Matter's
   * message to run as the turn `turn`; resolves once that turn has started.
   * A `send` that ended meanwhile goes no further. It rejects when the engine never had the
   * message (`ENGINE_REFUSED`) or ended before saying (`ENGINE_ENDED`).
   * `command`: the message is one the engine may run as a command (`isCommand`). */
  prompt(
    input: InputPart[],
    turn: string,
    command: boolean,
    speaker: Speaker,
    send: PromptSend,
  ): Effect.Effect<void, CallFailure>;
  cancel: Effect.Effect<void, CallFailure>;
  /** A message into the running turn. `held` runs when the engine holds
   * the message in its queue for its next step (Claude's), before it says
   * what became of it. */
  steer(
    input: InputPart[],
    message: string,
    speaker: Speaker,
    held: Effect.Effect<void>,
  ): Effect.Effect<SteerOutcome>;
  /** A message's attachments as this session's engine takes them; fails
   * when a kept copy is gone. */
  attach(attachments: readonly Attachment[]): Effect.Effect<InputPart[], StoredFailure>;
  /** Ends the session; the turn then settles through `connectionEnded`. */
  kill(reason: string): Effect.Effect<void>;
  /** Whether the session has ended, which makes a missing answer unknown. */
  readonly ended: boolean;
  readonly scope: Scope.Scope;
}

/** Where entries go: shown at once, written now when durable or at the next
 * checkpoint otherwise. False when a durable write failed. */
export interface TurnSink {
  record(entry: Entry, durable: boolean): Effect.Effect<boolean>;
  /** The entry recorded under `id`, if any. */
  recorded(id: string): Effect.Effect<Entry | undefined>;
  /** The plans still open, as recorded, which a newer one replaces. */
  openPlans(): Effect.Effect<Extract<Entry, { kind: "proposal" }>[]>;
  /** The place after everything waiting in the queue now. */
  place(): Effect.Effect<QueuePlace>;
  /** The turn's standing changed: the window reads it again. */
  moved(now: Standing): Effect.Effect<void>;
  /** Keeps copies of the pictures a call reported with the conversation:
   * the records of those it kept, leaving out any it couldn't. */
  keepImages(images: readonly ReportedImage[]): Effect.Effect<ToolImage[]>;
  /** A line for Matter's log: what an engine or the system said that the
   * person reads only as its plain line, never kept in the record. */
  log(text: string): void;
  /** Once per limited turn, after its end is durably written, in its lane
   * task: what waits is held from then until its recovery decides. A failed
   * write later recovered by Try again never triggers it: the row offers
   * Continue then. */
  limited(turn: string): Effect.Effect<void>;
  /** A turn's checkpoint, as the engine named it, with the session it is in. */
  checkpoint(at: string): Effect.Effect<TurnCheckpoint | undefined>;
  /** The place before everything waiting in the queue now. */
  front(): Effect.Effect<QueuePlace>;
  /** The engine has the person's message for the running turn's next step. */
  personSteered(): Effect.Effect<void>;
  /** Nothing runs or is steering any more: what waits in the queue may go. */
  settled(): Effect.Effect<void>;
  /** The conversation's last turn record, whichever session wrote it. */
  lastEnded(): Effect.Effect<TurnEntry | undefined>;
}
/** Where a fork from a turn starts (`Entry` `turn`'s `checkpoint`). */
export type TurnCheckpoint = NonNullable<
  Extract<TurnEntry, { outcome: "completed" }>["checkpoint"]
>;
/** How a turn ended, as its record says, less what every record carries. */
export type TurnEnded = TurnEntry extends infer T
  ? T extends unknown
    ? Omit<T, "kind" | "id" | "at" | "engine">
    : never
  : never;

/** The session an event came on, by whether it has ended: a call it started
 * outside any turn ends with it, never with the one that replaced it. */
export interface UpdateSource {
  readonly ended: boolean;
}

type UserEntry = Extract<Entry, { kind: "user" }>;
type AgentEntry = Extract<Entry, { kind: "agent" }>;
type ThoughtEntry = Extract<Entry, { kind: "thought" }>;
export type CompactionEntry = Extract<Entry, { kind: "compaction" }>;
/** Text the engine streams, by who wrote it: the agent, its thinking, or the
 * person in another client of the session. */
export type Streamed = AgentEntry | ThoughtEntry | UserEntry;

/** The turn's standing: the one value every turn change replaces, and what
 * the window reads of it (`running`, `stopping`, `retrying`, `helperWait`,
 * `sendNow`). */
export interface Standing {
  readonly turn: Turn;
  /** Matter's messages steered in whose fate the engine hasn't said, in the
   * order they went: one it runs as a turn of its own later holds the queue
   * until then. */
  readonly steers: ReadonlyMap<string, Steer>;
  /** What Send now sends: the messages that waited as the person pressed, in
   * order, and the turn it stopped. Once that turn has ended (`ended`) and
   * the engine has said what became of each, each goes to the front of the
   * queue, at `base` in that order, to start the next turn as the same
   * record, even one the engine took during the stop. A press while it stops
   * adds to it; a press on a later turn replaces it, and IDs aren't reused,
   * so nothing stale matches. */
  readonly sendNow?: { turn: string; ids: readonly string[]; base: number; ended: boolean };
  /** The session whose end a turn told the person, ending with it: read as
   * that session's end is heard (`connectionEnded`), after the turn is gone. */
  readonly endTold?: TurnPort;
}

/** One turn at a time: Matter's message may be on its way while the engine
 * runs a turn it began itself (`Running.next`). */
type Turn =
  | { readonly _tag: "None" }
  | Sending
  | Running
  /** Its end, or the fate of Matter's message that started none, is being
   * written: the window reads it as running till then, still stopping if Stop
   * ended it, and nothing waits on it. */
  | { readonly _tag: "Ending"; readonly id: string; readonly stopping: boolean };

/** Matter's message handed to the engine as turn `id`, until its turn starts
 * or the engine says it never will. */
export interface Sending {
  readonly _tag: "Sending";
  readonly id: string;
  readonly port: TurnPort;
  readonly message: MessageEntry;
  /** Stop came: it never goes, and ends as cancelled if the engine starts it. */
  readonly stopping?: Stopping;
  /** Done as Stop comes, which ends what it waits for before it goes. */
  readonly halt: Deferred.Deferred<void>;
}

/** A turn the engine runs. */
export interface Running {
  readonly _tag: "Running";
  readonly id: string;
  readonly port: TurnPort;
  /** It started from a message, Matter's or one typed in another client; a
   * turn the engine began itself has none. */
  readonly message: boolean;
  readonly work: Working | Stopping;
  readonly next?: Sending;
}

/** Stop was asked of it: it ends as cancelled, whatever its engine says, and
 * `timer` starts its engine again if it hasn't by then. */
interface Stopping {
  readonly _tag: "Stopping";
  readonly timer: Fiber.Fiber<void>;
}

/** A turn at work, and what it waits on, which Stop ends. */
export interface Working {
  readonly _tag: "Working";
  readonly retrying?: "unreachable" | "problem";
  /** It is in Matter's wait for its helpers (`Helpers.wait`). */
  readonly helperWait?: true;
  /** Its native wait calls under way, by their transcript IDs. */
  readonly waits: ReadonlySet<string>;
}

/** A steered message whose fate the engine hasn't said. */
export interface Steer {
  /** The turn it went into. */
  readonly turn: string;
  /** The engine holds it in its queue for its next step: only these wait.
   * One whose acknowledgement is still on its way, as Codex's `turn/steer`,
   * doesn't. */
  readonly held: boolean;
  /** The person's, which the agent hasn't taken a step from: an engine reads
   * a steer at its next request, once a call of the turn has ended
   * (`boundary`), so what the agent says or starts before then is still its
   * answer from before. */
  readonly unread?: "waiting" | "boundary";
  /** Stop reached its turn: not taken, it goes back to the person. */
  readonly stopped: boolean;
  /** Where it waits in the queue should the engine not take it: taken as it
   * was sent, so two that come back in another order wait in theirs. */
  readonly place: QueuePlace;
}

export const idle: Standing = { turn: { _tag: "None" }, steers: new Map() };
const working: Working = { _tag: "Working", waits: new Set() };

/** Matter's message on its way, alone or behind a turn the engine began. */
export const sendingOf = (now: Standing): Sending | undefined =>
  now.turn._tag === "Sending" ? now.turn : now.turn._tag === "Running" ? now.turn.next : undefined;
export const runningOf = (now: Standing): Running | undefined =>
  now.turn._tag === "Running" ? now.turn : undefined;
/** The running turn while it isn't being stopped. */
export const workingOf = (now: Standing): Working | undefined => {
  const running = runningOf(now);
  return running?.work._tag === "Working" ? running.work : undefined;
};
/** Whether a turn runs, or Matter's message is on its way to start one. */
export const engaged = (now: Standing) =>
  now.turn._tag === "Sending" || now.turn._tag === "Running";
/** Whether either is being stopped, or was as its end is written: nothing
 * new starts in it. */
export const stoppingOf = (now: Standing) =>
  runningOf(now)?.work._tag === "Stopping" ||
  sendingOf(now)?.stopping !== undefined ||
  (now.turn._tag === "Ending" && now.turn.stopping);

/** `now` with Matter's message on its way replaced, wherever it waits. */
export function withSending(now: Standing, sending: Sending | undefined): Standing {
  if (now.turn._tag !== "Running") return { ...now, turn: sending ?? idle.turn };
  const { next: _, ...running } = now.turn;
  return { ...now, turn: sending ? { ...running, next: sending } : running };
}
/** `now` with the working turn's work changed, itself when nothing did; a
 * turn being stopped waits on nothing. */
export function withWork(now: Standing, change: (work: Working) => Working): Standing {
  const running = runningOf(now);
  if (running?.work._tag !== "Working") return now;
  const before: Partial<Working> = running.work;
  const work: Partial<Working> = change(running.work);
  const keys = Object.keys({ ...before, ...work }) as (keyof Working)[];
  return keys.every((key) => before[key] === work[key])
    ? now
    : { ...now, turn: { ...running, work: work as Working } };
}
/** `now` with Matter's next message on its way: never two of Matter's at once. */
export function sending(now: Standing, turn: Sending): Standing {
  if (engaged(now)) throw new Error("A turn is already running");
  return withSending(now, turn);
}
/** Turn `id` the engine began: Matter's message on its way if it is that one,
 * still stopping if Stop came while it was on its way (a stopped turn never
 * revives); the one running before it has settled. */
export function begun(now: Standing, id: string, port: TurnPort, message: boolean): Standing {
  const next = sendingOf(now);
  const mine = next?.id === id ? next : undefined;
  return {
    ...now,
    turn: {
      _tag: "Running",
      id,
      port: mine?.port ?? port,
      message: mine !== undefined || message,
      work: mine?.stopping ?? working,
      ...(next && !mine ? { next } : {}),
    },
  };
}
/** Stop on what the engine has: the turn running and Matter's message on its
 * way, each with its timer; what was steered into that turn goes back. */
export function stopped(now: Standing, timers: ReadonlyMap<string, Fiber.Fiber<void>>): Standing {
  let next = now;
  const sending = sendingOf(now);
  const sendingTimer = sending && timers.get(sending.id);
  if (sending && sendingTimer)
    next = withSending(next, { ...sending, stopping: { _tag: "Stopping", timer: sendingTimer } });
  const running = runningOf(next);
  const timer = running && timers.get(running.id);
  if (!running || !timer) return next;
  next = { ...next, turn: { ...running, work: { _tag: "Stopping", timer } } };
  for (const [id, steer] of next.steers)
    if (steer.turn === running.id) next = withSteer(next, id, { ...steer, stopped: true });
  return next;
}
/** The person's messages steered into the running turn, in order, that the
 * engine holds for its next step and its agent hasn't gone on from, while it
 * isn't being stopped: what Send now sends, at most `max`. */
export function waitingNow(now: Standing, max: number, whileStopping = false): string[] {
  const running = runningOf(now);
  if (!running || (running.work._tag === "Stopping" && !whileStopping)) return [];
  return [...now.steers]
    .filter(([, steer]) => steer.turn === running.id && steer.held && steer.unread)
    .map(([id]) => id)
    .slice(0, max);
}
/** `now` with each unread steer as `change` reads it now. */
export function reading(
  now: Standing,
  change: (unread: "waiting" | "boundary") => Steer["unread"],
): Standing {
  let next = now;
  for (const [id, steer] of now.steers) {
    const unread = steer.unread && change(steer.unread);
    if (unread !== steer.unread) next = withSteer(next, id, { ...steer, unread });
  }
  return next;
}
/** `now` with steer `id` changed, or gone (`undefined`). */
export function withSteer(now: Standing, id: string, steer: Steer | undefined): Standing {
  const steers = steer ? new Map(now.steers).set(id, steer) : withoutKey(now.steers, id);
  return { ...now, steers };
}

export function makeTurnState(standing: Ref.Ref<Standing>) {
  /** Each plan's card record, to the engine's ID for it. */
  const plans = Ref.makeUnsafe(new Map<string, string>());
  /** The text each writer is streaming now, by the engine's message and the
   * subagent it is from: one writer's words never join another's. */
  const streams = Ref.makeUnsafe(new Map<string, { source: string; entry: Streamed }>());
  /** Each tool call still open by its key, with the session it last came on;
   * a call leaves once it has ended, and its record is what a late update
   * changes. */
  const tools = Ref.makeUnsafe(new Map<string, { call: ToolEntry; from: UpdateSource }>());
  /** The call each card drawn while its call runs is under, by main's ID. */
  const cardCalls = Ref.makeUnsafe(new Map<string, string>());
  /** The running turn's checklist, as last reported. */
  const plan = Ref.makeUnsafe<PlanEntry | undefined>(undefined);
  /** The compaction under way, which its end completes. */
  const compaction = Ref.makeUnsafe<CompactionEntry | undefined>(undefined);
  return { refs: { standing, plans, streams, tools, cardCalls, plan, compaction } };
}
export type TurnState = ReturnType<typeof makeTurnState>;
export function final(status: ToolEntry["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "declined"
  );
}

export function messageEntry<D extends Delivery>(
  draft: MessageDraft,
  delivery: D,
): MessageEntry & { delivery: D } {
  if (draft.kind === "matter") return { ...draft, at: Date.now(), delivery };
  const { id, text, attachments, context, gluons, schedule } = draft;
  return {
    kind: "user",
    id: id ?? randomUUID(),
    at: Date.now(),
    text,
    ...(attachments ? { attachments } : {}),
    ...(context ? { context } : {}),
    ...(gluons ? { gluons } : {}),
    ...(schedule ? { schedule } : {}),
    delivery,
  };
}

/** A message as it waits in the conversation's queue for a turn of its own, at `place`. */
export function queuedEntry(draft: MessageDraft, place: QueuePlace): QueuedEntry {
  return messageEntry(draft, { state: "queued", ...place });
}

/** Words as a part; a message of attachments alone has none. */
function parts(text: string): InputPart[] {
  return text.trim() ? [{ kind: "text", text }] : [];
}

/** A schedule's run in Matter's words: which schedule, the time it was for,
 * which its run's ID ends in (`occurrenceOf`), and whether it goes late. */
function scheduledWords({ id, occurrence }: { id: string; occurrence: string }, at: number) {
  const planned = occurrence.slice(id.length + 1);
  // A clock reading is this computer's; every few hours' is an instant. Run now's is neither.
  if (planned.startsWith("now:")) return `Schedule ${id}, which the person set, sends this now: `;
  const late = at - Date.parse(planned) > MISSED_MS ? " late" : "";
  return `Schedule ${id}, which the person set, sends this${late}, for ${planned}: `;
}

/** What the engine is sent: the person's words as they are, a schedule's run
 * as that schedule's, which the person set but didn't type now; Matter's
 * report with what it brought set apart as data, which it never mistakes for
 * the person's words, and a quark's message as that quark's. */
export function prompt(message: MessageEntry): InputPart[] {
  if (message.kind === "user") {
    const words = message.schedule
      ? `${scheduledWords(message.schedule, message.at)}${message.text}`
      : message.text;
    const carried = contextText(message);
    return carried ? [...parts(words), { kind: "text", text: carried }] : parts(words);
  }
  // Matter's own words say whose words follow, every title and name quoted:
  // nothing in them can read as another speaker.
  const text = message.quark
    ? message.writer && message.writer.kind !== "helper"
      ? `${capitalized(quarkWords(message.quark.title))} passes on what ${agentWords(message.writer)} wrote:\n${message.text}`
      : `${capitalized(quarkWords(message.quark.title))} says: ${message.text}`
    : message.text;
  // What it carries, after its words, in the one text the engine always read.
  const carried = contextText(message);
  return parts(withData(carried ? `${text}\n\n${carried}` : text, message.data));
}

/** Matter's words with what they brought set apart as data, as its agent
 * reads them: in a message, or a subagent wait's answer. */
export function withData(text: string, data: string | undefined): string {
  if (data === undefined) return text;
  // The data can't close its frame: what it says stays data.
  return `${text}\n\n<result>\n${data.replaceAll("</result>", "<\\/result>")}\n</result>`;
}

export function withoutKey<K, V>(map: ReadonlyMap<K, V>, key: K): Map<K, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

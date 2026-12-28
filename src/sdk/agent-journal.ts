import type {
  AgentStateNews,
  ConversationSnapshot,
  HeardTo,
  JournalWindow,
} from "./agent-controls.ts";
import type {
  AgentChange,
  AgentEntry,
  AgentJournal,
  AgentNews,
  AgentSnapshot,
} from "./agent-entries.ts";
import type { AgentState } from "./agent-state.ts";
import type { Problem } from "./errors.ts";

/** What a window holds of a journal however long ago it came: what still
 * waits or runs, which its lists show and its news changes. */
export const keptWhateverAge = (entry: AgentEntry): boolean =>
  (entry.kind === "message" && entry.delivery.state === "queued") ||
  (entry.kind === "proposal" && entry.state === "open") ||
  (entry.kind === "tool" &&
    (entry.status === "pending" ||
      entry.status === "in_progress" ||
      entry.subagent?.state === "running"));

const queued = (entry: AgentEntry) => entry.kind === "message" && entry.delivery.state === "queued";

/**
 * One agent's journal, kept in order from a snapshot and the news numbered
 * after it: news numbered at or before what is kept changes nothing, and a
 * record replaces the earlier one with its ID, in its place, but a message
 * entering or leaving the queue moves to the end, as the journal keeps it: it
 * reads where it went, not where it waited. Each step answers the news it
 * made, for whoever listens.
 *
 * A window's holds its journal from `start` on, and what it keeps from before
 * (`older`), which come first. An entry it doesn't hold is new only from
 * `start` on: before, it is kept in its place when it is one kept whatever its
 * age, and otherwise comes with its page (`earlier`).
 */
export class AgentJournalKeeper {
  private seq = -1;
  private journal: AgentJournal | undefined;
  /** The feed that numbers it, and the last place heard of, after which what
   * is new or moved to the end comes. */
  private feed: string | undefined;
  private last = Number.POSITIVE_INFINITY;
  /** Where in the journal's order what it holds whole begins: at its
   * beginning with none. */
  start: number | undefined;
  /** Whether what isn't held, before `start`, has a subagent's row. */
  subagents = false;
  /** The entries held from before `start`, which come first. */
  older: ReadonlySet<string> = new Set();
  /** Their places. */
  private before = new Map<string, number>();

  /** Undefined until the first snapshot is read. */
  get value(): AgentJournal | undefined {
    return this.journal;
  }

  /** The news it heard to, for what it missed since: none of a journal to be
   * read whole. */
  get since(): HeardTo | undefined {
    const { feed, seq, journal } = this;
    return feed === undefined || !journal || journal.failure ? undefined : { feed, seq };
  }

  /** The whole journal again: after an open, or numbered afresh when Matter
   * opened the agent again in a new agent process. */
  read(snapshot: AgentSnapshot & Partial<ConversationSnapshot>): AgentNews {
    this.seq = snapshot.seq;
    this.feed = snapshot.feed;
    this.last = snapshot.last ?? Number.POSITIVE_INFINITY;
    this.start = snapshot.start;
    this.subagents = snapshot.subagents === true;
    this.hold(new Map(Object.entries(snapshot.older ?? {})));
    this.journal = { state: snapshot.state, entries: [...snapshot.entries] };
    return { reset: true };
  }

  /** An open's snapshot, unless the journal kept is newer and whole. */
  opened(snapshot: AgentSnapshot): AgentNews | undefined {
    return !this.journal || this.journal.failure || snapshot.seq > this.seq
      ? this.read(snapshot)
      : undefined;
  }

  /** The part before `start`, unless it was asked before another one was
   * read, or another feed numbers it. */
  earlier(asked: number, page: JournalWindow): boolean {
    const { journal, start } = this;
    if (!journal || start === undefined || asked !== start || page.feed !== this.feed) return false;
    const held = new Map(journal.entries.map((entry) => [entry.id, entry]));
    const before = new Map([...Object.entries(page.older), ...this.before]);
    const part = page.entries.flatMap((entry) => {
      // Held past `start`, it moved to the end since.
      if (held.has(entry.id) && !this.before.has(entry.id)) return [];
      return [held.get(entry.id) ?? entry];
    });
    this.start = page.start;
    this.subagents = page.subagents === true;
    this.hold(
      new Map([...before].filter(([, place]) => page.start !== undefined && place < page.start)),
    );
    const known = new Map([...held, ...part.map((entry) => [entry.id, entry] as const)]);
    this.journal = {
      ...journal,
      entries: [
        ...this.inPlace([...this.before.keys()].flatMap((id) => known.get(id) ?? [])),
        ...part.filter((entry) => !this.before.has(entry.id)),
        ...journal.entries.filter((entry) => !before.has(entry.id)),
      ],
    };
    return true;
  }

  private hold(before: Map<string, number>) {
    this.before = before;
    this.older = new Set(before.keys());
  }

  private inPlace(entries: readonly AgentEntry[]): AgentEntry[] {
    const place = ({ id }: AgentEntry) => this.before.get(id) ?? 0;
    return entries.toSorted((a, b) => place(a) - place(b));
  }

  /** `change` with each text that only grew (`grown`) joined to what is held of
   * it. None when what is held doesn't end where it goes on: news was missed,
   * and the journal is to be read again. */
  joined<
    C extends Pick<AgentChange, "seq" | "entries"> & {
      places?: Readonly<Record<string, number>>;
      grown?: Readonly<Record<string, number>>;
    },
  >(change: C): C | undefined {
    const { grown, places } = change;
    if (!grown || change.seq <= this.seq) return change;
    const entries: AgentEntry[] = [];
    for (const entry of change.entries ?? []) {
      const from = grown[entry.id];
      const held = this.journal?.entries.find(({ id }) => id === entry.id);
      // Before what is held whole, it comes with its page: `changed` leaves it out.
      const before = !held && (places?.[entry.id] ?? Infinity) < (this.start ?? 0);
      if (from === undefined || before) entries.push(entry);
      else if (!held || !("text" in held) || !("text" in entry) || !endsAt(held.text, from))
        return undefined;
      else entries.push({ ...entry, text: held.text.slice(0, from) + entry.text });
    }
    return { ...change, entries };
  }

  changed(
    change: Omit<AgentChange, "key"> & { places?: Readonly<Record<string, number>> },
  ): AgentNews | undefined {
    const journal = this.journal;
    if (!journal || change.seq <= this.seq) return undefined;
    this.seq = change.seq;
    // By ID, in the order a Map keeps: a record set again keeps its place.
    const entries = new Map(journal.entries.map((entry) => [entry.id, entry]));
    const older = new Map(this.before);
    let reordered = false;
    for (const entry of change.entries ?? []) {
      const before = entries.get(entry.id);
      const place = change.places?.[entry.id];
      const moved = place !== undefined && place > this.last;
      if (moved) this.last = place;
      if (!before && place !== undefined && this.start !== undefined && place < this.start) {
        if (!keptWhateverAge(entry)) continue;
        older.set(entry.id, place);
        reordered = true;
      } else if (before && (moved || queued(before) !== queued(entry))) {
        entries.delete(entry.id);
        if (older.delete(entry.id)) reordered = true;
      }
      entries.set(entry.id, entry);
    }
    if (reordered) this.hold(older);
    const all = [...entries.values()];
    this.journal = {
      ...journal,
      state: change.state ? keptWhereEqual(journal.state, change.state) : journal.state,
      entries: reordered
        ? [
            ...this.inPlace(all.filter((entry) => older.has(entry.id))),
            ...all.filter((entry) => !older.has(entry.id)),
          ]
        : all,
    };
    return { ...(change.state ? { state: change.state } : {}), entries: change.entries ?? [] };
  }

  failed(problem: Problem): AgentNews | undefined {
    if (!this.journal) return undefined;
    this.journal = { ...this.journal, failure: problem };
    return { reset: true };
  }
}

/** Whether `text` ends at `from`, or one unit on with half an emoji, which is
 * told again with its other half: the wire carries a half as U+FFFD. */
const endsAt = (text: string, from: number) =>
  text.length === from ||
  (text.length === from + 1 && /[\uD800-\uDBFF\uFFFD]/.test(text.charAt(from)));

/** `kept` with what a change told of it: each part it names, without those
 * it says went. */
export const stateAfter = (kept: AgentState, parts: AgentStateNews): AgentState =>
  Object.fromEntries(
    Object.entries({ ...kept, ...parts }).filter(([, part]) => part !== undefined),
  ) as unknown as AgentState;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `next` with each part equal to `kept`'s part being that part itself, and
 * `kept` whole when all are: main sends an agent's state afresh with every
 * batch of words, and what reads a part (the box's foot, the box) then draws
 * again only when that part changed. For JSON values, as news is. */
export function keptWhereEqual<T>(kept: T, next: T): T {
  if (Object.is(kept, next)) return kept;
  if (Array.isArray(kept) && Array.isArray(next)) {
    const items = next.map((item, index) => keptWhereEqual(kept[index], item));
    const same = items.length === kept.length && items.every((item, index) => item === kept[index]);
    return same ? kept : (items as T);
  }
  if (isRecord(kept) && isRecord(next)) {
    const keys = Object.keys(next);
    const parts = Object.fromEntries(
      keys.map((key) => [key, keptWhereEqual(kept[key], next[key])]),
    );
    const same =
      keys.length === Object.keys(kept).length &&
      keys.every((key) => Object.hasOwn(kept, key) && parts[key] === kept[key]);
    return same ? kept : (parts as T);
  }
  return next;
}

/** Main's news for one agent of the receiving installation. */
export type OwnAgentEvent =
  | { type: "change"; key: string; change: Omit<AgentChange, "key"> }
  | { type: "reopened"; key: string; snapshot: AgentSnapshot }
  | { type: "reopen-failed"; key: string; problem: Problem };

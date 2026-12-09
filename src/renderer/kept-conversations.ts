import type { KeptConversations, KeptJournal, WindowLocation } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { type AgentEntry, type AgentJournal, agentSnapshotSchema } from "../sdk/agent-entries.ts";
import {
  type ConversationAddress,
  type ConversationTarget,
  targetKey,
} from "../sdk/conversations.ts";
import {
  conversationAddressSchema,
  conversationTargetSchema,
} from "../sdk/conversations-schema.ts";
import { isKeptEntry, keptEntry } from "./kept-entries.ts";

// What Matter's phone app keeps of the conversations it drew live, so a
// window shows the last of one at once as the app opens, before its computer
// answers, and while that computer is away. On the phone itself, in the web view's own database: the
// newest part of each, never what its agent waited on, a card, a draft, an
// attachment's bytes or anything of Settings. Each bound is kept where a
// record is written and again where it is read, and a record of another
// format or past a bound is dropped whole, never repaired.

/** The newest entries of a conversation kept, at most. */
export const ENTRIES_KEPT = 200;
/** The bytes those entries take, at most: fewer are kept to stay within it. */
export const CONVERSATION_BYTES = 256 * 1024;
/** A computer's conversations kept, at most: the least recently shown goes first. */
export const CONVERSATIONS_PER_COMPUTER = 8;
/** The bytes everything kept takes, at most: the least recently shown goes first. */
export const KEPT_BYTES = 8 * 1024 * 1024;
/** How long a conversation stays kept from when it was: checked as the app
 * opens, so a phone that never connects again still lets it go. */
export const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;
/** What a record takes beyond its entries, at most. */
const RECORD_BYTES = CONVERSATION_BYTES + 16 * 1024;
/** How long after a change what is kept is written: a streamed answer
 * changes many times a second. */
export const KEEP_AFTER_MS = 2000;

const NAME = Schema.String.check(Schema.isBetweenCodePoints(1, 200));

/** One conversation as the phone keeps it. */
const recordSchema = Schema.Struct({
  format: Schema.Literal(1),
  computer: NAME,
  conversation: conversationTargetSchema,
  owner: conversationAddressSchema,
  name: NAME,
  at: Schema.Finite,
  /** The window it was drawn in last, at the place it was drawn at: a
   * window still at that place shows it as the app opens. */
  place: Schema.optional(
    Schema.Struct({
      window: NAME,
      location: Schema.Struct({ view: NAME, params: Schema.Unknown }),
    }),
  ),
  entries: agentSnapshotSchema.fields.entries.check(Schema.isMaxLength(ENTRIES_KEPT)),
});
type KeptRecord = typeof recordSchema.Type;

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(recordSchema), {
  onExcessProperty: "error",
});
/** A record about to be written, as its schema reads it: one it can't read
 * isn't written, so what is written is what a read takes. */
const recordOf = Schema.decodeUnknownOption(recordSchema, { onExcessProperty: "error" });

/** Where a window was when it drew a conversation. */
interface Placed {
  readonly window: string;
  readonly location: WindowLocation;
}

const encoder = new TextEncoder();
const bytesOf = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

/** A record's key: one per conversation of each computer. */
const keyOf = (computer: string, conversation: ConversationTarget) =>
  JSON.stringify([computer, targetKey(conversation)]);

/** Whether a window opens on `conversation`: Matter's agent's, or a quark agent's. */
const opensOn = (conversation: ConversationTarget) =>
  conversation.kind === "matter" || conversation.kind === "quark";

/** Whether an already-kept entry holds fuller content than a freshly trimmed snapshot entry. */
function isFullerKeptEntry(kept: AgentEntry, incoming: AgentEntry): boolean {
  if (kept.kind !== incoming.kind) return false;
  if (kept.kind === "thought" && incoming.kind === "thought") {
    return kept.text.length > incoming.text.length && kept.text.startsWith(incoming.text);
  }
  if (kept.kind === "tool" && incoming.kind === "tool") {
    if (kept.status !== incoming.status || kept.title !== incoming.title) return false;
    const lostOutput = incoming.output === undefined && kept.output !== undefined;
    const lostDiffs = incoming.diffs === undefined && kept.diffs !== undefined;
    return lostOutput || lostDiffs;
  }
  return false;
}

/**
 * The newest part of `entries` the phone keeps, each by the fields it keeps
 * (`keptEntry`): the last `ENTRIES_KEPT`, and fewer while they take more
 * than `CONVERSATION_BYTES`.
 */
function newestPart(
  entries: readonly AgentEntry[],
  previous?: ReadonlyMap<string, AgentEntry>,
): readonly AgentEntry[] {
  const kept: AgentEntry[] = [];
  let bytes = 2;
  for (let index = entries.length - 1; index >= 0 && kept.length < ENTRIES_KEPT; index--) {
    const given = entries[index];
    const base = given && keptEntry(given);
    if (base === undefined) continue;
    const prior = previous?.get(base.id);
    const entry = prior && isFullerKeptEntry(prior, base) ? prior : base;
    bytes += bytesOf(entry) + 1;
    if (bytes > CONVERSATION_BYTES) break;
    kept.push(entry);
  }
  return kept.reverse();
}

/** The most a window's place takes. */
const PLACE_BYTES = 4 * 1024;

/** Whether `owner` is a life of `conversation`. */
const lifeOf = (conversation: ConversationTarget, owner: ConversationAddress) =>
  conversation.kind === "matter"
    ? owner.kind === "matter"
    : conversation.kind === "quark" &&
      owner.kind === "quark" &&
      owner.installation === conversation.installation &&
      owner.key === conversation.key;

/** Whether `record` is within its own bounds, whatever its age: checked
 * once, as it is written or read. */
const holds = (record: KeptRecord) =>
  opensOn(record.conversation) &&
  lifeOf(record.conversation, record.owner) &&
  record.entries.length > 0 &&
  record.entries.length <= ENTRIES_KEPT &&
  record.entries.every(isKeptEntry) &&
  bytesOf(record.entries) <= CONVERSATION_BYTES &&
  (record.place === undefined || bytesOf(record.place) <= PLACE_BYTES);

/** A record as the phone holds it: its text as written, and its bytes,
 * measured once. */
interface Held {
  readonly record: KeptRecord;
  readonly text: string;
  readonly bytes: number;
}

/** `record` held, with its text as written where it was read: none where it
 * isn't within its own bounds. */
const heldOf = (record: KeptRecord, text = JSON.stringify(record)): Held | undefined =>
  holds(record) ? { record, text, bytes: encoder.encode(text).length } : undefined;

/** Whether `record` is still within its age at `now`. Allows a +1 ms margin
 * for a record kept in the same millisecond as a Clear fence (`before + 1`). */
const youngAt = (record: KeptRecord, now: number) =>
  record.at <= now + 1 && now - record.at < KEPT_FOR_MS;

/**
 * What is kept at `now`, by key: each within its age, then the most recently
 * shown first, at most `CONVERSATIONS_PER_COMPUTER` of each computer and
 * `KEPT_BYTES` in all, by the bytes each was measured at.
 */
function bounded(records: ReadonlyMap<string, Held>, now: number): Map<string, Held> {
  const newest = [...records].filter(([, held]) => youngAt(held.record, now));
  newest.sort(([, a], [, b]) => b.record.at - a.record.at);
  const perComputer = new Map<string, number>();
  const kept = new Map<string, Held>();
  let total = 0;
  for (const [key, held] of newest) {
    const count = perComputer.get(held.record.computer) ?? 0;
    if (count >= CONVERSATIONS_PER_COMPUTER) continue;
    total += held.bytes;
    if (total > KEPT_BYTES) break;
    perComputer.set(held.record.computer, count + 1);
    kept.set(key, held);
  }
  return kept;
}

/** A stored record as written, or none where it is of another format. */
function parseRecord(raw: string): KeptRecord | undefined {
  if (raw.length > RECORD_BYTES) return undefined;
  const parsed = decodeRecord(raw);
  return parsed._tag === "Some" ? parsed.value : undefined;
}

/** Where the records are kept: the web view's database on a phone. */
export interface KeptStore {
  /** Every record kept, by its key, as written. */
  all(): Promise<readonly (readonly [string, string])[]>;
  /** The key of every record kept. */
  keys(): Promise<readonly string[]>;
  /** Writes `written` and removes `removed`, together. */
  change(
    written: readonly (readonly [string, string])[],
    removed: readonly string[],
  ): Promise<void>;
  clear(): Promise<void>;
}

/** The computers dropped whose deletion hasn't been seen to end: nothing of
 * theirs is read, and each is deleted again as the app opens, until it is
 * gone. In the page's storage, beside the windows and drafts. */
interface Fence {
  readonly computers: readonly string[];
  /** A Clear not seen to end: what was kept until then is never read. */
  readonly before?: number;
}
export interface FenceStore {
  read(): Fence;
  write(fence: Fence): void;
}

const FENCE_KEY = "matter:kept-fence:v1";
const decodeFence = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      computers: Schema.Array(NAME).check(Schema.isMaxLength(256)),
      before: Schema.optionalKey(Schema.Finite),
    }),
  ),
  { onExcessProperty: "error" },
);

/** The fence, in the page's `storage`: one it can't read fences nothing,
 * and one it can't write lasts for this run. */
export function pageFence(storage: Pick<Storage, "getItem" | "setItem">): FenceStore {
  let held: Fence = { computers: [] };
  try {
    const read = decodeFence(storage.getItem(FENCE_KEY) ?? "");
    if (read._tag === "Some") held = read.value;
  } catch {
    // Storage that can't be read fences nothing it held.
  }
  return {
    read: () => held,
    write: (fence) => {
      held = fence;
      try {
        storage.setItem(FENCE_KEY, JSON.stringify(fence));
      } catch {
        // Kept for this run; the next start deletes nothing it didn't hold.
      }
    },
  };
}

/** The computer a record's key names. */
const computerOfKey = (key: string): string | undefined => {
  try {
    const named: unknown = JSON.parse(key);
    return Array.isArray(named) && typeof named[0] === "string" ? named[0] : undefined;
  } catch {
    return undefined;
  }
};

/** What the phone keeps of its conversations, and what is done to it. */
export interface PhoneKept {
  /** Reads what is kept, dropping what is past a bound at `now` first:
   * nothing kept is drawn before this ends. */
  load(): Promise<void>;
  /** For the conversations of `computer`. */
  of(computer: string): KeptConversations;
  /** Where window `window` was as it last drew a quark's conversation. */
  placed(
    computer: string,
    conversation: ConversationTarget,
    window: string,
    location: WindowLocation | null,
  ): void;
  /** The conversation of `computer` kept as drawn last in `window`, at the
   * place it is at now. */
  inWindow(computer: string, window: string, location: WindowLocation): KeptJournal | undefined;
  /** Writes what changed since the last write, now: the page is hidden. */
  flush(): Promise<void>;
  /** Drops what is past its age now: the app came to the front. */
  prune(): Promise<void>;
  /** The computers anything is kept of. */
  computers(): readonly string[];
  /** Drops everything kept of `computer`: removed here, or it ended this
   * phone's way in. Fenced until its deletion is seen to end: nothing of it
   * is read, published or written meanwhile, a load still on its way
   * included, and where this deletion fails it is deleted at the next start
   * before anything is read. Added again after that, it is kept again. */
  drop(computer: string): Promise<void>;
  /** Drops everything kept, and everything waiting to be, a read of the
   * store on its way included: rejects with why where the phone's database
   * refused, and the next start deletes what it missed before reading. From
   * the press, nothing is shown of the computers `away` (those the page
   * holds and isn't connected to now) until each answers again (`unshown`). */
  clear(away?: readonly string[]): Promise<void>;
  /** Whether the last Clear to end was refused by the phone's database:
   * said beside Clear until a later one ends. Heard with `subscribe`. */
  refused(): boolean;
  /** The computers nothing is shown of until they answer again: away at a
   * Clear's press. Their windows draw where they stand, as after a cold
   * start. The same list until it changes; heard with `subscribe`. */
  unshown(): readonly string[];
  /** `computer` answered in this run: what it shows is its own again. */
  answered(computer: string): void;
  /** Whether anything is kept or waiting to be, or may be: while the store
   * is read, and while a Clear isn't seen to end. Heard with `subscribe`. */
  any(): boolean;
  /** Heard as what is kept is read, dropped or cleared. */
  subscribe(listener: () => void): () => void;
}

/** A conversation read live, not written yet. */
interface Unwritten {
  readonly computer: string;
  readonly conversation: ConversationTarget;
  readonly owner: ConversationAddress;
  readonly journal: AgentJournal;
  readonly name: string;
  readonly at: number;
}

/** Each record's journal, the same one each time it is read. */
const journals = new WeakMap<KeptRecord, KeptJournal>();
const journalOf = (record: KeptRecord): KeptJournal => {
  const known = journals.get(record);
  if (known) return known;
  const journal = {
    owner: record.owner,
    name: record.name,
    at: record.at,
    entries: record.entries,
  };
  journals.set(record, journal);
  return journal;
};

const sameLocation = (a: WindowLocation, b: WindowLocation) =>
  a.view === b.view && JSON.stringify(a.params) === JSON.stringify(b.params);

/**
 * What the phone keeps of the conversations it draws live, over `store`,
 * at the time `now` gives. Writes go one at a time, in the order asked, and
 * `KEEP_AFTER_MS` after a change (`later`), or at once as the page hides.
 */
export function phoneKept(
  store: KeptStore,
  fence: FenceStore,
  now: () => number,
  later: (run: () => void, ms: number) => () => void,
  failed: (what: string, cause: unknown) => void,
): PhoneKept {
  let records = new Map<string, Held>();
  /** Whether `computer`'s conversations may be kept and shown: not while it
   * is dropped and its deletion isn't seen to end. */
  const allowed = (computer: string) => !fence.read().computers.includes(computer);
  /** `computer`'s deletion is seen to end: the next start needn't do it again. */
  const deleted = (computer: string) => {
    const now = fence.read();
    if (now.computers.includes(computer))
      fence.write({ ...now, computers: now.computers.filter((each) => each !== computer) });
  };
  const unwritten = new Map<string, Unwritten>();
  const places = new Map<string, Placed>();
  const listeners = new Set<() => void>();
  let loaded = false;
  /** Records changed in memory since the last write, besides what was read live. */
  const rewritten = new Set<string>();
  /** A Clear was asked and isn't seen to end. */
  let uncleared = false;
  /** Monotonic generation of Clear calls, so an in-flight load never clears a newer fence. */
  let clearGeneration = 0;
  /** The last Clear to end was refused. */
  let refused = false;
  /** The computers nothing is shown of until they answer again. */
  let unshown: readonly string[] = [];
  const any = () => !loaded || uncleared || records.size > 0 || unwritten.size > 0;
  /** Whether `record` may be read: of a computer not dropped, kept after
   * any Clear not seen to end. */
  const readable = (record: KeptRecord) => {
    const { before } = fence.read();
    return allowed(record.computer) && (before === undefined || record.at > before);
  };
  let waiting: (() => void) | undefined;
  /** The writes, one after another. */
  let lane: Promise<void> = Promise.resolve();
  const inLane = (what: string, run: () => Promise<void>) => {
    lane = lane.then(run).catch((cause: unknown) => failed(what, cause));
    return lane;
  };
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };

  const write = () =>
    inLane("keep the conversations it drew", async () => {
      waiting?.();
      waiting = undefined;
      if (!loaded || (unwritten.size === 0 && rewritten.size === 0)) return;
      const was = any();
      const next = new Map(records);
      for (const [key, each] of unwritten) {
        const place = places.get(key);
        const existing = next.get(key)?.record;
        const previous =
          existing &&
          targetKey(existing.conversation) === targetKey(each.conversation) &&
          JSON.stringify(existing.owner) === JSON.stringify(each.owner)
            ? new Map(existing.entries.map((entry) => [entry.id, entry]))
            : undefined;
        const record = recordOf({
          format: 1,
          computer: each.computer,
          conversation: each.conversation,
          owner: each.owner,
          name: each.name,
          at: each.at,
          ...(place ? { place } : {}),
          entries: newestPart(each.journal.entries, previous),
        });
        const held = record._tag === "Some" ? heldOf(record.value) : undefined;
        if (held) next.set(key, held);
        else next.delete(key);
      }
      unwritten.clear();
      const kept = bounded(next, now());
      const written = [...kept].filter(
        ([key, held]) => records.get(key) !== held || rewritten.has(key),
      );
      rewritten.clear();
      const removed = [...records.keys()].filter((key) => !kept.has(key));
      records = kept;
      if (any() !== was) tell();
      await store.change(
        written.map(([key, held]) => [key, held.text] as const),
        removed,
      );
    });

  /** Whether `record` is younger than its age now: one older is never read. */
  const young = (record: KeptRecord) => youngAt(record, now());
  /** The conversation each window drew last in this run, by its key. */
  const drawnIn = new Map<string, string>();
  /** Window `window` draws `key`'s conversation now: no other conversation
   * claims it, kept or about to be, in memory now and on the phone at the
   * next write, whether or not that one has anything to keep. */
  const unclaim = (window: string, key: string) => {
    for (const [other, place] of places)
      if (other !== key && place.window === window) places.delete(other);
    const claiming = [...records].filter(
      ([other, held]) => other !== key && held.record.place?.window === window,
    );
    if (claiming.length === 0) return;
    records = new Map(records);
    for (const [other, { record }] of claiming) {
      const { place: _place, ...rest } = record;
      const held = heldOf(rest);
      if (held) records.set(other, held);
      else records.delete(other);
      rewritten.add(other);
    }
    waiting ??= later(() => void write(), KEEP_AFTER_MS);
  };
  const of = (computer: string): KeptConversations => ({
    read: (conversation) => {
      const record = records.get(keyOf(computer, conversation))?.record;
      return record && young(record) ? journalOf(record) : undefined;
    },
    keep: (conversation, owner, journal, name) => {
      if (!opensOn(conversation) || !allowed(computer)) return;
      const was = any();
      const { before } = fence.read();
      unwritten.set(keyOf(computer, conversation), {
        computer,
        conversation,
        owner,
        journal,
        name,
        // Read after a Clear: never taken for what that Clear cleared.
        at: before === undefined ? now() : Math.max(now(), before + 1),
      });
      if (!was) tell();
      waiting ??= later(() => void write(), KEEP_AFTER_MS);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });

  return {
    load: () =>
      inLane("read the conversations it kept", async () => {
        const loadClearGen = clearGeneration;
        const fencedBeforeLoad = fence.read().computers;
        const all = await store.all();
        const read = new Map<string, Held>();
        for (const [key, raw] of all) {
          const record = parseRecord(raw);
          const held = record && heldOf(record, raw);
          if (held && key === keyOf(held.record.computer, held.record.conversation))
            read.set(key, held);
        }
        // A computer dropped meanwhile, or in a run whose deletion failed:
        // nothing of it is published, and it is deleted now.
        const fenced = [...read].filter(([, held]) => !readable(held.record));
        for (const [key] of fenced) read.delete(key);
        const kept = bounded(read, now());
        const removed = all.map(([key]) => key).filter((key) => !kept.has(key));
        if (removed.length) await store.change([], removed);
        // Re-check readability after awaiting IndexedDB so a concurrent drop() or
        // clear() that ran during load() is never undone by stale in-flight data.
        const fresh = new Map([...kept].filter(([, held]) => readable(held.record)));
        for (const computer of fencedBeforeLoad) deleted(computer);
        const { before: _cleared, ...rest } = fence.read();
        if (_cleared !== undefined && !uncleared && loadClearGen === clearGeneration)
          fence.write(rest);
        records = fresh;
        loaded = true;
        // Windows drawn while this was read draw what they drew then.
        for (const [window, key] of drawnIn) unclaim(window, key);
        tell();
        // Read live while this was read: written once it is.
        if (unwritten.size) waiting ??= later(() => void write(), KEEP_AFTER_MS);
      }),
    of,
    placed: (computer, conversation, window, location) => {
      const key = keyOf(computer, conversation);
      if (location) places.set(key, { window, location });
      else places.delete(key);
      drawnIn.set(window, key);
      unclaim(window, key);
    },
    inWindow: (computer, window, location) => {
      for (const { record } of records.values())
        if (
          record.computer === computer &&
          young(record) &&
          record.place?.window === window &&
          sameLocation(record.place.location, location)
        )
          return journalOf(record);
      return undefined;
    },
    flush: write,
    prune: () => {
      const old = [...records].filter(([, held]) => !young(held.record));
      if (old.length === 0) return lane;
      records = new Map([...records].filter(([, held]) => young(held.record)));
      tell();
      return inLane("drop what is past its age", () =>
        store.change(
          [],
          old.map(([key]) => key),
        ),
      );
    },
    computers: () => [...new Set([...records.values()].map((held) => held.record.computer))],
    drop: (computer) => {
      const held = fence.read();
      if (!held.computers.includes(computer))
        fence.write({ ...held, computers: [...held.computers, computer] });
      for (const [key, each] of unwritten) if (each.computer === computer) unwritten.delete(key);
      if ([...records.values()].some((held) => held.record.computer === computer)) {
        records = new Map([...records].filter(([, held]) => held.record.computer !== computer));
        tell();
      }
      // What the phone holds of it now, whatever was read of it so far.
      return inLane("drop a computer's conversations", async () => {
        const keys = (await store.keys()).filter((key) => computerOfKey(key) === computer);
        if (keys.length) await store.change([], keys);
        deleted(computer);
      });
    },
    clear: (away = []) => {
      clearGeneration += 1;
      unwritten.clear();
      records = new Map();
      uncleared = true;
      const more = away.filter((computer) => !unshown.includes(computer));
      if (more.length) unshown = [...unshown, ...more];
      fence.write({ ...fence.read(), before: now() });
      tell();
      let failed: { cause: unknown } | undefined;
      return inLane("clear the conversations it kept", async () => {
        try {
          await store.clear();
        } catch (cause) {
          failed = { cause };
          refused = true;
          tell();
          throw cause;
        }
        uncleared = false;
        refused = false;
        const { before: _cleared, ...rest } = fence.read();
        fence.write(rest);
        tell();
      }).then(() => {
        if (failed) throw failed.cause;
      });
    },
    refused: () => refused,
    unshown: () => unshown,
    answered: (computer) => {
      if (!unshown.includes(computer)) return;
      unshown = unshown.filter((each) => each !== computer);
      tell();
    },
    any,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

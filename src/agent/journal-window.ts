// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/orchestration-v2/threadHistoryPaging.ts
import type { Entry } from "../home/transcript.ts";
import type {
  ConversationAsks,
  ConversationRead,
  ConversationSnapshot,
  HeardTo,
  JournalWindow,
} from "../sdk/agent-controls.ts";
import type { AgentEntry } from "../sdk/agent-entries.ts";
import { keptWhateverAge } from "../sdk/agent-journal.ts";
import type { AgentState } from "../sdk/agent-state.ts";
import { MATTER_SERVER, MATTER_TOOLS } from "../sdk/matter-names.ts";
import { quarkCallTool } from "../sdk/quark-call.ts";
import { firstLine } from "../sdk/turn-answer.ts";
import type { MatterSnapshot } from "./conversation-news.ts";
import { asksOf, publicEntries, publicSnapshot, publicState } from "./public-agent.ts";

/** What a window of a journal holds at most: whole turns of the person's, or
 * the end of one that alone is longer. */
export const WINDOW = { turns: 10, bytes: 1_048_576 } as const;
type Policy = { readonly [Limit in keyof typeof WINDOW]: number };

/** Minimum wire savings before trimming a completed tool entry, so tiny calls
 * stay inline without triggering an extra round trip on click. */
const TRIM_MIN_SAVED_BYTES = 256;
/** Thoughts longer than this on ended turns send a one-line preview until expanded. */
const THOUGHT_TRIM_MIN_CHARS = 240;
const THOUGHT_PREVIEW_MAX_CHARS = 160;

const bytesOf = (entry: AgentEntry) => Buffer.byteLength(JSON.stringify(entry));
/** The person's message that starts a turn: one steered in or waiting doesn't. */
const startsTurn = (entry: AgentEntry) =>
  entry.kind === "message" &&
  entry.from.kind === "person" &&
  entry.delivery.state !== "queued" &&
  !("steered" in entry.delivery && entry.delivery.steered);
/** The records an entry reads under: its subagent's call, or the one it reports on. */
const namedBy = (entry: AgentEntry) => [
  ...("parent" in entry && entry.parent !== undefined ? [entry.parent] : []),
  ...(entry.kind === "message" && entry.report !== undefined ? [entry.report] : []),
];

/** Extracts `{ quark, operation }` from a `matter_quark_call` input JSON so
 * `servedTool` / `stepOf` / `picturesForAgent` still identify the quark tool
 * after trimming the rest of its arguments. */
function minimalQuarkCallInput(input: string | undefined): string | undefined {
  if (!input || quarkCallTool(input) === undefined) return undefined;
  try {
    const parsed = JSON.parse(input) as { quark: string; operation: string };
    return JSON.stringify({ quark: parsed.quark, operation: parsed.operation });
  } catch {
    return undefined;
  }
}

const NO_PARENTS: ReadonlySet<string> = new Set();

/** Projects one journal entry for initial window / earlier-page transfer.
 * Strips heavy payloads (`input`, `output`, `diffs`) from completed non-subagent
 * tool calls without cards/apps (also exempting `toolKind: "think"` and any call
 * referenced as another entry's `parent`, which the UI renders as a subagent),
 * and truncates long thoughts of ended turns to their first-line preview, while
 * preserving every field needed to render the collapsed UI (`locations`,
 * `inputChars`, `outputChars`, quark tool routing). */
export function trimForWindow(
  entry: AgentEntry,
  ended: ReadonlySet<string>,
  parents: ReadonlySet<string> = NO_PARENTS,
): { readonly entry: AgentEntry; readonly trimmed: boolean } {
  if (entry.kind === "thought") {
    if (
      entry.turn === null ||
      !ended.has(entry.turn) ||
      entry.text.length <= THOUGHT_TRIM_MIN_CHARS
    ) {
      return { entry, trimmed: false };
    }
    const preview = firstLine(entry.text).slice(0, THOUGHT_PREVIEW_MAX_CHARS);
    return { entry: { ...entry, text: preview }, trimmed: true };
  }
  if (
    entry.kind !== "tool" ||
    entry.status !== "completed" ||
    entry.subagent !== undefined ||
    entry.toolKind === "think" ||
    parents.has(entry.id) ||
    entry.card !== undefined ||
    entry.app !== undefined
  ) {
    return { entry, trimmed: false };
  }
  if (entry.input === undefined && entry.output === undefined && !entry.diffs?.length) {
    return { entry, trimmed: false };
  }
  const { input, output, diffs, locations, inputChars, outputChars, ...rest } = entry;
  const keptInput =
    entry.mcp?.server === MATTER_SERVER && entry.mcp.tool === MATTER_TOOLS.quarkCall
      ? minimalQuarkCallInput(input)
      : undefined;
  // Preserve diff paths in `locations` so collapsed file-change counts and titles stay exact.
  const mergedLocations = (() => {
    if (!diffs?.length) return locations;
    const seen = new Set((locations ?? []).map((loc) => loc.path));
    const extra = diffs.flatMap((diff) => {
      if (seen.has(diff.path)) return [];
      seen.add(diff.path);
      return [{ path: diff.path }];
    });
    return extra.length > 0 ? [...(locations ?? []), ...extra] : locations;
  })();
  const candidate: AgentEntry = {
    ...rest,
    ...(keptInput !== undefined ? { input: keptInput } : {}),
    ...(mergedLocations !== undefined ? { locations: mergedLocations } : {}),
    ...(inputChars !== undefined
      ? { inputChars }
      : input !== undefined
        ? { inputChars: input.length }
        : {}),
    ...(outputChars !== undefined
      ? { outputChars }
      : output !== undefined
        ? { outputChars: output.length }
        : {}),
  };
  if (bytesOf(entry) - bytesOf(candidate) < TRIM_MIN_SAVED_BYTES) {
    return { entry, trimmed: false };
  }
  return { entry: candidate, trimmed: true };
}

/**
 * The part of a whole journal a page reads: its end, or the part before the
 * place `before`, one record at least. The end brings, of what came before
 * it, what still waits or runs (`keptWhateverAge`), the start of a turn that
 * hasn't ended, and either brings the records its own read under; they count
 * toward the bytes, newest first, and one that doesn't fit comes with its page.
 */
export type TrimmedJournalWindow = Omit<JournalWindow, "seq" | "feed"> & {
  readonly trimmed?: readonly string[];
};

export function journalWindow(
  journal: readonly AgentEntry[],
  places: Readonly<Record<string, number>>,
  before?: number,
  policy: Policy = WINDOW,
): TrimmedJournalWindow {
  const placeOf = ({ id }: AgentEntry) => places[id] ?? Number.POSITIVE_INFINITY;
  const ended = new Set<string>();
  const parents = new Set<string>();
  for (const entry of journal) {
    if (entry.kind === "turn") ended.add(entry.id);
    if ("parent" in entry && entry.parent !== undefined) parents.add(entry.parent);
  }
  // Project and size entries lazily so long journals never serialize records outside the window.
  const projected = new Map<
    AgentEntry,
    { readonly entry: AgentEntry; readonly trimmed: boolean; readonly bytes: number }
  >();
  const project = (raw: AgentEntry) => {
    const cached = projected.get(raw);
    if (cached) return cached;
    const { entry, trimmed } = trimForWindow(raw, ended, parents);
    const computed = { entry, trimmed, bytes: bytesOf(entry) };
    projected.set(raw, computed);
    return computed;
  };
  const all = journal.filter((entry) => Number.isFinite(placeOf(entry)));
  const held = before === undefined ? all : all.filter((entry) => placeOf(entry) < before);
  // A record not written yet has no place: it is at the journal's end.
  const unwritten = before === undefined ? journal.slice(all.length) : [];
  let room = policy.bytes - unwritten.reduce((sum, entry) => sum + project(entry).bytes, 0);
  const kept = new Set<AgentEntry>();
  const keep = (entries: readonly AgentEntry[]) => {
    for (const entry of entries.toReversed()) {
      const size = kept.has(entry) ? Number.POSITIVE_INFINITY : project(entry).bytes;
      if (size > room) continue;
      kept.add(entry);
      room -= size;
    }
  };
  if (before === undefined) {
    keep(
      held.filter(
        (entry) => keptWhateverAge(entry) || (entry.kind === "start" && !ended.has(entry.turn)),
      ),
    );
  }
  let from = held.length;
  let turns = 0;
  for (let entry = held[from - 1]; entry; entry = held[from - 1]) {
    const size = kept.has(entry) ? 0 : project(entry).bytes;
    if ((turns >= policy.turns || size > room) && from < held.length) break;
    from -= 1;
    room -= size;
    if (startsTurn(entry)) turns += 1;
  }
  // Whole turns, unless one alone is longer than a window.
  if (turns > 0 && from > 0)
    for (let entry = held[from]; entry && !startsTurn(entry); entry = held[from]) {
      if (!kept.has(entry)) room += project(entry).bytes;
      from += 1;
    }
  const named = new Set(held.slice(from).flatMap(namedBy));
  const earlier = held.slice(0, from);
  keep(earlier.filter((entry) => named.has(entry.id)));
  const older = earlier.filter((entry) => kept.has(entry));
  const first = held[from];
  const rawEntries = [...older, ...held.slice(from), ...unwritten];
  const entries: AgentEntry[] = [];
  const trimmed: string[] = [];
  for (const raw of rawEntries) {
    const out = project(raw);
    entries.push(out.entry);
    if (out.trimmed) trimmed.push(out.entry.id);
  }
  return {
    entries,
    ...(first && from > 0 ? { start: placeOf(first) } : {}),
    older: Object.fromEntries(older.map((entry) => [entry.id, placeOf(entry)])),
    ...(earlier.some((entry) => entry.kind === "tool" && entry.subagent && !kept.has(entry))
      ? { subagents: true as const }
      : {}),
    ...(trimmed.length > 0 ? { trimmed } : {}),
  };
}

/** A conversation as a window reads it: its state, and its journal's end. */
export function windowOf(held: MatterSnapshot): ConversationSnapshot {
  const whole = publicSnapshot(held);
  const last = Object.values(held.places).reduce((most, place) => Math.max(most, place), -1);
  return { ...whole, feed: held.feed, last, ...journalWindow(whole.entries, held.places) };
}

/** The most bytes of records told as what a window missed. */
export const RESUME_BYTES = 1_048_576;

/** What of `journal` a window that heard `since` missed: one record for each
 * that changed, in order, so a message that moved comes before what came after
 * it. None where its numbers are another feed's, or it is too much: it reads
 * the conversation as anew. */
export function missedSince(
  journal: readonly AgentEntry[],
  held: Pick<MatterSnapshot, "feed" | "seq" | "places" | "told">,
  since: HeardTo,
) {
  if (since.feed !== held.feed || since.seq > held.seq) return undefined;
  const entries = journal.filter(
    ({ id }) => held.places[id] === undefined || (held.told[id] ?? 0) > since.seq,
  );
  const bytes = entries.reduce((sum, entry) => sum + bytesOf(entry), 0);
  if (bytes > RESUME_BYTES) return undefined;
  const places = Object.fromEntries(
    entries.flatMap(({ id }) => {
      const place = held.places[id];
      return place === undefined ? [] : [[id, place]];
    }),
  );
  return { seq: held.seq, feed: held.feed, entries, places };
}

/** A conversation's bounded read computed in the agent process so full
 * journals never cross the agent-to-server IPC boundary. */
export type WindowOrMissed = {
  readonly seq: number;
  readonly state: AgentState;
  readonly asks: ConversationAsks;
} & (
  | { readonly snapshot: ConversationSnapshot; readonly change?: never }
  | {
      readonly snapshot?: never;
      readonly change: Extract<ConversationRead, { ok: true; change: unknown }>["change"];
    }
);

/** Computes either the minimal missed delta since `since` (filtering raw
 * entries before mapping so warm switches do zero work on old entries) or a
 * trimmed cold window (`windowOf`). */
export function windowOrMissed(held: MatterSnapshot, since?: HeardTo): WindowOrMissed {
  const state = publicState(held.view, held.settled, held.engineChoice);
  const asks = asksOf(held.view);
  if (since && since.feed === held.feed && since.seq <= held.seq) {
    let rawMissed: Entry[] = held.entries.filter(
      ({ id }) => held.places[id] === undefined || (held.told[id] ?? 0) > since.seq,
    );
    if (held.view.queued.length > 0) {
      const written = new Set(held.entries.map((entry) => entry.id));
      const unwritten = held.view.queued.filter(
        (entry) =>
          !written.has(entry.id) &&
          (held.places[entry.id] === undefined || (held.told[entry.id] ?? 0) > since.seq),
      );
      if (unwritten.length > 0) rawMissed = [...rawMissed, ...unwritten];
    }
    const entries = publicEntries(rawMissed);
    const bytes = entries.reduce((sum, entry) => sum + bytesOf(entry), 0);
    if (bytes <= RESUME_BYTES) {
      const places = Object.fromEntries(
        entries.flatMap(({ id }) => {
          const place = held.places[id];
          return place === undefined ? [] : [[id, place]];
        }),
      );
      return {
        seq: held.seq,
        state,
        asks,
        change: {
          seq: held.seq,
          feed: held.feed,
          entries,
          places,
          ...(held.seq === since.seq ? {} : { state }),
        },
      };
    }
  }
  return { seq: held.seq, state, asks, snapshot: windowOf(held) };
}

/** One earlier page of `held`'s journal before `before`. */
export function earlierPage(held: MatterSnapshot, before: number): JournalWindow {
  const { seq, entries } = publicSnapshot(held);
  return { seq, feed: held.feed, ...journalWindow(entries, held.places, before) };
}

/** Full public entries matching `ids`, filtering raw entries before mapping. */
export function entriesById(held: MatterSnapshot, ids: readonly string[]): AgentEntry[] {
  const wanted = new Set(ids);
  if (wanted.size === 0) return [];
  let matched: Entry[] = held.entries.filter((entry) => wanted.has(entry.id));
  if (held.view.queued.length > 0) {
    const written = new Set(held.entries.map((entry) => entry.id));
    const queued = held.view.queued.filter(
      (entry) => !written.has(entry.id) && wanted.has(entry.id),
    );
    if (queued.length > 0) matched = [...matched, ...queued];
  }
  return publicEntries(matched);
}

import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import { loadSession, saveSession } from "../home/agent-sessions.ts";
import { type ConversationFiles, openJournal, saveEngine } from "../home/conversation-files.ts";
import { makeFolder } from "../home/file.ts";
import { inHomeFiles } from "../home/home-files.ts";
import { copyToolImage } from "../home/tool-images.ts";
import {
  type Entry,
  invalidEntry,
  TranscriptRecordInvalid,
  TranscriptWriteFailed,
  transcriptFile,
} from "../home/transcript.ts";
import type { ParentConversation } from "../sdk/conversations.ts";
import { problemText } from "../sdk/errors.ts";
import { ForkUnavailable } from "./conversation-failures.ts";
import { engineSpec } from "./engines.ts";
import type { TurnCheckpoint } from "./turns.ts";

/** What a fork takes of its parent's journal: everything up to and including
 * `turn`'s end, where its engine can cut, and nothing that was still on its
 * way then (waiting, sending, given back, refused), nor what came after. A
 * subagent's end a wait took (`carried`, with `ended`) stays: its row reads
 * there as in the parent. */
export function forkPrefix(
  entries: readonly Entry[],
  turn: string,
): { prefix: Entry[]; checkpoint: TurnCheckpoint } {
  const at = entries.findIndex((entry) => entry.kind === "turn" && entry.id === turn);
  const ended = entries[at];
  if (ended?.kind !== "turn" || ended.outcome !== "completed" || !ended.checkpoint)
    throw new ForkUnavailable({});
  const prefix = entries
    .slice(0, at + 1)
    .filter((entry) => {
      if (entry.kind !== "user" && entry.kind !== "matter") return true;
      // What reached a turn, or may have: anything else never did.
      return (
        entry.delivery.state === "accepted" ||
        entry.delivery.state === "unknown" ||
        (entry.kind === "matter" && entry.delivery.state === "carried" && entry.ended !== undefined)
      );
    })
    .map(withoutHelper);
  return { prefix, checkpoint: ended.checkpoint };
}

/** A helper's row as a fork keeps it: as it read then, ended, and with no
 * way to its conversation, which stays its parent's. */
function withoutHelper(entry: Entry): Entry {
  if (entry.kind !== "tool" || !entry.subagent?.helper) return entry;
  const { helper: _theirs, ...subagent } = entry.subagent;
  return {
    ...entry,
    subagent: {
      ...subagent,
      ...(subagent.state === "running" ? { state: "stopped" as const } : {}),
    },
  };
}

/** The last finished turn a fork can start from, for a side question. */
export function lastCheckpoint(entries: readonly Entry[]): string | undefined {
  return entries.findLast(
    (entry) => entry.kind === "turn" && entry.outcome === "completed" && entry.checkpoint,
  )?.id;
}

/**
 * Makes a fork's files: its journal, the parent's up to the turn with a line
 * at its top saying where it came from, the pictures those records name, its
 * engine, and a session file there that forks the parent's engine session at
 * the turn's checkpoint as it first opens, with the parent's choices and
 * mode (a read-only one's engine's read-only mode). Copies no waiting
 * message, approval or schedule. The parent's files are only read.
 */
export const makeFork = Effect.fn("Fork.make")(function* ({
  parent,
  turn,
  child,
  summary,
  readOnly,
}: {
  parent: {
    conversation: ParentConversation;
    title: string;
    files: ConversationFiles;
    entries: readonly Entry[];
    folder?: string;
  };
  turn: string;
  child: ConversationFiles;
  summary?: boolean;
  /** A side question's: kept by its engine's session alone, in the engine's
   * read-only mode. */
  readOnly?: boolean;
}) {
  const inHome = yield* inHomeFiles;
  const { prefix, checkpoint } = yield* Effect.sync(() => forkPrefix(parent.entries, turn)).pipe(
    Effect.catchDefect((error) =>
      error instanceof ForkUnavailable ? Effect.fail(error) : Effect.die(error),
    ),
  );
  const { engine } = checkpoint;
  yield* makeFolder(child.folder);
  const journal = yield* inHome(openJournal(child));
  if (journal.list().length > 0) throw new Error(`${child.folder} holds a conversation already`);
  const records: Entry[] = [
    {
      kind: "fork",
      id: randomUUID(),
      at: Date.now(),
      from: { conversation: parent.conversation, turn, title: parent.title },
      ...(summary ? { summary: true as const } : {}),
    },
    ...prefix,
  ];
  // Each checked as `put` checks it, before anything is written, letting the
  // other conversations of this process in along the way.
  for (const [at, entry] of records.entries()) {
    if (at % 256 === 0) yield* Effect.yieldNow;
    const problem = invalidEntry(entry);
    if (problem !== undefined) return yield* new TranscriptRecordInvalid({ report: problem });
  }
  for (const entry of prefix)
    if (entry.kind === "tool" && entry.images)
      for (const image of entry.images)
        yield* inHome(copyToolImage(parent.files.folder, child.folder, image));
  // Written whole, as `put` would have written it line by line, with one
  // flush of the file and its folder: the journal is there all at once or
  // not at all, after the pictures it names and before the session file.
  // The journal opened above is only asked whether it is empty, and dropped.
  const lines = function* () {
    for (const entry of records) yield `${JSON.stringify(entry)}\n`;
  };
  yield* transcriptFile(child.journal)
    .replace(lines())
    .pipe(
      Effect.mapError(({ cause }) => new TranscriptWriteFailed({ report: problemText(cause) })),
    );
  const { choices, mode, beforePlan, told, advertised } = yield* inHome(
    loadSession(parent.files.session(engine)),
  );
  yield* inHome(
    saveSession(child.session(engine), {
      choices,
      ...(readOnly ? { mode: engineSpec(engine).readOnlyMode } : mode ? { mode } : {}),
      ...(!readOnly && beforePlan ? { beforePlan } : {}),
      ...(told ? { told } : {}),
      ...(advertised ? { advertised } : {}),
      // It has the parent's conversation up to its turn: nothing to catch up on.
      seen: turn,
      origin: {
        kind: "fork",
        session: checkpoint.session,
        at: checkpoint.at,
        ...(parent.folder ? { folder: parent.folder } : {}),
        ...(readOnly ? { ephemeral: true as const } : {}),
        // New chat from a summary: it compacts before it takes any message.
        ...(summary ? { compactFirst: true as const } : {}),
      },
    }),
  );
  yield* inHome(saveEngine(child, engine));
  return { engine };
});

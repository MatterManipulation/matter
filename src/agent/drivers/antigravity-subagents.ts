// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/acp/AntigravityChildWork.ts
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { LAUNCH_TOOL } from "./antigravity-turns.ts";

/**
 * Whose a subagent's call is, and that a subagent ended: `agy` says neither
 * over ACP, only in its own records of the conversation, which Matter reads
 * and never writes. Read are the conversation's list of its subagents, its
 * inbox, and the inbox of a subagent on that list, nothing else of the
 * profile, and no link is followed. What is missing, or isn't in the shape
 * Matter knows, is no record: what it would have said isn't shown.
 */

/** Where `agy` keeps its conversations' records, in the person's home. */
export const agyBrain = (home: string) => join(home, ".gemini", "antigravity-cli", "brain");

/** A conversation's ID, which names a folder here: never a path. */
const ID = /^[A-Za-z0-9-]{1,64}$/;
/** The most of them a conversation's folder is read with, and the longest one. */
const MAX_FILES = 256;
const MAX_BYTES = 1024 * 1024;
const KILLED = "SUBAGENT_STATE_KILLED";

const Message = Schema.fromJsonString(
  Schema.Struct({
    sender: Schema.String,
    timestamp: Schema.String,
    content: Schema.optional(Schema.String),
    sourceMetadata: Schema.optional(
      Schema.Struct({
        tool: Schema.optional(
          Schema.Struct({
            toolCall: Schema.optional(Schema.Struct({ id: Schema.String, name: Schema.String })),
          }),
        ),
      }),
    ),
  }),
);
const Child = Schema.fromJsonString(Schema.Struct({ state: Schema.String }));

const read = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => "unreadable" as const }).pipe(
    Effect.orElseSucceed(() => undefined),
  );

/** The records of one kind a conversation keeps, by their files' names. */
const recordsIn = Effect.fn("Antigravity.recordsIn")(function* <T>(
  brain: string,
  conversation: string,
  kind: "messages" | "subagents",
  schema: Schema.Codec<T, string>,
) {
  if (!ID.test(conversation)) return [];
  const within = join(conversation, ".system_generated", kind);
  const folder = join(brain, within);
  const real = yield* read(() => realpath(brain));
  if (real === undefined || (yield* read(() => realpath(folder))) !== join(real, within)) return [];
  const names = (yield* read(() => readdir(folder))) ?? [];
  if (names.length > MAX_FILES) return [];
  const records: { readonly name: string; readonly record: T }[] = [];
  for (const name of names) {
    const info = yield* read(() => lstat(join(folder, name)));
    if (!info?.isFile() || info.size > MAX_BYTES) continue;
    const text = yield* read(() => readFile(join(folder, name), "utf8"));
    const record = Schema.decodeUnknownOption(schema)(text);
    if (Option.isSome(record))
      records.push({ name: name.replace(/\.json$/, ""), record: record.value });
  }
  return records;
});

/** `agy`'s ID of the call by which the conversation `root` launched its
 * subagent `child`, as the message that gave the child its task names it. */
export const launchOf = Effect.fn("Antigravity.launchOf")(function* (
  brain: string,
  root: string,
  child: string,
) {
  const children = yield* recordsIn(brain, root, "subagents", Child);
  if (!children.some(({ name }) => name === child)) return undefined;
  const tasks = yield* recordsIn(brain, child, "messages", Message);
  return tasks
    .filter(({ record }) => record.sender === root)
    .map(({ record }) => record.sourceMetadata?.tool?.toolCall)
    .find((call) => call?.name === LAUNCH_TOOL)?.id;
});

/** A subagent that reported to its conversation, `reports` times, the last
 * of them `report`, or that was killed. */
export interface ChildEnd {
  readonly child: string;
  readonly reports: number;
  readonly report?: string;
  readonly killed?: true;
}

/** The subagents of `root` that ended: one is done, or waits to be told
 * more, once its message is in the conversation's inbox. */
export const endsOf = Effect.fn("Antigravity.endsOf")(function* (brain: string, root: string) {
  const children = yield* recordsIn(brain, root, "subagents", Child);
  if (children.length === 0) return [];
  const inbox = (yield* recordsIn(brain, root, "messages", Message)).map(({ record }) => record);
  return children.flatMap(({ name: child, record }): ChildEnd[] => {
    const said = inbox
      .filter(({ sender }) => sender === child)
      .sort((one, two) => (one.timestamp < two.timestamp ? -1 : 1));
    const report = said.at(-1)?.content;
    const killed = record.state === KILLED;
    return said.length === 0 && !killed
      ? []
      : [
          {
            child,
            reports: said.length,
            ...(report ? { report } : {}),
            ...(killed ? { killed } : {}),
          },
        ];
  });
});

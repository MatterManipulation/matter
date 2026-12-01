import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { helperOriginSchema, helperToldSchema } from "../contract/computer-agents-schema.ts";
import { AgentEngine } from "../sdk/agents.ts";
import type { ComputerTree } from "../sdk/conversations.ts";
import { computerTreeSchema } from "../sdk/conversations-schema.ts";
import { missingFile } from "../sdk/files.ts";
import { checked, text } from "./file.ts";
import { HELPER_ACCESS } from "./helpers.ts";
import { HomeFiles } from "./home-files.ts";
import { deviceFolder, LINKED_FOLDER, treeFolder } from "./linked-folder.ts";

const access = Schema.Literals(HELPER_ACCESS);

/** What Y keeps of a tree another computer started: where it came from,
 * the name that computer's device had when it started it, the engine its
 * root runs on, the access the start asked and the bound X sent last (the
 * lesser of the two is what it runs in), which of X's reads that was, the
 * start's answer (the same start asked again answers it again), what its
 * starter was told and X hasn't taken yet, the last of it X took, its root's
 * row, and, once it was closed, when. */
const treeRecordSchema = Schema.Struct({
  origin: Schema.Struct({
    conversation: helperOriginSchema.fields.conversation,
    call: helperOriginSchema.fields.call,
    folder: helperOriginSchema.fields.folder,
  }),
  name: text(256),
  engine: AgentEngine,
  asked: Schema.optionalKey(access),
  bound: access,
  read: Schema.Struct({ run: Schema.Int, at: Schema.Int }),
  answer: Schema.Struct({ text: Schema.String, failed: Schema.Boolean }),
  told: Schema.Array(helperToldSchema),
  /** Its root's row as Helpers last wrote it, and whether its starter was
   * told the end that row says it reached: where it stands, after a restart
   * too, which no trimming of `told` changes. */
  root: Schema.optionalKey(
    Schema.Struct({
      description: Schema.String,
      runs: Schema.optionalKey(
        Schema.Struct({
          engine: AgentEngine,
          model: Schema.optionalKey(Schema.String),
          effort: Schema.optionalKey(Schema.String),
          access: Schema.optionalKey(Schema.String),
          next: Schema.optionalKey(Schema.String),
        }),
      ),
      summary: Schema.optionalKey(Schema.String),
      state: Schema.Literals(["running", "done", "failed", "stopped"]),
      waits: Schema.optionalKey(Schema.Literal(true)),
      startedAt: Schema.optionalKey(Schema.Number),
      endedAt: Schema.optionalKey(Schema.Number),
      report: Schema.optionalKey(Schema.String),
    }),
  ),
  endTold: Schema.optionalKey(Schema.Literal(true)),
  taken: Schema.optionalKey(Schema.String),
  /** When it was closed: X no longer names it, Unpair, or its end taken. */
  settled: Schema.optionalKey(Schema.Number),
});
export type TreeRecord = typeof treeRecordSchema.Type;

const recordFile = (home: string, tree: ComputerTree) => join(treeFolder(home, tree), "tree.json");

export const loadTree = Effect.fn("loadTree")(function* (home: string, tree: ComputerTree) {
  const file = yield* checked(() => recordFile(home, tree));
  return yield* HomeFiles.use((store) => store.readFile(file, treeRecordSchema));
});

export const saveTree = Effect.fn("saveTree")(function* (
  home: string,
  tree: ComputerTree,
  record: TreeRecord,
) {
  const file = yield* checked(() => recordFile(home, tree));
  yield* HomeFiles.use((store) => store.writeFile(file, treeRecordSchema, record));
});

/** Every tree a device's computer started here, by its folder: none when it
 * started none. A folder that isn't a tree's ID is not one. */
export const devicesTrees = Effect.fn("devicesTrees")(function* (home: string, device: string) {
  const folder = yield* checked(() => deviceFolder(home, device));
  const names = yield* Effect.tryPromise(() => readdir(folder)).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed([] as string[]),
    ),
    Effect.orDie,
  );
  return names.flatMap((name): ComputerTree[] =>
    Schema.is(computerTreeSchema.fields.tree)(name)
      ? [{ kind: "computer", device, tree: name }]
      : [],
  );
});

/** Every device that started a tree here. */
export const linkedDevices = Effect.fn("linkedDevices")(function* (home: string) {
  const names = yield* Effect.tryPromise(() => readdir(join(home, LINKED_FOLDER))).pipe(
    Effect.catchIf(
      (failure) => missingFile(failure.cause),
      () => Effect.succeed([] as string[]),
    ),
    Effect.orDie,
  );
  return names.filter((name) => Schema.is(computerTreeSchema.fields.device)(name));
});

/** A tree's files, gone: its record and every helper of it. */
export const removeTree = (home: string, tree: ComputerTree) =>
  Effect.flatMap(
    checked(() => treeFolder(home, tree)),
    (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
  );

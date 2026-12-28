import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HelperConversation, HelperTree } from "../sdk/conversations.ts";
import { helperIdSchema } from "../sdk/conversations-schema.ts";
import { helperCopySchema } from "../sdk/copies-schema.ts";
import { conversationFiles, loadEngine, matterConversation } from "./conversation-files.ts";
import { checked, STRICT, text } from "./file.ts";
import { HomeFiles } from "./home-files.ts";
import { treeFolder } from "./linked-folder.ts";
import { agentFiles } from "./quark-agents.ts";

/**
 * A helper's conversation: the files every conversation has
 * (`conversation-files.ts`) and its record, `helper.json`, in
 * `<its parent's folder>/helpers/<id>/`, so they go with their parent's.
 * Nothing lists a helper on its own: it is reached from its starter's row.
 */

/** The access a starter may ask its helper for, as the tool names it: `read`
 * changes nothing, the rest are the person's accesses, narrowest first. */
export const HELPER_ACCESS = ["read", "asks", "decides", "own"] as const;
export type HelperAccess = (typeof HELPER_ACCESS)[number];

/** What a helper's record keeps: its starter's row it is drawn in (the
 * record of the call that started it), the row's words, the access it
 * holds to under its tree's bound, the helper that started it, absent
 * when its tree's own agent did, the mode the person chose in its box,
 * absent until they do: its mode from then, whatever its bound, and the copy
 * it works in, its own or its starter's, absent in its tree's folder. A tree is
 * flat: a helper's helpers live beside it in its tree's `helpers/` folder. */
const helperRecordSchema = Schema.Struct({
  call: text(256),
  description: text(1_000),
  access: Schema.optionalKey(Schema.Literals(HELPER_ACCESS)),
  startedBy: Schema.optionalKey(helperIdSchema),
  chosenMode: Schema.optionalKey(text(128)),
  copy: Schema.optionalKey(helperCopySchema),
});
export type HelperRecord = typeof helperRecordSchema.Type;

/** The folder a parent's conversation keeps its files in. */
const parentFolder = (home: string, parent: HelperTree) =>
  parent.kind === "matter"
    ? matterConversation(home).folder
    : parent.kind === "computer"
      ? treeFolder(home, parent)
      : agentFiles(home, parent.installation, parent.key).folder;

export const helperFiles = (home: string, helper: HelperConversation) => {
  const files = conversationFiles(
    join(
      parentFolder(home, helper.parent),
      "helpers",
      Schema.decodeUnknownSync(helperIdSchema)(helper.helper, STRICT),
    ),
  );
  return { ...files, record: join(files.folder, "helper.json") };
};

export const loadHelper = Effect.fn("loadHelper")(function* (
  home: string,
  helper: HelperConversation,
) {
  const files = yield* checked(() => helperFiles(home, helper));
  return yield* HomeFiles.use((store) => store.readFile(files.record, helperRecordSchema));
});

/** The engine a helper runs on, its own, whatever its parent's is. */
export const loadHelperEngine = Effect.fn("loadHelperEngine")(function* (
  home: string,
  helper: HelperConversation,
) {
  return yield* loadEngine(yield* checked(() => helperFiles(home, helper)));
});

export const saveHelper = Effect.fn("saveHelper")(function* (
  home: string,
  helper: HelperConversation,
  record: HelperRecord,
) {
  const files = yield* checked(() => helperFiles(home, helper));
  yield* HomeFiles.use((store) => store.writeFile(files.record, helperRecordSchema, record));
});

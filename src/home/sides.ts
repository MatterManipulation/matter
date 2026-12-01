import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { conversationIdSchema } from "../sdk/conversations-schema.ts";
import { conversationFiles } from "./conversation-files.ts";
import { checked, removeFolder, STRICT } from "./file.ts";

/**
 * Matter's agent's side questions, each a conversation's files
 * (`conversation-files.ts`) in `<home>/agent/sides/<id>/`: disposable,
 * deleted as its panel closes, and any left by a crash as Matter's agent
 * starts. An ID is 32 hex digits, checked before it names a path.
 */

const sidesRoot = (home: string) => join(home, "agent", "sides");

export const sideFiles = (home: string, side: string) =>
  conversationFiles(
    join(sidesRoot(home), Schema.decodeUnknownSync(conversationIdSchema)(side, STRICT)),
  );

export const removeSide = (home: string, side: string) =>
  Effect.flatMap(
    checked(() => sideFiles(home, side)),
    (files) => removeFolder(files.folder),
  );
/** Every side question's files: none outlives the agent process that held it. */
export const removeSides = (home: string) => removeFolder(sidesRoot(home));

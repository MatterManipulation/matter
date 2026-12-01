import * as Schema from "effect/Schema";
import { ENGINE_SESSION_ID_LIMIT } from "./engine-session-id.ts";
import { APP_RESULT_LIMIT } from "./mcp-apps.ts";

const digestSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const serverIdentitySchema = Schema.Struct({
  digest: digestSchema,
  /** Where it is declared: the person's settings, a project's, a plugin. */
  declared: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(512)),
  /** How it is reached: its command's name, or its web origin. */
  reached: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(512)),
});
/** Which MCP server a name stands for: a digest of where the engine's
 * configuration declares it, the directory it runs in and how it is
 * reached, never its environment or headers, and the first and last as the
 * person reads them. */
export type ServerIdentity = typeof serverIdentitySchema.Type;

export const toolAppSchema = Schema.Struct({
  server: Schema.String.check(Schema.isMinCodePoints(1)).check(Schema.isMaxCodePoints(256)),
  digest: digestSchema,
  resource: Schema.String.check(Schema.isStartingWith("ui://")).check(
    Schema.isMaxCodePoints(2_048),
  ),
  session: Schema.String.check(Schema.isMinCodePoints(1)).check(
    Schema.isMaxCodePoints(ENGINE_SESSION_ID_LIMIT),
  ),
  result: Schema.optional(
    Schema.Json.check(
      Schema.makeFilter((result) => JSON.stringify(result).length <= APP_RESULT_LIMIT, {
        message: "App result over its cap",
      }),
    ),
  ),
});

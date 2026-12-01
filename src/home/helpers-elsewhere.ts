import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { helperIdSchema, sideFromSchema } from "../sdk/conversations-schema.ts";
import { COMPUTER_NAME_MAX } from "./computer.ts";
import { text } from "./file.ts";
import { HELPER_ACCESS } from "./helpers.ts";
import { HomeFiles } from "./home-files.ts";

/**
 * The helpers this computer's agents started on other computers and still
 * follow (`<home>/agent/helpers-elsewhere.json`): for each, the computer it
 * works on by ID and by the name its row shows, the conversation that
 * started it and the record of its row there, the access its start asked
 * for, whether Stop was asked of it, and whether its start has yet to be
 * answered (what it was isn't here: a start Matter's quit cut short is never
 * asked again). It says where the rows are and what this computer holds of
 * them that no row shows; the rows say the rest. A helper is written here
 * before its row, so it names every row open for a computer, and a follow
 * sent from it is never a partial list.
 * Who rests is that computer's last word: a helper it said settled, with
 * everything its starter was told delivered, goes from here (as one it no
 * longer keeps does), so the index names exactly the helpers followed: the
 * follow's list, Remove's count and whether a message must name one again
 * are each read from it. Missing, it is empty; unreadable, nothing is
 * followed.
 */
/** Who started it: a conversation of a tree here, or a helper in one;
 * never a tree another computer started here (one hop). */
const starterSchema = Schema.Union([
  ...sideFromSchema.members,
  Schema.Struct({ kind: Schema.Literal("helper"), parent: sideFromSchema, helper: helperIdSchema }),
]);

export const followedSchema = Schema.Struct({
  helper: helperIdSchema,
  computer: Schema.String.check(Schema.isUUID()),
  name: text(COMPUTER_NAME_MAX),
  /** The ID that computer knows this one by. */
  device: Schema.String.check(Schema.isUUID()),
  starter: starterSchema,
  call: text(256),
  access: Schema.optional(Schema.Literals(HELPER_ACCESS)),
  stop: Schema.optional(Schema.Literal(true)),
  /** Its start hasn't been answered. */
  unanswered: Schema.optionalKey(Schema.Literal(true)),
});
export type FollowedRecord = typeof followedSchema.Type;
const formatSchema = Schema.Struct({ helpers: Schema.Array(followedSchema) });

const pathOf = (home: string) => join(home, "agent", "helpers-elsewhere.json");

export const loadFollowed = Effect.fn("loadFollowed")(function* (home: string) {
  const read = yield* HomeFiles.use((files) => files.readFile(pathOf(home), formatSchema));
  return read?.helpers ?? [];
});

export const saveFollowed = Effect.fn("saveFollowed")(
  (home: string, helpers: readonly FollowedRecord[]) =>
    HomeFiles.use((files) => files.writeFile(pathOf(home), formatSchema, { helpers })),
);

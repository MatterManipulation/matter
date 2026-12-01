import * as Schema from "effect/Schema";
import { PERSON_LIMITS } from "./person.ts";
// Not in `person.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
/** Who the person told Matter they are, in Settings → You or by the name the
 * intro asked: each part absent until said. Agents in Matter hear it as
 * one line (`personLine`). */
export const personSchema = Schema.Struct({
  name: Schema.optional(Schema.Trim.check(Schema.isBetweenCodePoints(1, PERSON_LIMITS.name))),
  work: Schema.optional(Schema.Trim.check(Schema.isBetweenCodePoints(1, PERSON_LIMITS.work))),
  codes: Schema.optional(Schema.Boolean),
});
export type Person = typeof personSchema.Type;

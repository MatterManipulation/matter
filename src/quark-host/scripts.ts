import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Check, CheckTool } from "../home/schedules.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { Caller } from "./callers.ts";

/** What a check answers: a message for its agent, only when there is news,
 * and what its next run starts from. */
export const foundSchema = Schema.Struct({
  wake: Schema.optionalKey(
    Schema.String.check(
      Schema.isMaxCodePoints(8_000),
      Schema.makeFilter((wake) => wake.trim() !== "", { message: "wake says what it found" }),
    ),
  ),
  remember: Schema.optionalKey(Schema.Json),
});
export type Found = typeof foundSchema.Type;

/**
 * Scripts agents write over quarks' read-only tools, run in Matter's own
 * engine (`runScript`): once, for an agent that asks, or again and again as
 * a check, with no agent at work. Every call goes through the one gate as
 * the agent whose script it is, and asks the person nothing (`scriptsLayer`).
 */
export class Scripts extends Context.Service<
  Scripts,
  {
    /** Runs `script` once for `caller` and answers what it returns. */
    readonly run: (
      script: string,
      last: JsonValue,
      caller: Caller,
    ) => Effect.Effect<JsonValue | undefined, CodedFailure>;
    /** The tools of these names as `caller` reaches them now, for a check to
     * be set with: each there and read-only. */
    readonly tools: (
      names: readonly string[],
      caller: Caller,
    ) => Effect.Effect<CheckTool[], CodedFailure>;
    /** One run of a check, refused once a tool it uses isn't as it was. */
    readonly check: (check: Check, caller: Caller) => Effect.Effect<Found, CodedFailure>;
  }
>()("@matter/Scripts") {}

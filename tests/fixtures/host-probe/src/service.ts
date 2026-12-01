import { CodedError, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

export class Broken extends CodedError<Broken>()("PROBE_BROKEN", {
  message: "That one is broken.",
}) {}

export const Probe = defineService("probe", {
  state: Schema.Struct({
    count: Schema.Finite,
    entered: Schema.Finite,
    left: Schema.Finite,
    outside: Schema.String,
    second: Schema.String,
  }),
  askSecond: {},
  stopOutside: {},
  /** Asks the person, then counts one. */
  confirmThenCount: { output: Schema.Finite, permission: "count" },
  /** Runs until `open` is in its data folder, whatever its caller does. */
  stubborn: {},
  /** Whether an effect its host made and one it makes are of one Effect. */
  oneEffect: { output: Schema.Boolean },
  /** For this run only: a list as long as `fill` made it. */
  list: Schema.Struct({
    items: Schema.Array(Schema.Struct({ id: Schema.String, count: Schema.Finite })),
  }),
  /** Makes the list `n` items long, each counting 0. */
  fill: { input: { n: Schema.Finite } },
  /** Counts one more on the item at `index`. */
  bump: { input: { index: Schema.Finite } },
  /** Answers -1, though it declares a number over 0: a bug of its own. */
  positive: { output: Schema.Finite.check(Schema.isGreaterThan(0)) },
  /** The day `days` after the epoch: an input and an answer whose JSON forms
   * aren't their types (a string, an ISO date). */
  later: { input: { days: Schema.FiniteFromString }, output: Schema.Date },
  /** Per `id`, while a window reads it, with how many `watched` had opened
   * as it opened; its work fails for `broken`. */
  watched: {
    input: { id: Schema.String },
    state: Schema.Struct({ id: Schema.String, generation: Schema.Finite }),
    errors: [Broken],
  },
  /** The ids `watched` is open for now, each as often as it was opened. */
  opened: Schema.Struct({ ids: Schema.Array(Schema.String) }),
  /** How often `watched` has opened and closed, and the most open at once. */
  tally: Schema.Struct({
    opens: Schema.Finite,
    closes: Schema.Finite,
    alive: Schema.Finite,
    peak: Schema.Finite,
  }),
});

/** A service of live state alone, with no method. */
export const Notes = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Schema.String) }),
});

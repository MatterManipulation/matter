import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { DriverSession } from "../src/agent/drivers/engine.ts";

/** Sets each value of each option `session` offers, as a quark's
 * `setOption` could set them in turn: an option a value set brings (a
 * model's efforts) is set next. Answers how many it set, so a test knows the
 * engine offered some. */
export const setEveryChoice = Effect.fn("setEveryChoice")(function* (
  session: Pick<DriverSession, "catalogue" | "setOption">,
) {
  const done = new Set<string>();
  let set = 0;
  for (;;) {
    const option = (yield* session.catalogue).options.find((each) => !done.has(each.id));
    if (!option) return set;
    done.add(option.id);
    for (const { value } of option.values) {
      yield* session.setOption({ id: option.id, value });
      set += 1;
    }
  }
});

/** Each mode the session offers asked for as an option under `ids`: what a
 * quark would try to change an agent's access with. Answers how each went:
 * its refusal's code, or `set`. */
export const accessAsOption = Effect.fn("accessAsOption")(function* (
  session: Pick<DriverSession, "catalogue" | "setOption">,
  ids: readonly string[],
) {
  const { modes } = yield* session.catalogue;
  const outcomes: string[] = [];
  for (const id of ids)
    for (const mode of modes) {
      const result = yield* Effect.result(session.setOption({ id, value: mode.id }));
      outcomes.push(Result.isFailure(result) ? result.failure._tag : "set");
    }
  return outcomes;
});

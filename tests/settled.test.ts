import { expect, it } from "@effect/vitest";
import { CodedError } from "@matter/sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { pollerOf } from "../src/quark-host/poller.ts";
import { expectedFailure } from "../src/quark-host/settled.ts";

class Unreachable extends CodedError<Unreachable>()("UNREACHABLE", {
  fields: { site: Schema.String, cause: Schema.Defect() },
  message: ({ site }) => `${site} didn't answer.`,
}) {}
class Full extends CodedError<Full>()("FULL", { message: "Full." }) {}

it.effect("a checkNow failure with a cause is logged once at its handler's edge", () => {
  const logged: Cause.Cause<unknown>[] = [];
  return Effect.gen(function* () {
    const wrapped = new Error("The connection broke.");
    const failure = new Unreachable({ site: "a.example", cause: wrapped });
    const seen = yield* SubscriptionRef.make(false);
    const checkNow = yield* pollerOf(seen).every("1 minute", Effect.fail(failure), undefined);
    const exit = yield* Effect.exit(checkNow);
    if (Exit.isSuccess(exit)) throw new Error("The check succeeded");
    expect(yield* expectedFailure(exit.cause, "site.check")).toEqual({
      code: "UNREACHABLE",
      message: "a.example didn't answer.",
      detail: { site: "a.example" },
    });
    expect(logged).toEqual([Cause.fail(wrapped)]);
  }).pipe(
    Effect.scoped,
    Effect.provide(Logger.layer([Logger.make(({ cause }) => void logged.push(cause))])),
  );
});

/** What a quark's work answers for `cause`, and what it wrote to the log. */
const settled = (cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const logged: string[] = [];
    const answered = yield* expectedFailure(cause, "site.check").pipe(
      Effect.provide(
        Logger.layer([
          Logger.make(({ message, cause }) => {
            logged.push(`${[message].flat().join(" ")} ${Cause.pretty(cause)}`);
          }),
        ]),
      ),
    );
    return { answered, logged };
  });

it.effect("what a declared failure wrapped is in the quark's log, and never in its answer", () =>
  Effect.gen(function* () {
    const wrapped = new Error("ECONNRESET at 10.0.0.7");
    const { answered, logged } = yield* settled(
      Cause.fail(new Unreachable({ site: "a.example", cause: wrapped })),
    );
    expect(answered).toEqual({
      code: "UNREACHABLE",
      message: "a.example didn't answer.",
      detail: { site: "a.example" },
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("site.check");
    expect(logged[0]).toContain("UNREACHABLE");
    expect(logged[0]).toContain("ECONNRESET at 10.0.0.7");
    // One that wrapped nothing has nothing to log.
    expect(yield* settled(Cause.fail(new Full()))).toEqual({
      answered: { code: "FULL", message: "Full." },
      logged: [],
    });
  }),
);

it.effect("a defect beside a declared failure is a bug, and work only stopped says so", () =>
  Effect.gen(function* () {
    const both = Cause.combine(Cause.fail(new Full()), Cause.die(new Error("a bug")));
    expect((yield* settled(both)).answered).toBeUndefined();
    expect((yield* settled(Cause.interrupt(1))).answered).toMatchObject({ code: "ABORTED" });
  }),
);

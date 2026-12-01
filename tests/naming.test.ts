// `Generate.nameFor`: the one way a quark has a thing named by the person's
// Quick answers model, over a recorded answer.
import { expect, it } from "@effect/vitest";
import { GenerateUnavailable, NAME_MAX } from "@matter/sdk";
import { Generate } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/** What the model was asked, and a Generate that answers `answer`. */
const answering = (answer: Effect.Effect<unknown, GenerateUnavailable>) => {
  const asked: { prompt: string; purpose: string; output: unknown }[] = [];
  const layer = Layer.succeed(Generate, {
    run: (request) =>
      Effect.andThen(
        Effect.sync(() => void asked.push(request)),
        answer,
      ),
  });
  return { asked, layer };
};

const thread = { kind: "thread", from: "Fix the login loop on Safari", purpose: "Name the thread" };

it.effect("asks once, with the kind, the words and the purpose, and answers the name", () => {
  const { asked, layer } = answering(Effect.succeed({ name: "Fix the Safari login loop" }));
  return Effect.gen(function* () {
    expect(yield* Generate.nameFor(thread)).toBe("Fix the Safari login loop");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.purpose).toBe("Name the thread");
    expect(asked[0]?.prompt).toContain("Name a thread");
    expect(asked[0]?.prompt).toContain("Fix the login loop on Safari");
    // One shape for every quark: a name.
    expect(
      Schema.decodeUnknownSync(asked[0]?.output as Schema.Codec<unknown>)({ name: "x" }),
    ).toEqual({
      name: "x",
    });
  }).pipe(Effect.provide(layer));
});

it.effect("keeps plain words: no quotes, marks, full stop or second line", () =>
  Effect.gen(function* () {
    const named = (name: string) =>
      Generate.nameFor(thread).pipe(Effect.provide(answering(Effect.succeed({ name })).layer));
    expect(yield* named('"Fix the login loop."')).toBe("Fix the login loop");
    expect(yield* named("**Login loop fix**")).toBe("Login loop fix");
    expect(yield* named("Add `total(items)`")).toBe("Add total(items)");
    expect(yield* named("“Bucle de inicio de sesión”")).toBe("Bucle de inicio de sesión");
    expect(yield* named("\n  Login   loop \nBecause the redirect")).toBe("Login loop");
    expect(yield* named("Fix the loop…")).toBe("Fix the loop…");
  }),
);

it.effect("bounds a name at NAME_MAX code points, at a word where one ends", () =>
  Effect.gen(function* () {
    const long = "Make the login page remember where the person was going before the redirect";
    const named = yield* Generate.nameFor(thread).pipe(
      Effect.provide(answering(Effect.succeed({ name: long })).layer),
    );
    expect(NAME_MAX).toBe(64);
    expect([...named].length).toBeLessThanOrEqual(NAME_MAX);
    expect(long.startsWith(named)).toBe(true);
    expect(long[named.length]).toBe(" ");
    const unbroken = "名".repeat(80);
    const cut = yield* Generate.nameFor(thread).pipe(
      Effect.provide(answering(Effect.succeed({ name: unbroken })).layer),
    );
    expect(cut).toBe("名".repeat(NAME_MAX));
  }),
);

it.effect("an answer with no name in it fails coded, as an unusable answer", () =>
  Effect.gen(function* () {
    const failure = yield* Generate.nameFor(thread).pipe(
      Effect.provide(answering(Effect.succeed({ name: ' "." ' })).layer),
      Effect.flip,
    );
    expect(failure._tag).toBe("GENERATE_UNREADABLE");
  }),
);

it.effect("a failure to answer stays the model's own coded failure", () =>
  Effect.gen(function* () {
    const failure = yield* Generate.nameFor(thread).pipe(
      Effect.provide(
        answering(Effect.fail(new GenerateUnavailable({ reason: "signed-out" }))).layer,
      ),
      Effect.flip,
    );
    expect(failure._tag).toBe("GENERATE_UNAVAILABLE");
    expect(failure.message).toBe("No agent can give a quick answer right now.");
  }),
);

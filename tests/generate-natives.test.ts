import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { makeWorld, type Native, nativesOf } from "../src/quark-host/quark-natives.ts";
import { Generate } from "../src/sdk/backend/services.ts";
import { GenerateLimited, GenerateUnavailable } from "../src/sdk/failures.ts";

/** A quark's `Generate.run` over a main that refuses with `failure`. */
const refused = (failure: Record<string, unknown>) =>
  Effect.gen(function* () {
    const native = { Generate: () => Effect.fail(failure) } as unknown as Native;
    const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
    return yield* Generate.run({ prompt: "Name it", output: Schema.String, purpose: "Title" }).pipe(
      Effect.provide(nativesOf(native, world)),
      Effect.exit,
    );
  });

it.effect("a declared failure reaches the quark as its own class, with main's fields", () =>
  Effect.gen(function* () {
    const exit = yield* refused({
      code: "GENERATE_LIMITED",
      message: "The quick answer reached the account's usage limit.",
      detail: { resetsAt: 42 },
    });
    const failure = yield* Effect.flip(exit);
    expect(failure).toBeInstanceOf(GenerateLimited);
    expect(failure).toMatchObject({ resetsAt: 42 });
  }),
);

it.effect("a refusal Generate doesn't declare is no agent being able to answer", () =>
  Effect.gen(function* () {
    const exit = yield* refused({
      code: "AGENT_NOT_RUNNING",
      message: "Matter's agent isn't running",
    });
    const failure = yield* Effect.flip(exit);
    expect(failure).toBeInstanceOf(GenerateUnavailable);
    expect(failure).toMatchObject({ reason: "failed" });
  }),
);

it.effect("a failure with no code stays main's bug, never one of Generate's own", () =>
  Effect.gen(function* () {
    const exit = yield* refused({ message: "entries is undefined" });
    expect(Exit.hasDies(exit)).toBe(true);
  }),
);

it.effect(
  "a request past its bounds is refused before it is sent: prompt and purpose by code points, the JSON Schema by UTF-8 bytes",
  () =>
    Effect.gen(function* () {
      const sent: unknown[] = [];
      const native = {
        Generate: (request: unknown) =>
          Effect.sync(() => {
            sent.push(request);
            return { value: "Title" };
          }),
      } as unknown as Native;
      const world = yield* makeWorld({ grants: {}, seen: false, connections: {} });
      const run = (request: Parameters<typeof Generate.run>[0]) =>
        Generate.run(request).pipe(Effect.provide(nativesOf(native, world)));
      const fits = { prompt: "😀".repeat(32_000), output: Schema.String, purpose: "é".repeat(200) };
      expect(yield* run(fits)).toBe("Title");
      expect(sent).toHaveLength(1);
      for (const large of [
        { ...fits, prompt: "a".repeat(32_001) },
        { ...fits, purpose: "a".repeat(201) },
        { ...fits, output: Schema.String.annotate({ description: "😀".repeat(4096) }) },
      ])
        expect((yield* Effect.flip(run(large))).code).toBe("GENERATE_TOO_LARGE");
      expect(sent).toHaveLength(1);
    }),
);

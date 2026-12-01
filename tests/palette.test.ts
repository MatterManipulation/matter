import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { test } from "vitest";
import { JsonCheck } from "../src/quark-host/json-check.ts";
import { paletteProblem } from "../src/quark-host/run-events.ts";
import type { QuarkManifest } from "../src/sdk/contracts.ts";
import type { PaletteChange, PaletteEntry } from "../src/sdk/palette.ts";
import { Palettes } from "../src/server/palette.ts";

const session = (id: string, title = `Session ${id}`): PaletteEntry => ({
  id,
  title,
  kind: "Session",
  target: { kind: "place", view: "session", params: { id } },
});
const refresh: PaletteEntry = {
  id: "refresh",
  title: "Refresh all",
  kind: "Action",
  target: { kind: "operation", operation: "refresh", input: { all: true } },
};

const manifest = {
  id: "code",
  title: "Code",
  views: {
    session: {
      title: "Session",
      params: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
  operations: [
    {
      name: "matter_code_refresh",
      member: "refresh",
      title: "Refresh",
      inputSchema: {
        type: "object",
        properties: { all: { type: "boolean" } },
        additionalProperties: false,
      },
    },
  ],
} as unknown as QuarkManifest;

test("palette operations use the exact declared member of a two-word tool", () => {
  const multiword = {
    ...manifest,
    operations: manifest.operations.map((operation) => ({
      ...operation,
      name: "matter_code_refresh_all",
      member: "refreshAll",
    })),
  };
  const entry = (operation: string): PaletteEntry => ({
    ...refresh,
    target: { kind: "operation", operation, input: { all: true } },
  });
  expect(paletteProblem(multiword, [entry("refreshAll")], new JsonCheck())).toBeUndefined();
  expect(paletteProblem(multiword, [entry("refresh_all")], new JsonCheck())).toMatch(/no tool/);
});

test("an index fits the running package only when every place and operation is its own, with params and input that fit", () => {
  const inputs = new JsonCheck();
  expect(paletteProblem(manifest, [session("a"), refresh], inputs)).toBeUndefined();
  expect(
    paletteProblem(
      manifest,
      [{ ...session("a"), target: { kind: "place", view: "nowhere" } }],
      inputs,
    ),
  ).toMatch(/nowhere/);
  expect(
    paletteProblem(
      manifest,
      [{ ...session("a"), target: { kind: "place", view: "session", params: { id: 3 } } }],
      inputs,
    ),
  ).toMatch(/params/);
  // Its own full search: a view that takes the query as a text param.
  expect(paletteProblem(manifest, [], inputs, { view: "session", param: "id" })).toBeUndefined();
  expect(paletteProblem(manifest, [], inputs, { view: "nowhere", param: "q" })).toMatch(/nowhere/);
  expect(paletteProblem(manifest, [], inputs, { view: "session", param: "q" })).toMatch(/query/);
  // A name every object has is no view of the quark's.
  expect(
    paletteProblem(
      manifest,
      [{ ...session("a"), target: { kind: "place", view: "constructor" } }],
      inputs,
    ),
  ).toMatch(/constructor/);
  expect(
    paletteProblem(
      manifest,
      [{ ...refresh, target: { kind: "operation", operation: "delete_everything" } }],
      inputs,
    ),
  ).toMatch(/delete_everything/);
  expect(
    paletteProblem(
      manifest,
      [
        {
          ...refresh,
          target: { kind: "operation", operation: "refresh", input: { all: "yes" } },
        },
      ],
      inputs,
    ),
  ).toMatch(/input/);
  // An action is checked as its entry is.
  expect(
    paletteProblem(
      manifest,
      [
        {
          ...session("a"),
          actions: [{ id: "x", title: "Gone", target: { kind: "place", view: "gone" } }],
        },
      ],
      inputs,
    ),
  ).toMatch(/Gone/);
});

const code = { id: "code", installation: "i1", revision: "r1" };

/** Main's palette for `body`, which hears what the window would. */
const onPalettes = <A, E>(
  body: (palettes: Palettes["Service"], heard: PaletteChange[]) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const palettes = yield* Palettes;
    const heard: PaletteChange[] = [];
    yield* palettes.changed((change) => heard.push(change));
    return yield* body(palettes, heard);
  }).pipe(Effect.scoped, Effect.provide(Palettes.layer));

const codeOf = <A>(operation: Effect.Effect<A, { readonly code: string }>) =>
  Effect.match(operation, { onFailure: (failure) => failure.code, onSuccess: () => "none" });
/** Its quark runs now, as main's state has it. */
const runs = (installation: string) => installation === code.installation;
const stopped = () => false;

it.effect(
  "the store stamps each publish with its run, runs only what its own index names, and refuses a stale run",
  () =>
    onPalettes((palettes) =>
      Effect.gen(function* () {
        yield* palettes.published(code, 7, [
          session("a"),
          { ...session("b"), actions: [{ id: "go", title: "Refresh", target: refresh.target }] },
          refresh,
        ]);
        const [first] = yield* palettes.snapshot;
        expect(first).toMatchObject({ quark: "code", installation: "i1", revision: "r1" });
        const generation = first?.generation ?? -1;
        expect(
          yield* palettes.operation({ quark: "code", generation, entry: "refresh" }, runs),
        ).toEqual({
          installation: "i1",
          // What it runs goes to the run that published the index, and no other.
          run: 7,
          target: refresh.target,
        });
        expect(
          (yield* palettes.operation({ quark: "code", generation, entry: "b", action: "go" }, runs))
            .target,
        ).toEqual(refresh.target);
        // A place is the window's to open.
        expect(
          yield* codeOf(palettes.operation({ quark: "code", generation, entry: "a" }, runs)),
        ).toBe("INVALID_INPUT");
        expect(
          yield* codeOf(palettes.operation({ quark: "code", generation, entry: "missing" }, runs)),
        ).toBe("PALETTE_STALE");
        yield* palettes.published(code, 7, [refresh]);
        expect(
          yield* codeOf(palettes.operation({ quark: "code", generation, entry: "refresh" }, runs)),
        ).toBe("PALETTE_STALE");
      }),
    ),
);

it.effect(
  "the window hears one index a beat, the latest, and an index goes with its quark's installation or revision",
  () =>
    onPalettes((palettes, heard) =>
      Effect.gen(function* () {
        yield* palettes.published(code, 7, [session("a")]);
        yield* palettes.published(code, 7, [session("a"), session("b")]);
        expect(heard).toEqual([]);
        yield* TestClock.adjust("100 millis");
        expect(heard).toHaveLength(1);
        expect(heard[0]).toMatchObject({ quark: "code", entries: [{ id: "a" }, { id: "b" }] });

        // Its quark not running: the entries are kept, and nothing they name runs.
        const generation = (yield* palettes.snapshot)[0]?.generation ?? -1;
        expect(
          yield* codeOf(
            palettes.operation({ quark: "code", generation, entry: "refresh" }, stopped),
          ),
        ).toBe("PALETTE_STALE");
        yield* palettes.published(code, 7, [refresh]);
        const next = { quark: "code", generation: generation + 1, entry: "refresh" };
        expect(yield* codeOf(palettes.operation(next, stopped))).toBe("QUARK_NOT_RUNNING");
        // Running again, it runs.
        expect((yield* palettes.operation(next, runs)).installation).toBe("i1");

        // Another revision installed: what the one before published goes.
        yield* palettes.follow([{ ...code, revision: "r2" }]);
        yield* TestClock.adjust("100 millis");
        expect(heard.at(-1)).toEqual({ quark: "code", gone: true });
        expect(yield* palettes.snapshot).toEqual([]);
        // Its search route goes with the index it came with.
        yield* palettes.published(code, 7, [session("a")], { view: "session", param: "id" });
        expect((yield* palettes.snapshot)[0]?.search).toEqual({ view: "session", param: "id" });
      }),
    ),
);

import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { afterAll, beforeAll } from "vitest";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import Holder from "./fixtures/gluon-holder/src/index.ts";
import { Hold } from "./fixtures/gluon-holder/src/service.ts";
import Namer from "./fixtures/gluon-namer/src/index.ts";
import { Name } from "./fixtures/gluon-namer/src/service.ts";
import { shelf } from "./fixtures/gluon-provider/public/shelf.ts";

/** The fixtures as built packages, built once for the file without their
 * diagnostics: main's routing between two quarks is under test. */
let builtRoot = "";
const at = (name: string) => join(builtRoot, name);

beforeAll(async () => {
  builtRoot = await realpath(await mkdtemp(join(tmpdir(), "matter-gluon-ref-")));
  for (const name of ["gluon-provider", "gluon-holder", "gluon-namer"])
    await Effect.runPromise(
      buildQuarkPackage({
        directory: resolve("tests/fixtures", name),
        output: join(builtRoot, name),
        typeCheck: false,
      }),
    );
});

afterAll(async () => {
  if (builtRoot)
    await Effect.runPromise(
      removeTree(builtRoot).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
});

/** The shelf a test of its consumer stands in for. */
const shelfStandIn = Layer.succeed(shelf.v1, {
  put: ({ name }) => Effect.succeed({ id: name }),
  availability: Stream.empty,
});

const held = (installation: unknown, id: string): GluonRef => ({
  quark: { id: "gluon-provider", installation: installation as string, title: "Shelf" },
  kind: "shelf-item",
  id,
  title: `Item ${id}`,
});

it.live(
  "a quark holds an item its provider made: Matter stamps whose it is, as its owner describes it now",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: at("gluon-holder"),
        providers: [at("gluon-provider")],
      });
      const ref = yield* quark.call(Hold.put, { name: "jar" });
      expect(ref).toEqual(held(ref.quark.installation, "item-jar"));
      expect(ref.quark.installation).toMatch(/\S/);
      // Another kind than its provider offers is refused, naming those it does.
      expect(yield* Effect.flip(quark.call(Hold.hold, { kind: "note", id: "x" }))).toMatchObject({
        code: "GLUON_KIND_UNKNOWN",
        message: "This quark doesn't offer that kind of gluon.",
        agentGuidance: expect.stringContaining("shelf-item"),
      });
      // An item its owner says is gone is refused.
      expect(
        yield* Effect.flip(quark.call(Hold.hold, { kind: "shelf-item", id: "gone-1" })),
      ).toMatchObject({ code: "GLUON_GONE" });
      // A provider it doesn't use is refused, whatever its code says.
      expect(yield* quark.call(Hold.stray, { id: "x" })).toContain(
        "Undeclared dependency interface: contract-provider",
      );
    }),
);

it.effect("a test holds an item of a provider it stands in for, as Matter would answer it", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(Holder, {
      provide: shelfStandIn,
      gluons: {
        "gluon-provider": {
          title: "Shelf",
          kinds: {
            "shelf-item": (id) =>
              id.startsWith("gone") ? { gone: true } : { title: `Item ${id}` },
          },
        },
      },
    });
    const ref = yield* quark.call(Hold.put, { name: "item-jar" });
    expect(ref).toEqual(held(ref.quark.installation, "item-jar"));
    expect(ref.quark.installation).toMatch(/\S/);
    expect(yield* Effect.flip(quark.call(Hold.hold, { kind: "note", id: "x" }))).toMatchObject({
      code: "GLUON_KIND_UNKNOWN",
      message: "This quark doesn't offer that kind of gluon.",
      agentGuidance: expect.stringContaining("shelf-item"),
    });
    expect(
      yield* Effect.flip(quark.call(Hold.hold, { kind: "shelf-item", id: "gone-1" })),
    ).toMatchObject({ code: "GLUON_GONE" });
    expect(yield* quark.call(Hold.stray, { id: "x" })).toContain(
      "Undeclared dependency interface: contract-provider",
    );
  }),
);

it.live(
  "an agent's call holds an item it names of a quark the holder uses no contract of, and nothing else does",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: at("gluon-namer"),
        providers: [at("gluon-provider")],
      });
      const item = { quark: "gluon-provider", kind: "shelf-item", id: "item-jar" };
      const ref = yield* quark.agent.call(Name.hold, item);
      expect(ref).toEqual(held(ref.quark.installation, "item-jar"));
      // The person's own press in the window names nothing for an agent.
      expect(yield* Effect.flip(quark.call(Name.hold, item))).toMatchObject({
        code: "NO_CALLING_AGENT",
      });
      expect(
        yield* Effect.flip(quark.agent.call(Name.hold, { ...item, kind: "note" })),
      ).toMatchObject({ code: "GLUON_KIND_UNKNOWN" });
      expect(
        yield* Effect.flip(quark.agent.call(Name.hold, { ...item, id: "gone-1" })),
      ).toMatchObject({ code: "GLUON_GONE" });
      expect(
        yield* Effect.flip(quark.agent.call(Name.hold, { ...item, quark: "nowhere" })),
      ).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", provider: "nowhere" });
    }),
);

it.effect(
  "a test's agent names an item of a quark it stands in for, as Matter would answer it",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(Namer, {
        gluons: {
          "gluon-provider": {
            title: "Shelf",
            kinds: {
              "shelf-item": (id) =>
                id.startsWith("gone") ? { gone: true } : { title: `Item ${id}` },
            },
          },
        },
      });
      const item = { quark: "gluon-provider", kind: "shelf-item", id: "item-jar" };
      const ref = yield* quark.agent.call(Name.hold, item);
      expect(ref).toEqual(held(ref.quark.installation, "item-jar"));
      expect(yield* Effect.flip(quark.call(Name.hold, item))).toMatchObject({
        code: "NO_CALLING_AGENT",
      });
      expect(
        yield* Effect.flip(quark.agent.call(Name.hold, { ...item, id: "gone-1" })),
      ).toMatchObject({ code: "GLUON_GONE" });
      expect(
        yield* Effect.flip(quark.agent.call(Name.hold, { ...item, quark: "nowhere" })),
      ).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    }),
);

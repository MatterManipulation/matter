import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { onTestFinished } from "vitest";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import type { GluonRef, GluonState } from "../src/sdk/gluons.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import Holder from "./fixtures/gluon-holder/src/index.ts";
import { Hold } from "./fixtures/gluon-holder/src/service.ts";
import Namer from "./fixtures/gluon-namer/src/index.ts";
import { Name } from "./fixtures/gluon-namer/src/service.ts";
import { shelf } from "./fixtures/gluon-provider/public/shelf.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

/** The fixtures as built packages. Main's routing between two quarks is
 * under test: they are built here without their diagnostics. */
const built = Effect.promise(async () => {
  const root = await tempFolder("gluon-ref");
  for (const name of ["gluon-provider", "gluon-holder", "gluon-namer"])
    await Effect.runPromise(
      buildQuarkPackage({
        directory: resolve("tests/fixtures", name),
        output: join(root, name),
        typeCheck: false,
      }),
    );
  return (name: string) => join(root, name);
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
      const at = yield* built;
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

it.live("an item of a provider that isn't running is refused, saying so", () =>
  Effect.gen(function* () {
    const at = yield* built;
    const quark = yield* runQuark({ folder: at("gluon-holder") });
    expect(
      yield* Effect.flip(quark.call(Hold.hold, { kind: "shelf-item", id: "item-jar" })),
    ).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", provider: "gluon-provider" });
  }),
);

it.live(
  "a held item is described again after its provider starts again, and is gone once it is uninstalled",
  () =>
    Effect.gen(function* () {
      const at = yield* built;
      const home = join(yield* Effect.promise(() => tempFolder("gluon-ref-home")), "home");
      yield* Effect.promise(async () => {
        for (const name of ["gluon-provider", "gluon-holder"])
          await installQuark(home, at(name), { source: { kind: "folder", path: at(name) } });
      });
      const installed = yield* Effect.promise(() => loadInstalledQuarks(home));
      const host = testHost(installed, home);
      onTestFinished(() => host.dispose());
      yield* Effect.promise(() => host.start());
      const ref = (yield* Effect.promise(() =>
        callNow(host, "gluon-holder", {
          service: "gluon-holder.hold",
          member: "put",
          input: { name: "jar" },
        }),
      )) as GluonRef;
      const heard = yield* Queue.unbounded<GluonState | null>();
      const unwatch = host.gluons.watch(ref, (state) => Queue.offerUnsafe(heard, state));
      onTestFinished(unwatch);
      const described = { type: "described", description: { title: "Item item-jar" } };
      expect(yield* Queue.take(heard)).toEqual(described);
      const provider = installed.filter((quark) => quark.manifest.id === "gluon-provider");
      const holder = installed.filter((quark) => quark.manifest.id === "gluon-holder");
      // Its provider off, then on again: the same item, described again.
      yield* Effect.promise(() =>
        host.apply([...holder, ...provider.map((quark) => ({ ...quark, enabled: false }))]),
      );
      expect(yield* Queue.take(heard)).toBeNull();
      yield* Effect.promise(() => host.apply(installed));
      expect(yield* Queue.take(heard)).toEqual(described);
      // Uninstalled: gone, once its owner stopped.
      yield* Effect.promise(() => host.apply(holder));
      let after = yield* Queue.take(heard);
      while (after === null) after = yield* Queue.take(heard);
      expect(after).toEqual({ type: "gone" });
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

it.effect("a provider a test gives no items of isn't running", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(Holder, {
      provide: shelfStandIn,
    });
    expect(
      yield* Effect.flip(quark.call(Hold.hold, { kind: "shelf-item", id: "item-jar" })),
    ).toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", provider: "gluon-provider" });
  }),
);

it.live(
  "an agent's call holds an item it names of a quark the holder uses no contract of, and nothing else does",
  () =>
    Effect.gen(function* () {
      const at = yield* built;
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

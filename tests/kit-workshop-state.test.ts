import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, vi } from "vitest";
import { Home } from "../src/home/home.ts";
import { DiskFailed } from "../src/installer/failures.ts";
import type { WorkshopFailure } from "../src/installer/workshop.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { Kit } from "../src/server/kit.ts";
import { tempFolder } from "./temp-folder.ts";

/** The kit's preparation and workshop's start/refresh as each test lets them end. */
const workshop = vi.hoisted(() => ({
  prepare: undefined as Effect.Effect<string> | undefined,
  start: undefined as unknown as Effect.Effect<{ unplaced?: WorkshopFailure }, WorkshopFailure>,
  changed: undefined as unknown as Effect.Effect<void, WorkshopFailure>,
}));

// The kit is ready at once unless a test overrides it; the workshop is made when the test says.
vi.mock("../src/installer/kit.ts", async (original) => ({
  ...(await original<typeof import("../src/installer/kit.ts")>()),
  prepareKit: () => workshop.prepare ?? Effect.succeed("kit"),
}));
vi.mock("../src/installer/workshop.ts", async (original) => ({
  ...(await original<typeof import("../src/installer/workshop.ts")>()),
  makeWorkshop: () =>
    Effect.succeed({ start: () => workshop.start, changed: () => workshop.changed }),
}));

const kitOn = (home: string) =>
  Kit.layer({ root: home, node: process.execPath }).pipe(
    Layer.provide(Home.layerTest(home)),
    Layer.provide(
      Layer.succeed(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );
const disk = (reason: string) => new DiskFailed({ reason, cause: new Error(reason) });

it.live("the kit reads preparing until the workshop is made, though its own files are ready", () =>
  Effect.gen(function* () {
    const made = yield* Deferred.make<{ unplaced?: WorkshopFailure }, WorkshopFailure>();
    workshop.start = Deferred.await(made);
    const home = yield* Effect.promise(() => tempFolder("kit-workshop"));
    yield* Effect.gen(function* () {
      const kit = yield* Kit;
      yield* kit.packages;
      yield* kit.startWorkshop([]);
      expect(yield* SubscriptionRef.get(kit.state)).toEqual({ status: "preparing" });
      const ready = yield* SubscriptionRef.changes(kit.state).pipe(
        Stream.filter((state) => state.status === "ready"),
        Stream.runHead,
        Effect.forkScoped,
      );
      yield* Deferred.succeed(made, {});
      yield* Fiber.join(ready);
      expect(yield* SubscriptionRef.get(kit.workshopProblem)).toBeUndefined();
    }).pipe(Effect.provide(kitOn(home)), Effect.scoped);
  }),
);

it.live(
  "a refresh that failed and then succeeded no longer says its problem; the examples' stays",
  () =>
    Effect.gen(function* () {
      const examples = disk("The examples couldn't be placed");
      workshop.start = Effect.succeed({ unplaced: examples });
      const home = yield* Effect.promise(() => tempFolder("kit-workshop"));
      yield* Effect.gen(function* () {
        const kit = yield* Kit;
        yield* kit.packages;
        const started = yield* SubscriptionRef.changes(kit.state).pipe(
          Stream.filter((state) => state.status === "ready"),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* kit.startWorkshop([]);
        yield* Fiber.join(started);
        const said = () =>
          Effect.map(SubscriptionRef.get(kit.workshopProblem), (p) => p?.agentGuidance);
        expect(yield* said()).toBe("The examples couldn't be placed");
        workshop.changed = Effect.fail(disk("A file was held"));
        yield* kit.workshopChanged([]);
        expect(yield* said()).toBe("A file was held");
        workshop.changed = Effect.void;
        yield* kit.workshopChanged([]);
        expect(yield* said()).toBe("The examples couldn't be placed");
      }).pipe(Effect.provide(kitOn(home)), Effect.scoped);
    }),
);

it.live("a kit whose preparation dies says it failed, never preparing for good", () =>
  Effect.gen(function* () {
    workshop.prepare = Effect.die(new Error("The staging folder couldn't be removed"));
    const home = yield* Effect.promise(() => tempFolder("kit-dies"));
    yield* Effect.gen(function* () {
      const kit = yield* Kit;
      yield* Effect.exit(kit.packages);
      expect(yield* SubscriptionRef.get(kit.state)).toMatchObject({ status: "failed" });
    }).pipe(Effect.provide(kitOn(home)), Effect.scoped);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        workshop.prepare = undefined;
      }),
    ),
  ),
);

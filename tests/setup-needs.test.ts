import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { identityOf } from "../src/contract/quark-identity.ts";
import { secretFailure } from "../src/contract/secrets.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { SecretRequests } from "../src/quark-host/ports.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { SetupNeeds } from "../src/quark-host/setup-needs.ts";
import { holdOf, quarkNeeds } from "../src/sdk/setup.ts";

// A quark whose settings page asks for one required key.
const quark = {
  manifest: {
    id: "keyed",
    title: "Keyed",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Keyed",
    operations: [],
    settingsPages: [{ id: "main", title: "Settings" }],
    settingRows: [
      { kind: "secret", key: "apiKey", title: "API key", secret: "key", required: true },
    ],
  },
  enabled: true,
  directory: "/keyed",
  revision: "one",
  installation: "keyed",
  source: { kind: "folder", path: "/keyed" },
} as unknown as InstalledQuark;

it.effect("a read of a quark's needs that ends after a later one never publishes", () =>
  Effect.gen(function* () {
    const reads: Deferred.Deferred<string | null>[] = [];
    const asked = yield* Deferred.make<void>();
    const secrets = SecretRequests.of({
      request: () =>
        Effect.suspend(() => {
          const read = Deferred.makeUnsafe<string | null>();
          reads.push(read);
          Deferred.doneUnsafe(asked, Effect.void);
          return Deferred.await(read);
        }),
      hear: () => Effect.void,
    });
    const logs = { write: () => Effect.void } as unknown as QuarkLogs["Service"];
    const context = yield* Layer.build(
      SetupNeeds.layer.pipe(
        Layer.provideMerge(QuarkStates.layer({ installed: [quark] })),
        Layer.provide(
          Layer.mergeAll(Layer.succeed(SecretRequests, secrets), Layer.succeed(QuarkLogs, logs)),
        ),
      ),
    );
    const needs = Context.get(context, SetupNeeds);
    const states = Context.get(context, QuarkStates);
    const setup = Effect.map(states.raw, (state) => state.quarks[0]?.setup);
    // The first read waits on the store; a later one takes its place.
    const earlier = yield* Effect.forkChild(needs.refresh(identityOf(quark)));
    yield* Deferred.await(asked);
    const later = yield* Effect.forkChild(needs.refresh(identityOf(quark)));
    while (reads.length < 2) yield* Effect.yieldNow;
    const [first, second] = reads;
    if (!first || !second) throw new Error("Two reads");
    // The later read finds the key set.
    yield* Deferred.succeed(second, "set");
    yield* Fiber.join(later);
    expect(yield* setup).toBeUndefined();
    // The earlier one ends without it: what it read is no one's.
    yield* Deferred.succeed(first, null);
    yield* Fiber.join(earlier);
    expect((yield* states.raw).quarks[0]?.savedSecretRows).toEqual(["apiKey"]);
    expect(yield* setup).toBeUndefined();

    // Removing it clears the saved mark and brings the setup request back.
    const cleared = yield* Effect.forkChild(needs.refresh(identityOf(quark)));
    while (reads.length < 3) yield* Effect.yieldNow;
    const third = reads[2];
    if (!third) throw new Error("Missing read after removal");
    yield* Deferred.succeed(third, null);
    yield* Fiber.join(cleared);
    expect((yield* states.raw).quarks[0]?.savedSecretRows).toBeUndefined();
    expect(yield* setup).toEqual([{ setting: "apiKey", label: "Set up API key" }]);
  }).pipe(Effect.scoped),
);

it.effect(
  "an unreadable optional secret still reports a setup need instead of appearing empty",
  () =>
    Effect.gen(function* () {
      const optionalQuark = {
        ...quark,
        manifest: {
          ...quark.manifest,
          id: "opt",
          title: "Opt",
          settingRows: [{ kind: "secret", key: "token", title: "Token", secret: "token" }],
        },
        installation: "opt",
      } as unknown as InstalledQuark;
      const secrets = SecretRequests.of({
        request: () => Effect.fail(secretFailure("SECRET_STORE_FAILED")),
        hear: () => Effect.void,
      });
      const logs = { write: () => Effect.void } as unknown as QuarkLogs["Service"];
      const context = yield* Layer.build(
        SetupNeeds.layer.pipe(
          Layer.provideMerge(QuarkStates.layer({ installed: [optionalQuark] })),
          Layer.provide(
            Layer.mergeAll(Layer.succeed(SecretRequests, secrets), Layer.succeed(QuarkLogs, logs)),
          ),
        ),
      );
      const needs = Context.get(context, SetupNeeds);
      const states = Context.get(context, QuarkStates);
      yield* needs.refresh(identityOf(optionalQuark));
      const setup = (yield* states.raw).quarks[0]?.setup;
      expect((yield* states.raw).quarks[0]?.savedSecretRows).toBeUndefined();
      expect(setup).toEqual([
        {
          setting: "token",
          label: "Set up Token",
          detail: "Matter couldn't read this secret. Set it again in Settings.",
          holds: [],
        },
      ]);
      // Optional secret recovery must not block unrelated permissions or show as a whole-quark blocker.
      expect(holdOf(setup, "unrelatedAction")).toBeUndefined();
      expect(quarkNeeds(setup)).toEqual([]);
    }).pipe(Effect.scoped),
);

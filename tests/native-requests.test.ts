import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import { processRecords } from "../src/home/processes.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { LoopbackOffers } from "../src/quark-host/ports.ts";
import { openQuarkProcess } from "../src/quark-host/process-handle.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { loopbackOffersLayer } from "../src/server/loopback-offers.ts";
import { idleEvents, portsOf } from "./host-ports.ts";
import type { NativeSecretHandler } from "./native-handlers.ts";

/** A quark that declares the secret `token`, run by the stand-in process
 * (`fixtures/native-caller.ts`), as main holds it. */
const standIn = (secrets: NativeSecretHandler) =>
  Effect.gen(function* () {
    const home = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-native-"))),
      (path) => removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const quark = {
      installation: "i1",
      revision: "r1",
      directory: home,
      manifest: {
        id: "caller",
        title: "Caller",
        secrets: [{ key: "token", title: "Token", description: "What it signs in with." }],
        services: {
          "caller.native": { secret: { input: {} }, offer: { input: {} }, withdraw: { input: {} } },
        },
        operations: [],
      },
    } as unknown as InstalledQuark;
    const records = processRecords(home);
    const offers = Context.get(yield* Layer.build(loopbackOffersLayer), LoopbackOffers);
    const opened = yield* Effect.acquireRelease(
      openQuarkProcess(
        quark,
        { node: process.execPath, entry: resolve("tests/fixtures/native-caller.ts") },
        idleEvents,
        () => undefined,
        records,
      ).pipe(
        Effect.provide(Context.add(portsOf({ secrets }), LoopbackOffers, offers)),
        Effect.provideService(
          ProcessLedger,
          ledgerOf((pid) => records.track(pid)),
        ),
      ),
      (handle) => Effect.ignore(handle.kill()),
    );
    const handle = yield* opened.ready({
      home,
      connections: {},
      grants: {},
      seen: false,
      activationMs: 10_000,
    });
    const secret = (input: Record<string, string>) =>
      handle
        .invoke({ service: "caller.native", member: "secret", input }, 10_000)
        .pipe(Effect.mapError((error) => error as { code?: string }));
    const offering = (member: "offer" | "withdraw", input: Record<string, unknown>) =>
      handle.invoke({ service: "caller.native", member, input: input as never }, 10_000);
    return { handle, secret, offering, offered: (port: number) => offers.offered("i1", port) };
  });

it.live("a quark sets, reads and deletes the secrets it declares through main, and no other", () =>
  Effect.gen(function* () {
    const kept = new Map<string, string>();
    const { secret } = yield* standIn(async (_quark, request) => {
      if (request.action === "set") kept.set(request.key, request.value);
      else if (request.action === "delete") kept.delete(request.key);
      else return kept.get(request.key) ?? null;
      return undefined;
    });
    yield* secret({ action: "set", key: "token", value: "s3cret" });
    expect(yield* secret({ action: "get", key: "token" })).toBe("s3cret");
    yield* secret({ action: "delete", key: "token" });
    expect(yield* secret({ action: "get", key: "token" })).toBeNull();
    expect((yield* Effect.flip(secret({ action: "get", key: "other" }))).code).toBe(
      "SECRET_UNDECLARED",
    );
    expect((yield* Effect.flip(secret({ action: "get", key: "bad key" }))).code).toBe(
      "SECRET_INVALID_REQUEST",
    );
  }),
);

it.live("a secret request still on its way as its process ends is aborted at the store", () =>
  Effect.gen(function* () {
    const aborted = yield* Deferred.make<void>();
    const asked = yield* Deferred.make<void>();
    const { handle, secret } = yield* standIn(
      (_quark, _request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            Deferred.doneUnsafe(aborted, Effect.void);
            reject(new Error("aborted"));
          });
          Deferred.doneUnsafe(asked, Effect.void);
        }),
    );
    const pending = yield* Effect.forkScoped(Effect.flip(secret({ action: "get", key: "token" })));
    yield* Deferred.await(asked);
    yield* Effect.ignore(handle.kill("Stopped"));
    yield* Deferred.await(aborted);
    expect((yield* Fiber.join(pending)).code).toBe("QUARK_NOT_RUNNING");
  }),
);

it.live(
  "a port a quark's process offers is its own, until it withdraws it or the process ends",
  () =>
    Effect.gen(function* () {
      const { handle, offering, offered } = yield* standIn(async () => undefined);
      yield* offering("offer", { id: "a", port: 4100 });
      yield* offering("offer", { id: "b", port: 4101 });
      expect(yield* offered(4100)).toBeDefined();
      yield* offering("withdraw", { id: "a" });
      expect(yield* offered(4100)).toBeUndefined();
      const kept = yield* offered(4101);
      if (!kept) throw new Error("Not offered");
      yield* Effect.ignore(handle.kill("Stopped"));
      yield* Deferred.await(kept);
      expect(yield* offered(4101)).toBeUndefined();
    }),
);

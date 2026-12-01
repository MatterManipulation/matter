import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { describe, expect } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import type { InstallerHost } from "../src/installer/host.ts";
import { makeOffers } from "../src/installer/offers.ts";
import type { Repositories, Snapshot } from "../src/installer/repositories.ts";
import { noStatus } from "../src/installer/status.ts";

const commit = (digit: string) => digit.repeat(40);

/** An installed quark from Git, at commit 1, as the registry records one:
 * only what an update check reads of it. */
const installed = {
  manifest: { id: "greeter", title: "Greeter", version: "1.0.0" },
  source: {
    kind: "git",
    url: "https://example.test/quarks.git",
    ref: "main",
    commit: commit("1"),
    tree: "a".repeat(40),
  },
} as unknown as InstalledQuark;

/** A repository whose branch names each commit `heads` gives in turn, the
 * first read held until `release`; each commit holds the quark at a version
 * of its own. */
const repository = (
  heads: string[],
  reached: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) => {
  let reads = 0;
  const snapshotAt = (at: string): Snapshot => ({
    commit: at,
    entries: Effect.succeed([]),
    folders: Effect.succeed(new Map()),
    tree: () => Effect.succeed(`${at.slice(0, 1)}`.repeat(40)),
    read: () => Effect.succeed(Buffer.from(JSON.stringify({ version: `${at.slice(0, 1)}.0.0` }))),
  });
  const unused = Effect.die(new Error("Not read by an update check"));
  return {
    reads: () => reads,
    service: {
      resolve: () =>
        Effect.gen(function* () {
          const head = heads[reads] ?? heads.at(-1) ?? "";
          reads += 1;
          if (reads === 1) {
            yield* Deferred.succeed(reached, undefined);
            yield* Deferred.await(release);
          }
          return { ref: "main", commit: head, pinned: false };
        }),
      at: (_source, resolved) => Effect.succeed(snapshotAt(resolved.commit)),
      isEmpty: () => unused,
      fetchQuark: () => unused,
      installed: () => unused,
      keep: () => Effect.void,
      collect: Effect.void,
      forget: () => Effect.void,
      listing: () => Effect.succeed(undefined),
    } satisfies Repositories["Service"],
  };
};

describe("the update check", () => {
  it.effect(
    "a store while it reads interrupts that read, and what it publishes was read after",
    () =>
      Effect.gen(function* () {
        const status = yield* SubscriptionRef.make(noStatus);
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const repo = repository([commit("2"), commit("3")], reached, release);
        const host = {
          installed: Effect.succeed([installed]),
          commit: (store) => Effect.map(store, (manifest) => ({ manifest })),
          packages: Effect.die(new Error("Nothing builds")),
          node: process.execPath,
          build: () => Effect.die(new Error("Nothing builds")),
        } satisfies InstallerHost["Service"];
        const offers = yield* makeOffers({ status, host, repositories: repo.service });
        const checking = yield* Effect.forkScoped(offers.check);
        yield* Deferred.await(reached);
        // An install stores while the check reads: the branch has moved on.
        yield* offers.stored;
        yield* Fiber.join(checking);
        expect(repo.reads()).toBe(2);
        expect((yield* SubscriptionRef.get(status)).offers.get("greeter")).toEqual({
          commit: commit("3"),
          version: "3.0.0",
        });
      }).pipe(Effect.scoped),
  );

  it.effect("a store while none reads starts no read", () =>
    Effect.gen(function* () {
      const status = yield* SubscriptionRef.make(noStatus);
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      yield* Deferred.succeed(release, undefined);
      const repo = repository([commit("2")], reached, release);
      const host = {
        installed: Effect.succeed([installed]),
        commit: (store) => Effect.map(store, (manifest) => ({ manifest })),
        packages: Effect.die(new Error("Nothing builds")),
        node: process.execPath,
        build: () => Effect.die(new Error("Nothing builds")),
      } satisfies InstallerHost["Service"];
      const offers = yield* makeOffers({ status, host, repositories: repo.service });
      yield* offers.stored;
      expect(repo.reads()).toBe(0);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a listed pin is checked from the listing alone, and one for a newer kit is shown, not offered",
    () =>
      Effect.gen(function* () {
        const status = yield* SubscriptionRef.make(noStatus);
        const host = {
          installed: Effect.succeed([installed]),
          commit: (store) => Effect.map(store, (manifest) => ({ manifest })),
          packages: Effect.die(new Error("Nothing builds")),
          node: process.execPath,
          build: () => Effect.die(new Error("Nothing builds")),
        } satisfies InstallerHost["Service"];
        const kits = ["2026.11.01.20", "2099.01.01.00"];
        let check = 0;
        const unused = Effect.die(new Error("No file is read: the listing says it"));
        const repositories = {
          resolve: () => Effect.succeed({ commit: commit("2"), pinned: false }),
          at: (_source, resolved) =>
            Effect.succeed({
              commit: resolved.commit,
              entries: unused,
              folders: unused,
              tree: () => Effect.succeed("b".repeat(40)),
              read: () => unused,
              listed: { kit: kits[check] ?? "", version: "2.0.0", title: "Greeter" },
            } satisfies Snapshot),
          isEmpty: () => unused,
          fetchQuark: () => unused,
          installed: () => unused,
          keep: () => Effect.void,
          collect: Effect.void,
          forget: () => Effect.void,
          listing: () => Effect.succeed(undefined),
        } satisfies Repositories["Service"];
        const offers = yield* makeOffers({ status, host, repositories });
        yield* offers.check;
        expect((yield* SubscriptionRef.get(status)).offers.get("greeter")).toEqual({
          commit: commit("2"),
          version: "2.0.0",
        });
        check = 1;
        yield* offers.check;
        expect((yield* SubscriptionRef.get(status)).offers.get("greeter")).toEqual({
          newer: { version: "2.0.0" },
        });
      }).pipe(Effect.scoped),
  );
});

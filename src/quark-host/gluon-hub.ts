import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { Connection, perConnection } from "../door/connection.ts";
import { STRICT } from "../home/file.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { keyedListeners } from "../listeners.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { MatterState } from "../sdk/contracts.ts";
import { failureAccount, invalidInput, issuesText, problemOf, problemText } from "../sdk/errors.ts";
import { GluonGone, GluonKindUnknown } from "../sdk/failures.ts";
import {
  GLUON_LIMITS,
  type GluonAddress,
  type GluonPage,
  type GluonRef,
  type GluonSearch,
  type GluonState,
  gluonKey,
} from "../sdk/gluons.ts";
import { gluonAnswerSchema, gluonFoundSchema, gluonSearchSchema } from "../sdk/gluons-schema.ts";
import { Bindings } from "./bindings.ts";
import { searchStopped, searchSuperseded } from "./failures.ts";
import {
  type GluonWatch,
  type OwnerState,
  startWatch,
  stepWatch,
  type WatchStep,
} from "./gluon-watch.ts";
import { GluonAnswerInvalid } from "./input-failures.ts";
import type { GluonRefRequest } from "./process-protocol.ts";
import { QuarkLogs } from "./quark-log.ts";
import { QuarkStates } from "./quark-states.ts";
import { hostStops, Router } from "./router.ts";

class GluonOwnerFailed extends matterFailure<GluonOwnerFailed>()("GLUON_OWNER_FAILED", {
  fields: { title: Schema.String, report: Schema.String },
  unsent: ["title"],
  message: ({ title }) => `${title} can't show its items right now`,
}) {}
/** `quark`: its title, or its ID where none is installed under it. */
class OffersNoGluons extends matterFailure<OffersNoGluons>()("GLUONS_NONE", {
  fields: { quark: Schema.String },
  unsent: ["quark"],
  message: ({ quark }) => `${quark} offers no gluons.`,
  guidance: "Search a quark that offers gluons.",
}) {}

/** What an owner answered of an item it was asked to describe. */
type Answered = Exclude<GluonState, { type: "failed" }>;

/** Describes in flight at once in one owner: a restart's describes of
 * everything watched take turns rather than fill its calls. */
const DESCRIBES_AT_ONCE = 8;

/** One gluon as it is watched, once for everyone who does: how many watch it. */
interface Watched {
  readonly gluon: GluonAddress;
  readonly watch: GluonWatch;
  readonly watchers: number;
}

/**
 * Gluons in main, beside the quark host: one watch per gluon for everyone who
 * watches it (Matter's page, a test), described by its owner only while
 * watched and while it runs, and searches, which each quark's process paces
 * across every caller (`GluonOffers.find`): a newer search of a quark, from
 * anyone, replaces the one before. Matter keeps no list of who holds what: a
 * watch lasts while someone watches.
 */
export class Gluons extends Context.Service<
  Gluons,
  {
    /** Hears one gluon's state for the scope it is asked in: now, when its
     * owner has answered, then each time it changes, null while its owner
     * isn't running. The last watcher's end ends the watch. */
    readonly watch: (
      gluon: GluonAddress,
      hear: (state: GluonState | null) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** One of a running quark's own items changed, as its process said, or
     * with no `id` any of `kind` may have: each watched one is described again. */
    readonly changed: (
      owner: { id: string; installation: string },
      kind: string,
      id?: string,
    ) => Effect.Effect<void>;
    /** One page of a running quark's items, stamped with whose they are. */
    readonly search: (quarkId: string, asked: GluonSearch) => Effect.Effect<GluonPage, Error>;
    /** The gluons the asking connection shows, in place of those it named
     * before, until it ends: it alone hears each one's changes
     * (`matter.gluons.onChange`), and each is watched while any connection
     * shows it. */
    readonly show: (gluons: readonly GluonAddress[]) => Effect.Effect<void, never, Connection>;
    /** The person asked again for a gluon the asking connection shows, whose
     * owner failed to describe it: its watchers hear it asking, and its owner
     * describes it again. One it doesn't show is let be. */
    readonly retry: (gluon: GluonAddress) => Effect.Effect<void, never, Connection>;
    /** The reference to an item of a provider the quark `consumer` uses, for
     * it to hold: the kind is one the provider offers, its owner describes it
     * now, and Matter, never the consumer, stamps whose it is. Holding grants
     * no access: the consumer reaches the item only through the contract. */
    readonly ref: (
      consumer: InstalledQuark,
      request: GluonRefRequest,
    ) => Effect.Effect<GluonRef, Error>;
  }
>()("@matter/Gluons") {
  static readonly layer: Layer.Layer<Gluons, never, Router | Bindings | QuarkStates | QuarkLogs> =
    Layer.effect(
      Gluons,
      Effect.gen(function* () {
        const router = yield* Router;
        const bindings = yield* Bindings;
        const states = yield* QuarkStates;
        const logs = yield* QuarkLogs;
        const watched = yield* Ref.make<ReadonlyMap<string, Watched>>(new Map());
        const hearers = keyedListeners<GluonState | null>();
        /** The describe in flight of each gluon, the one `watch.asking` numbers. */
        const describing = yield* FiberMap.make<string>();
        /** Each quark's search running now, which a newer one of it replaces. */
        const searching = yield* FiberMap.make<string, unknown, Error>();
        const turns = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map());
        /** Each connection's gluons, by key, each watched in a scope of the
         * connection's, which its end closes. */
        const shown = yield* perConnection<ReadonlyMap<string, Scope.Closeable>>(() => new Map());
        const forked = yield* FiberSet.makeRuntime<never>();

        const quarkOf = (state: MatterState, quarkId: string) =>
          state.quarks.find((quark) => quark.manifest.id === quarkId);
        const ownerOf = ({ quark, kind }: GluonAddress) =>
          Effect.gen(function* () {
            const raw = yield* states.raw;
            if (hostStops(raw)) return "down" as OwnerState;
            const installed = (yield* Ref.get(states.installed)).find(
              (each) => each.installation === quark.installation,
            );
            if (installed?.manifest.id !== quark.id || !installed.manifest.gluons?.[kind])
              return "gone" as OwnerState;
            const running = quarkOf(raw, quark.id);
            return (
              running?.installation === quark.installation && running.status === "ready"
                ? "up"
                : "down"
            ) as OwnerState;
          });
        const titleOf = (quarkId: string) =>
          Effect.map(states.raw, (raw) => quarkOf(raw, quarkId)?.manifest.title ?? quarkId);
        /** An answer that doesn't fit, which the owner's own log says too. */
        const unreadable = (quarkId: string, why: string) =>
          Effect.gen(function* () {
            yield* logs.write(
              quarkId,
              "error",
              `Its gluons answered what Matter can't read: ${why}`,
              undefined,
            );
            return new GluonAnswerInvalid({ title: yield* titleOf(quarkId), report: why });
          });
        /** What the owner threw, as the person reads it: a coded failure in its
         * own words, anything else as that it can't show its items. */
        const plain = (quarkId: string, error: unknown) =>
          Effect.gen(function* () {
            yield* logs.write(
              quarkId,
              "error",
              `Its gluons failed: ${failureAccount(error)}`,
              undefined,
            );
            if (isCodedFailure(error)) return error;
            return new GluonOwnerFailed({
              title: yield* titleOf(quarkId),
              report: problemText(error),
            });
          });
        const turnOf = (owner: string) =>
          Effect.gen(function* () {
            const found = (yield* Ref.get(turns)).get(owner);
            if (found) return found;
            const made = yield* Semaphore.make(DESCRIBES_AT_ONCE);
            yield* Ref.update(turns, (all) => new Map(all).set(owner, made));
            return made;
          });
        /** Has the owner describe a gluon, in its turns: gone or described,
         * or a failure as the person reads it, which its owner's log says too. */
        const describeNow = ({ quark, kind, id }: GluonAddress): Effect.Effect<Answered, Error> =>
          Effect.flatMap(turnOf(quark.installation), (turn) =>
            turn.withPermit(
              router.gluons(quark.id, "describe", { kind, id }).pipe(
                Effect.catch((error) => Effect.flatMap(plain(quark.id, error), Effect.fail)),
                Effect.flatMap((answered): Effect.Effect<Answered, Error> => {
                  const answer = Schema.decodeUnknownResult(gluonAnswerSchema, {
                    onExcessProperty: "error",
                  })(answered);
                  if (Result.isSuccess(answer))
                    return Effect.succeed(
                      "gone" in answer.success
                        ? { type: "gone" }
                        : { type: "described", description: answer.success },
                    );
                  return Effect.flatMap(
                    unreadable(quark.id, issuesText(answer.failure)),
                    Effect.fail,
                  );
                }),
              ),
            ),
          );
        const describe = (key: string, gluon: GluonAddress, ask: number): Effect.Effect<void> =>
          Effect.gen(function* () {
            const state: GluonState = yield* describeNow(gluon).pipe(
              Effect.catch((error) =>
                Effect.succeed({ type: "failed" as const, problem: problemOf(error) }),
              ),
            );
            yield* step(key, (watch) => stepWatch(watch, { type: "answered", ask, state }));
          });
        /** One step of a watch, and what it asks: a describe, a cancel, its watchers told. */
        const step = (key: string, next: (watch: GluonWatch) => WatchStep): Effect.Effect<void> =>
          Effect.gen(function* () {
            const entry = (yield* Ref.get(watched)).get(key);
            if (!entry) return;
            const taken = next(entry.watch);
            yield* Ref.update(watched, (all) =>
              new Map(all).set(key, { ...entry, watch: taken.watch }),
            );
            // First: an answer's step runs in the describe the next one replaces, which ends it.
            if (taken.told) yield* hearers.tell(key, taken.watch.state);
            if (taken.cancel !== undefined) yield* FiberMap.remove(describing, key);
            if (taken.ask !== undefined)
              yield* FiberMap.run(describing, key, describe(key, entry.gluon, taken.ask));
          });
        const ownersChanged = Effect.gen(function* () {
          for (const [key, entry] of yield* Ref.get(watched)) {
            const owner = yield* ownerOf(entry.gluon);
            if (owner !== entry.watch.owner)
              yield* step(key, (watch) => stepWatch(watch, { type: "owner", owner }));
          }
        });
        // Each watch follows its owner as the host publishes it; a host that
        // stops ends every search.
        yield* states.published((state) => {
          forked(
            Effect.andThen(
              ownersChanged,
              hostStops(state) ? FiberMap.clear(searching) : Effect.void,
            ),
          );
        });

        const watch = (gluon: GluonAddress, hear: (state: GluonState | null) => void) =>
          Effect.gen(function* () {
            const key = gluonKey(gluon);
            const existing = (yield* Ref.get(watched)).get(key);
            if (existing) {
              yield* Ref.update(watched, (all) =>
                new Map(all).set(key, { ...existing, watchers: existing.watchers + 1 }),
              );
            } else {
              const begun = startWatch(yield* ownerOf(gluon));
              yield* Ref.update(watched, (all) =>
                new Map(all).set(key, { gluon, watch: begun.watch, watchers: 1 }),
              );
              yield* step(key, () => begun);
            }
            // What it is known to be now, before what changes: gone, or described.
            const now = (yield* Ref.get(watched)).get(key)?.watch.state;
            if (now) hear(now);
            yield* hearers.heard(key, hear);
            yield* Effect.addFinalizer(() =>
              Effect.gen(function* () {
                const entry = (yield* Ref.get(watched)).get(key);
                if (!entry) return;
                if (entry.watchers > 1) {
                  yield* Ref.update(watched, (all) =>
                    new Map(all).set(key, { ...entry, watchers: entry.watchers - 1 }),
                  );
                  return;
                }
                yield* Ref.update(watched, (all) => {
                  const next = new Map(all);
                  next.delete(key);
                  return next;
                });
                yield* FiberMap.remove(describing, key);
              }),
            );
          });

        const search = (quarkId: string, asked: GluonSearch) =>
          Effect.gen(function* () {
            const parsed = Schema.decodeUnknownResult(gluonSearchSchema)(asked, STRICT);
            if (parsed._tag === "Failure")
              return yield* Effect.fail(
                invalidInput("a gluon search", String(parsed.failure), {
                  guidance: `Search with a query of at most ${GLUON_LIMITS.query} characters and a limit of at most ${GLUON_LIMITS.page}.`,
                }),
              );
            const request = parsed.success;
            const raw = yield* states.raw;
            const quark = quarkOf(raw, quarkId);
            if (!quark?.manifest.gluons)
              return yield* Effect.fail(
                new OffersNoGluons({ quark: quark?.manifest.title ?? quarkId }),
              );
            if (hostStops(raw)) return yield* Effect.fail(searchStopped());
            // One search of a quark at a time, whoever asks: a newer one stops this.
            const fiber = yield* FiberMap.run(
              searching,
              quarkId,
              router.gluons(quarkId, "find", request),
            );
            const exit = yield* Fiber.await(fiber).pipe(
              Effect.onInterrupt(() => Fiber.interrupt(fiber)),
            );
            if (Exit.isFailure(exit)) {
              if (hostStops(yield* states.raw)) return yield* Effect.fail(searchStopped());
              if (Cause.hasInterruptsOnly(exit.cause))
                return yield* Effect.fail(searchSuperseded(quark.manifest.title));
              return yield* Effect.fail(yield* plain(quarkId, Cause.squash(exit.cause)));
            }
            const found = Schema.decodeUnknownResult(gluonFoundSchema, {
              onExcessProperty: "error",
            })(exit.value);
            if (!Result.isSuccess(found))
              return yield* Effect.fail(yield* unreadable(quarkId, issuesText(found.failure)));
            const stray = found.success.items.find(({ kind }) => !quark.manifest.gluons?.[kind]);
            if (stray)
              return yield* Effect.fail(
                yield* unreadable(quarkId, `${stray.kind} is no kind it offers`),
              );
            // Whose its items are is the installation asked, stamped as they cross.
            const owner = {
              id: quarkId,
              installation: quark.installation,
              title: quark.manifest.title,
            };
            return {
              items: found.success.items.map((item) => ({ quark: owner, ...item })),
              more: found.success.more,
            };
          });

        return Gluons.of({
          watch,
          changed: (owner, kind, id) =>
            Effect.gen(function* () {
              const all = yield* Ref.get(watched);
              const keys =
                id === undefined
                  ? [...all]
                      .filter(
                        ([, { gluon }]) =>
                          gluon.kind === kind &&
                          gluon.quark.id === owner.id &&
                          gluon.quark.installation === owner.installation,
                      )
                      .map(([key]) => key)
                  : [gluonKey({ quark: owner, kind, id })];
              for (const key of keys)
                yield* step(key, (watch) => stepWatch(watch, { type: "changed" }));
            }),
          search,
          show: (gluons) =>
            Effect.gen(function* () {
              const connection = yield* Connection;
              const next = new Map(gluons.map((gluon) => [gluonKey(gluon), gluon]));
              const [gone, kept] = yield* shown.modify((all) => {
                const kept = new Map([...all].filter(([key]) => next.has(key)));
                const gone = [...all].flatMap(([key, held]) => (next.has(key) ? [] : [held]));
                return [[gone, kept] as const, kept] as const;
              });
              for (const held of gone) yield* Scope.close(held, Exit.void);
              for (const [key, gluon] of next) {
                if (kept.has(key)) continue;
                const held = yield* Scope.fork(connection.scope);
                yield* shown.modify((all) => [undefined, new Map(all).set(key, held)] as const);
                yield* watch(gluon, (state) => {
                  connection.push("matter.gluons.onChange", [{ gluon, state }]);
                }).pipe(Scope.provide(held));
              }
            }),
          retry: (gluon) =>
            Effect.flatMap(shown.own, (own) =>
              own.has(gluonKey(gluon))
                ? step(gluonKey(gluon), (watch) => stepWatch(watch, { type: "retry" }))
                : Effect.void,
            ),
          ref: (consumer, request) =>
            Effect.gen(function* () {
              const { provider, kind, id } = request;
              // Through a contract: one its manifest uses. One an agent named
              // needs none: holding grants nothing.
              if (request.service !== undefined)
                yield* bindings.usedRoute(consumer, provider, request.service);
              const unavailable = Effect.flatMap(
                bindings.unavailable(consumer.manifest.id, provider, false),
                Effect.fail,
              );
              const owner = (yield* states.raw).quarks.find(
                (quark) => quark.manifest.id === provider,
              );
              if (!owner) return yield* unavailable;
              const { title, gluons } = owner.manifest;
              if (!gluons?.[kind])
                return yield* Effect.fail(
                  new GluonKindUnknown({
                    provider: title,
                    kind,
                    offered: Object.keys(gluons ?? {}),
                  }),
                );
              const quark = { id: provider, installation: owner.installation, title };
              const gone = new GluonGone({ provider: title, kind, id });
              // As its owner describes it now, without a watch.
              const standing = yield* ownerOf({ quark, kind, id });
              if (standing === "gone") return yield* Effect.fail(gone);
              if (standing === "down") return yield* unavailable;
              const state = yield* describeNow({ quark, kind, id });
              if (state.type === "gone") return yield* Effect.fail(gone);
              return { quark, kind, id, title: state.description.title };
            }),
        });
      }),
    );
}

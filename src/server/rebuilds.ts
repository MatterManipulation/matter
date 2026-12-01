import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { recordedInstallations } from "../home/quark-agents.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { BUILD_SLOTS } from "../installer/build.ts";
import { reasonFor } from "../installer/status.ts";
import type { QuarkChange } from "../sdk/desktop.ts";
import { failureAccount, type Problem, problemOf } from "../sdk/errors.ts";
import { Kit } from "./kit.ts";

/** The quarks whose packages were built for another `runtime` than this
 * Matter's (`packageRuntime`), before packages recorded one, or whose stored
 * manifest this Matter refuses, which then names none: none of them runs
 * until it is built again. Their packages are never read under this
 * Matter's rules, so whatever reading one found, a manifest those rules
 * refuse among it, it is built from its source. A package built for this
 * runtime runs as it is, however else Matter or its kit changed. */
export const builtElsewhere = (quarks: readonly InstalledQuark[], runtime: string) =>
  quarks.filter((quark) => quark.manifest.runtime !== runtime);

/** A build again that found its quark changed hasn't failed: the person's
 * own install or removal took it over, and the quark is theirs. */
export const tookOver = (problem: Problem) => problem.code === "QUARK_CHANGED";

const providersOf = (quark: InstalledQuark) =>
  Object.keys(quark.manifest.optionalDependencies ?? {});

/**
 * The next of `waiting` to build while `building` builds, or none until one
 * of those ends. Eligible: each provider it names that this pass builds has
 * finished, as its manifest names them, or, for one this Matter couldn't
 * read, as the registry still reads their IDs. Then the lowest `rank` (on
 * screen, then with agents, then the rest), then the order given. With
 * nothing building and nothing eligible, the quarks wait on each other: the
 * first by that order goes, and fails for want of its provider.
 */
export function nextToBuild(
  waiting: readonly InstalledQuark[],
  building: readonly InstalledQuark[],
  rank: (quark: InstalledQuark) => number,
): InstalledQuark | undefined {
  const ids = new Set([...waiting, ...building].map((quark) => quark.manifest.id));
  const eligible = (quark: InstalledQuark) =>
    !providersOf(quark).some((id) => id !== quark.manifest.id && ids.has(id));
  const ranked = [...waiting].sort(
    (a, b) => rank(a) - rank(b) || waiting.indexOf(a) - waiting.indexOf(b),
  );
  return ranked.find(eligible) ?? (building.length ? undefined : ranked[0]);
}

/** `quarks` as the host may run them: one built for another runtime says
 * why it doesn't, as the install card says it, with why its build failed
 * (`failures`, by ID), if it did; the failure itself, with what the tools
 * said, stays whole for agents (`rebuild.failed`, `buildProblem` in `matter_quarks({ quark })`). */
export const marked = (
  quarks: readonly InstalledQuark[],
  runtime: string,
  failures: ReadonlyMap<string, Problem>,
): InstalledQuark[] => {
  const elsewhere = new Set(builtElsewhere(quarks, runtime));
  return quarks.map((quark) => {
    if (!elsewhere.has(quark)) return quark;
    const failed = failures.get(quark.manifest.id);
    return failed
      ? { ...quark, error: reasonFor("rebuild", failed), rebuild: { failed } }
      : { ...quark, error: "Matter is building it again for this version of Matter", rebuild: {} };
  });
};

/** How a pass builds: one quark again, as an install of its own; the set
 * applied again, so its failures show where the quarks do; and the quarks
 * on screen now, by ID, read at each pick, which build first. */
export interface Pass {
  readonly rebuild: (quark: InstalledQuark) => Effect.Effect<QuarkChange>;
  readonly reload: Effect.Effect<QuarkChange>;
  readonly seen: Effect.Effect<readonly string[]>;
}

/** What building again knows, until Matter starts again: why each failed,
 * by ID; for one that failed for want of a provider, what Matter ran built
 * for this runtime as its build started (it is tried again once that
 * changes); and the quarks Matter runs, as it last said. */
interface Known {
  readonly failures: ReadonlyMap<string, Problem>;
  readonly failedWith: ReadonlyMap<string, string>;
  readonly running: readonly InstalledQuark[];
}

const set = <V>(map: ReadonlyMap<string, V>, key: string, value: V) => new Map(map).set(key, value);
const without = <V>(map: ReadonlyMap<string, V>, key: string) => {
  const next = new Map(map);
  next.delete(key);
  return next;
};

/**
 * After a Matter update that changed what its packages are built for
 * (`packageRuntime`), the packages built for another: each shows as waiting
 * to be built again, and doesn't start, until Matter has built it from the
 * source it records, `BUILD_SLOTS` at a time, providers first and what is in
 * use first (`nextToBuild`). One whose build fails stays unavailable with
 * why, and so does every one when the kit didn't prepare, with the kit's
 * failure; nothing runs its old package. One that failed for want of a
 * provider is built again whenever Matter comes to run another quark built
 * for this runtime, as after the person updates one. One pass at a time.
 */
export class Rebuilds extends Context.Service<
  Rebuilds,
  {
    /** `quarks` as the host may run them: one built for another runtime says why it doesn't. */
    readonly mark: (quarks: readonly InstalledQuark[]) => Effect.Effect<InstalledQuark[]>;
    /** Builds each of `installed` built for another runtime, as one install each. */
    readonly run: (installed: readonly InstalledQuark[], pass: Pass) => Effect.Effect<void>;
    /** The person's Start again on one whose build failed, which may have
     * been for a moment, with npm offline: it reads as building at once, then builds. */
    readonly again: (quark: InstalledQuark, pass: Pass) => Effect.Effect<QuarkChange>;
    /** After a change Matter runs (`now`, the quarks as it runs them): each
     * one whose build failed for want of a provider is built again, once,
     * when what Matter runs built for this runtime changed since it failed.
     * A pass reads the quarks as they are when it runs, so the changes a pass
     * waited behind try each once. */
    readonly provided: (now: readonly InstalledQuark[], pass: Pass) => Effect.Effect<void>;
  }
>()("@matter/Rebuilds") {
  /** `runtime` is what this Matter's packages are built for, known at once:
   * marking never waits for the kit to be prepared, which builds wait for.
   * `slots` builds run at once. */
  static readonly layer = (runtime: string, slots: number = BUILD_SLOTS) =>
    Layer.effect(
      Rebuilds,
      Effect.gen(function* () {
        const kit = yield* Kit;
        const { path: home } = yield* Home;
        const files = yield* HomeFiles;
        const known = yield* Ref.make<Known>({
          failures: new Map(),
          failedWith: new Map(),
          running: [],
        });
        const passes = yield* Semaphore.make(1);
        /** What of the running quarks was built for this runtime and can
         * run, as one value: the quarks a provider may be, as a build reads
         * their contracts. */
        const built = Effect.map(Ref.get(known), ({ running }) =>
          running
            .filter((quark) => quark.manifest.runtime === runtime && !quark.error)
            .map((quark) => `${quark.manifest.id}@${quark.revision}`)
            .sort()
            .join(" "),
        );
        /** The installations with quark agents recorded, read once a pass:
         * only an order, so one that can't be read builds them as the rest. */
        const withAgents = recordedInstallations(home).pipe(
          Effect.provideService(HomeFiles, files),
          Effect.map((installations) => new Set(installations)),
          Effect.catch((error) =>
            Effect.as(
              Effect.logWarning(
                `Reading which quarks have agents failed: ${failureAccount(error)}`,
              ),
              new Set<string>(),
            ),
          ),
        );
        /** `quark` built again, once: a failure shows at once, with what it failed with. */
        const buildOnce = (quark: InstalledQuark, pass: Pass) =>
          Effect.gen(function* () {
            const id = quark.manifest.id;
            // What it can be built against as it starts: a provider that comes
            // to run while it builds, beside it, is a change it didn't see.
            const against = yield* built;
            const change = yield* pass.rebuild(quark);
            if (change.ok || tookOver(change.problem))
              return yield* Ref.update(known, (now) => ({
                ...now,
                failures: without(now.failures, id),
                failedWith: without(now.failedWith, id),
              }));
            const { problem } = change;
            yield* Ref.update(known, (now) => ({
              ...now,
              failures: set(now.failures, id, problem),
              failedWith: set(now.failedWith, id, against),
            }));
            yield* pass.reload;
          });
        /** Builds `first`, `slots` at a time, each next one as
         * `nextToBuild` picks it when a place frees. A build uses only
         * contracts of packages that run (`contractsOf`), so one may still
         * fail for want of a provider its old package didn't name; `provided`
         * builds it again once that changes. One that changed meanwhile,
         * installed or removed by the person, is theirs. */
        const build = (first: readonly InstalledQuark[], pass: Pass) =>
          Effect.gen(function* () {
            const agents = yield* withAgents;
            const queue = yield* Ref.make({
              waiting: [...first],
              building: [] as readonly InstalledQuark[],
            });
            const fibers = yield* FiberSet.make();
            const drained = yield* Deferred.make<void>();
            const fill: Effect.Effect<void> = Effect.gen(function* () {
              const seen = yield* pass.seen;
              const rank = (quark: InstalledQuark) =>
                seen.includes(quark.manifest.id) ? 0 : agents.has(quark.installation) ? 1 : 2;
              const { picked, idle } = yield* Ref.modify(queue, ({ waiting, building }) => {
                let left = waiting;
                let running = building;
                const picked: InstalledQuark[] = [];
                while (running.length < slots) {
                  const next = nextToBuild(left, running, rank);
                  if (!next) break;
                  left = left.filter((quark) => quark !== next);
                  running = [...running, next];
                  picked.push(next);
                }
                return [
                  { picked, idle: running.length === 0 },
                  { waiting: left, building: running },
                ];
              });
              if (idle) return yield* Deferred.succeed(drained, undefined);
              for (const next of picked)
                yield* FiberSet.run(
                  fibers,
                  buildOnce(next, pass).pipe(
                    Effect.ensuring(
                      Ref.update(queue, (now) => ({
                        ...now,
                        building: now.building.filter((quark) => quark !== next),
                      })).pipe(Effect.andThen(Effect.suspend(() => fill))),
                    ),
                  ),
                );
            });
            yield* fill;
            yield* Deferred.await(drained);
          }).pipe(Effect.scoped);
        /** Why the kit didn't prepare, once it didn't. */
        const unprepared = kit.packages.pipe(
          Effect.as(undefined),
          Effect.catch((error) => Effect.succeed(problemOf(error))),
        );
        const inTurn = passes.withPermit;
        return Rebuilds.of({
          mark: (quarks) =>
            Effect.map(Ref.get(known), ({ failures }) => marked(quarks, runtime, failures)),
          run: (installed, pass) =>
            Effect.gen(function* () {
              const elsewhere = builtElsewhere(installed, runtime);
              yield* Ref.update(known, (now) => ({ ...now, running: installed }));
              const kitFailure = yield* unprepared;
              if (!kitFailure) return yield* inTurn(build(elsewhere, pass));
              // Nothing builds them, and nothing runs what another runtime
              // built: each says the kit's own failure, as a build without the kit would.
              yield* Ref.update(known, (now) => ({
                ...now,
                failures: elsewhere.reduce(
                  (failures, quark) => set(failures, quark.manifest.id, kitFailure),
                  now.failures,
                ),
              }));
              if (elsewhere.length) yield* pass.reload;
            }),
          again: (quark, pass) =>
            Effect.gen(function* () {
              const id = quark.manifest.id;
              yield* Ref.update(known, (now) => ({
                ...now,
                failures: without(now.failures, id),
                failedWith: without(now.failedWith, id),
              }));
              yield* pass.reload;
              yield* inTurn(buildOnce(quark, pass));
              return yield* pass.reload;
            }),
          provided: (now, pass) =>
            Effect.andThen(
              Ref.update(known, (known) => ({ ...known, running: now })),
              inTurn(
                Effect.gen(function* () {
                  const { running, failures, failedWith } = yield* Ref.get(known);
                  const against = yield* built;
                  // One the person installed again meanwhile is built for this runtime already.
                  const waiting = builtElsewhere(running, runtime).filter(
                    (quark) =>
                      failures.get(quark.manifest.id)?.code === "PROVIDER_MISSING" &&
                      failedWith.get(quark.manifest.id) !== against,
                  );
                  yield* build(waiting, pass);
                }),
              ),
            ),
        });
      }),
    );
}

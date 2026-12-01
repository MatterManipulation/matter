import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { HomeFileUnreadable } from "../home/file.ts";
import { Home } from "../home/home.ts";
import { type InstalledQuark, InstalledQuarks } from "../home/registry.ts";
import { type QuarkStartFailed, quarkStartFailed } from "../installer/failures.ts";
import { Repositories } from "../installer/repositories.ts";
import { InstallProgress } from "../installer/status.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { QuarkHost } from "../quark-host/quark-host.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { hostStops } from "../quark-host/router.ts";
import type { CodedFailure } from "../sdk/coded-error.ts";
import type { QuarkManifest } from "../sdk/contracts.ts";
import type { QuarkChange, QuarksSnapshot } from "../sdk/desktop.ts";
import { failureAccount, type Problem, problemOf } from "../sdk/errors.ts";
import { AgentSecrets } from "./agent-secrets.ts";
import { collectStores } from "./collect-stores.ts";
import { Kit } from "./kit.ts";
import { QuarkSet, quarksSnapshot } from "./quarks.ts";
import { ServedPackages } from "./served-packages.ts";
import { Looks } from "./themes.ts";

/** Why a change failed past its own write: the host refused to start
 * again, a store of a removed quark couldn't be collected, the registry
 * couldn't be read again. */
export type ChangeFailure =
  | CodedFailure
  | HomeFileUnreadable
  | Effect.Error<ReturnType<typeof collectStores>>;

/** A change's reply: `failureId` names the notice that holds this exact
 * failure, even after a retry removes it, so the window shows no second one. */
export type QuarkChangeResult = QuarkChange & { failureId?: string };

/**
 * How the set of quarks Matter runs changes: one change at a time, in the
 * order asked. A change is written to the registry, then reaches the running
 * quarks at once: the quarks it changes, and those that use them, start
 * again while the others run on; then what follows it, in order (below).
 * After each, the packages no entry uses go, except the ones the host runs,
 * and the window hears the quarks. An install builds before its change, in
 * the installer's own queue, and stores its package through `commit`, so no
 * change waits on a build.
 */
export class QuarkChanges extends Context.Service<
  QuarkChanges,
  {
    /** What the Quarks page shows, as of the last change, install step or
     * kit news, whoever made it. */
    readonly snapshot: SubscriptionRef.SubscriptionRef<QuarksSnapshot>;
    /** The quarks as the Quarks page shows them, read now (a quark's data
     * folder fills by itself), and told to the window. */
    readonly read: Effect.Effect<QuarksSnapshot>;
    /** The installer's store (`InstallerHost.commit`): runs `store` as one
     * change, whole once begun, and answers what it stored beside any start
     * failure of that revision, or fails why the change failed. */
    readonly commit: <A, E>(
      store: Effect.Effect<A, E>,
      installed?: (value: A) => Pick<QuarkManifest, "id" | "title"> | undefined,
    ) => Effect.Effect<
      { readonly value: A; readonly startFailure?: QuarkStartFailed },
      E | ChangeFailure
    >;
    /** Writes one change, then applies it to the running quarks; `after`
     * runs once nothing the change stopped runs, nor writes, any more.
     * Answers the quarks after it, or why it failed, which Matter's log keeps. */
    readonly change: <E1, E2 = never>(
      write: Effect.Effect<unknown, E1>,
      after?: Effect.Effect<void, E2>,
    ) => Effect.Effect<QuarkChangeResult>;
    /** An install, which builds outside the lane and stores its package
     * through `commit`: answers as a change does, logging what failed but
     * what `benign` says isn't a failure. */
    readonly install: <E>(
      work: Effect.Effect<unknown, E>,
      benign?: (problem: Problem) => boolean,
    ) => Effect.Effect<QuarkChangeResult>;
    /** Quark `id` starting again when it failed, in its turn among the
     * changes; the others, failed or running, stay as they are. */
    /** `install`, run beside its caller in the changes' own scope: its
     * outcome is the window's news, as a failure's notice and the quarks. */
    readonly beside: <E>(work: Effect.Effect<unknown, E>) => Effect.Effect<void>;
    readonly startAgain: (id: string) => Effect.Effect<QuarkChangeResult>;
    /** Every quark starting again on the set as written, while the window
     * and main run on. An unreadable registry keeps the running set rather
     * than dropping it; the Quarks page shows why. */
    readonly restart: Effect.Effect<QuarkChangeResult>;
    /** Each set the host came to run through a change, after what follows
     * it: what was built for another runtime may build again now (`Rebuilds`). */
    readonly ran: Listeners<readonly InstalledQuark[]>;
  }
>()("@matter/QuarkChanges") {
  static readonly layer = Layer.effect(
    QuarkChanges,
    Effect.gen(function* () {
      const { path: home } = yield* Home;
      const set = yield* QuarkSet;
      const registry = yield* InstalledQuarks;
      const host = yield* QuarkHost;
      const states = yield* QuarkStates;
      const progress = yield* InstallProgress;
      const kit = yield* Kit;
      const looks = yield* Looks;
      const secrets = yield* AgentSecrets;
      const repositories = yield* Repositories;
      const served = yield* ServedPackages;
      const collecting = yield* Effect.context<Effect.Services<ReturnType<typeof collectStores>>>();
      const collect = (installed: readonly InstalledQuark[], held: readonly string[]) =>
        Effect.provide(collectStores(installed, held), collecting);
      const lifetime = yield* Effect.scope;
      // The quarks a restart starts again start here; quitting asks every
      // quark to stop before it waits for them, as the first start's does.
      const restarting = yield* Scope.fork(lifetime);
      yield* Effect.addFinalizer(() => host.stop());
      const lane = yield* Semaphore.make(1);
      const lifecycleProblem = yield* Ref.make<string | undefined>(undefined);
      const ran = listeners<readonly InstalledQuark[]>();

      const read = Effect.gen(function* () {
        const snapshot = yield* quarksSnapshot(
          home,
          yield* set.load,
          yield* SubscriptionRef.get(progress.status),
          set.preinstalledProblems,
        );
        const problem = yield* Ref.get(lifecycleProblem);
        return {
          ...snapshot,
          kit: yield* SubscriptionRef.get(kit.state),
          ...(problem ? { problem } : {}),
          workshopProblem: yield* SubscriptionRef.get(kit.workshopProblem),
        } satisfies QuarksSnapshot;
      });
      const snapshot = yield* SubscriptionRef.make<QuarksSnapshot>(yield* read);
      // The window hears the quarks in the order they were read: one read at a time.
      const reading = yield* Semaphore.make(1);
      const publish = reading.withPermit(
        Effect.tap(read, (now) => SubscriptionRef.set(snapshot, now)),
      );

      /** What follows a change the host took, in this order, which is the
       * rule: what a removed quark held is collected only once its process
       * has ended (`collectStores` checks), the workshop links the contracts
       * of the providers installed since before the change answers, so an
       * agent's next build can import them, and the themes are read again.
       * The files kept to build Git quarks again go with the last quark that
       * needs them, beside the change. */
      const follow = (quarks: readonly InstalledQuark[]) =>
        Effect.gen(function* () {
          yield* collect(quarks, yield* host.heldInstallations);
          // A cache, and it waits for the kit: a quit doesn't wait for it.
          yield* Effect.interruptible(kit.workshopChanged(quarks));
          yield* looks.refresh(quarks);
          yield* repositories.collect.pipe(
            Effect.catch((error) =>
              Effect.logError(`Collecting kept quark files failed: ${failureAccount(error)}`),
            ),
            Effect.forkIn(lifetime),
          );
          yield* ran.tell(quarks);
        });
      /** What follows, keeping why it failed on the Quarks page until the next one runs whole. */
      const followed = (quarks: readonly InstalledQuark[]) =>
        follow(quarks).pipe(
          Effect.tap(() => Ref.set(lifecycleProblem, undefined)),
          Effect.tapError((error) => {
            // One line: its words without their own full stop, then its step.
            const { message, guidance } = problemOf(error);
            const words = message.replace(/\.$/, "");
            return Ref.set(lifecycleProblem, guidance ? `${words}. ${guidance}` : words);
          }),
        );

      /** A change that threw stands over the host's state. */
      const standing = <E>(work: Effect.Effect<boolean, E>) =>
        work.pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.as(host.failed(Cause.squash(cause)), false),
          ),
        );
      /** Stops every quark as a restart, so a read in flight hears that it
       * starts again; refused while one that didn't stop may still write;
       * then starts them again on `quarks`, as a host started afresh did,
       * answering once their start began. */
      const restartOn = (quarks: readonly InstalledQuark[]) =>
        Effect.gen(function* () {
          yield* host.stop("again");
          yield* host.checkStopped;
          yield* standing(Effect.as(host.restart(quarks), true)).pipe(Effect.forkIn(restarting));
          return true;
        });
      /** The host taking `quarks`, with what is bound to a quark it replaces
       * or removes let go first; while it stops, the change starts it again
       * on the new set. */
      const apply = (quarks: readonly InstalledQuark[]) =>
        secrets.across(
          quarks,
          Effect.gen(function* () {
            if (!hostStops(yield* states.raw)) return yield* standing(host.apply(quarks));
            return yield* restartOn(quarks);
          }),
        );

      /** Runs `work` as the next change, whole once begun; a change that
       * failed holds up none after it. The window hears the quarks after it
       * either way. */
      const inLane = <A, E>(work: Effect.Effect<A, E>) =>
        lane.withPermit(
          Effect.uninterruptible(
            work.pipe(
              Effect.tap(() =>
                Effect.flatMap(host.quarks, (running) =>
                  registry.collectPackages(running.map((quark) => quark.revision)),
                ),
              ),
              Effect.ensuring(Effect.asVoid(publish)),
            ),
          ),
        );
      /** Writes one change, then applies it; `after` runs once nothing the
       * change stopped runs, nor writes, any more. */
      const written = <A, E1, E2 = never>(
        write: Effect.Effect<A, E1>,
        after?: (value: A, next: readonly InstalledQuark[]) => Effect.Effect<void, E2>,
      ) =>
        inLane(
          Effect.gen(function* () {
            const value = yield* write;
            const next = yield* set.load;
            if (next.error && !next.quarks.length) return value;
            yield* served.remember(next.quarks);
            if (yield* apply(next.quarks)) {
              yield* followed(next.quarks);
              if (after) yield* after(value, next.quarks);
            }
            return value;
          }),
        );
      /** Runs an install's store and reports `QUARK_START_FAILED` beside what
       * was stored when the installed revision applied to the host but failed
       * to start, so post-store installer steps still run. */
      const committed = <A, E>(
        store: Effect.Effect<A, E>,
        installed?: (value: A) => Pick<QuarkManifest, "id" | "title"> | undefined,
      ) =>
        Effect.gen(function* () {
          let startFailure: QuarkStartFailed | undefined;
          const value = yield* written(store, (saved, next) =>
            Effect.gen(function* () {
              const manifest = installed?.(saved);
              if (!manifest) return;
              const entry = next.find((quark) => quark.manifest.id === manifest.id);
              const running = yield* host.quarks;
              if (
                !entry ||
                !running.some(
                  (quark) => quark.manifest.id === manifest.id && quark.revision === entry.revision,
                )
              )
                return;
              const descriptor = (yield* states.raw).quarks.find(
                (quark) => quark.manifest.id === manifest.id,
              );
              if (descriptor?.status === "failed" || descriptor?.status === "unavailable")
                startFailure = quarkStartFailed(manifest.title, descriptor);
            }),
          );
          return startFailure ? { value, startFailure } : { value };
        });
      /** What a change answers: the quarks after it, or why it failed, which
       * Matter's log keeps unless `benign` says it isn't a failure. */
      const answered = <E>(
        work: Effect.Effect<unknown, E>,
        benign: (problem: Problem) => boolean = () => false,
      ): Effect.Effect<QuarkChangeResult> =>
        work.pipe(
          Effect.andThen(publish),
          Effect.map((quarks): QuarkChangeResult => ({ ok: true, quarks })),
          Effect.catchCause((cause) => {
            // Interrupted, as Matter quits: its outcome is unknown, and no one reads it.
            if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt;
            const failure = Cause.squash(cause);
            const problem = problemOf(failure);
            const failureId = progress.failureId(failure);
            return Effect.as(
              Effect.andThen(
                publish,
                benign(problem)
                  ? Effect.void
                  : Effect.logError(`A quark change failed: ${failureAccount(failure)}`),
              ),
              { ok: false, problem, ...(failureId ? { failureId } : {}) } as QuarkChangeResult,
            );
          }),
        );

      // As Matter starts: what removed quarks left is collected before any
      // runs, the workshop is made beside the start, and every package of
      // the set is served.
      const { initial } = set;
      if (!initial.error) yield* collect(initial.quarks, []);
      yield* kit.startWorkshop(initial.quarks);
      yield* served.remember(initial.quarks);
      // An install moved a step, a check ended, the kit or the workshop
      // changed: the window hears the quarks again.
      const later = <A>(ref: SubscriptionRef.SubscriptionRef<A>): Stream.Stream<void> =>
        Stream.drop(SubscriptionRef.changes(ref), 1).pipe(Stream.as(undefined));
      yield* Stream.mergeAll(
        [later(progress.status), later(kit.state), later(kit.workshopProblem)],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() => publish),
        Effect.forkScoped,
      );

      return QuarkChanges.of({
        snapshot,
        read: publish,
        beside: (work) => Effect.asVoid(Effect.forkIn(answered(work), lifetime)),
        commit: committed,
        change: (write, after) => answered(written(write, after ? () => after : undefined)),
        install: answered,
        startAgain: (id) => answered(inLane(standing(host.startAgain(id)))),
        restart: answered(
          inLane(
            Effect.gen(function* () {
              const next = yield* set.load;
              const quarks =
                !next.error || next.quarks.length ? next.quarks : [...(yield* host.quarks)];
              yield* served.remember(quarks);
              yield* secrets.across(quarks, restartOn(quarks));
              yield* followed(quarks);
            }),
          ),
        ),
        ran,
      });
    }),
  );
}

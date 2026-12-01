import { delimiter, join } from "node:path";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Home } from "../home/home.ts";
import type { InstalledQuark } from "../home/registry.ts";
import type { KitUnavailable } from "../installer/failures.ts";
import { prepareKit } from "../installer/kit.ts";
import { makeWorkshop, type WorkshopFailure } from "../installer/workshop.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import type { KitStatus } from "../sdk/desktop.ts";
import { failureAccount, type Problem, problemOf } from "../sdk/errors.ts";
import { type LoginPath, loginPath } from "./login-path.ts";

/**
 * What Matter builds and runs with: the person's login-shell PATH, which
 * every process Matter starts after it finds, Matter's kit, prepared beside
 * Matter's start, and the workshop where its agent builds quarks. A kit that
 * fails to prepare fails nothing else: its packages fail KIT_UNAVAILABLE for
 * whoever builds, and the Quarks page says why.
 */
export class Kit extends Context.Service<
  Kit,
  {
    /** The PATH Matter runs with; `unread` says why it is the app's own. */
    readonly shellPath: LoginPath;
    /** Matter's kit, prepared once; waits while it is prepared. */
    readonly packages: Effect.Effect<string, KitUnavailable>;
    /** The kit as the Quarks page shows it. */
    readonly state: SubscriptionRef.SubscriptionRef<KitStatus>;
    /** Why the workshop isn't ready, while it isn't. */
    readonly workshopProblem: SubscriptionRef.SubscriptionRef<Problem | undefined>;
    /** Makes the workshop as Matter starts, beside it: nothing waits for it. */
    readonly startWorkshop: (quarks: readonly InstalledQuark[]) => Effect.Effect<void>;
    /** Makes the workshop's packages again for `quarks`, the set installed
     * now, so an agent's next build imports the providers installed since. A
     * failure says itself (`workshopProblem`); it fails nothing. */
    readonly workshopChanged: (quarks: readonly InstalledQuark[]) => Effect.Effect<void>;
  }
>()("@matter/Kit") {
  /** `root` is Matter's own folder: the checkout under pnpm dev, the packaged
   * app's, or a version downloaded into the home, which hold the same layout. */
  static readonly layer = (config: { readonly root: string; readonly node: string }) =>
    Layer.effect(
      Kit,
      Effect.gen(function* () {
        const { path: home } = yield* Home;
        // The shell lingers in the layer's scope, ended as Matter quits.
        const lifetime = yield* Effect.scope;
        const shellPath = yield* loginPath();
        // Whatever Matter starts finds what the person's terminal finds.
        process.env.PATH = [join(home, "bin"), shellPath.path].join(delimiter);
        if (shellPath.unread)
          yield* Effect.logWarning(`The login shell's PATH couldn't be read: ${shellPath.unread}`);
        const state = yield* SubscriptionRef.make<KitStatus>({ status: "preparing" });
        const prepared = yield* Deferred.make<string, KitUnavailable>();
        // Prepared beside Matter's start, which never waits for it: quitting
        // ends it where it is, and the next start prepares it again.
        // Ready only once the workshop is made too (`startWorkshop`): to an
        // agent they are one thing, Matter's tools for building quarks.
        yield* prepareKit(home, join(config.root, "artifacts/kit"), config.node, "matter").pipe(
          // A preparation that died says it failed too, never preparing for good.
          Effect.tapCause((cause) => {
            if (Cause.hasInterruptsOnly(cause)) return Effect.void;
            const error = Cause.squash(cause);
            return Effect.andThen(
              SubscriptionRef.set(state, { status: "failed", problem: problemOf(error) }),
              Effect.logError(`Matter's kit failed: ${failureAccount(error)}`),
            );
          }),
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(prepared, exit)),
          Effect.forkScoped,
        );
        const packages = Deferred.await(prepared);
        // The workshop links this Matter's own files, made again on every
        // start: the home outlives the app, which may have moved or changed since.
        const workshop = yield* makeWorkshop(home, {
          matter: config.root,
          node: config.node,
          packages,
        });
        const workshopProblem = yield* SubscriptionRef.make<Problem | undefined>(undefined);
        /** Why the examples weren't placed as Matter started, which no later
         * refresh of the workshop's packages places again. */
        const examplesProblem = yield* Ref.make<Problem | undefined>(undefined);
        /** A workshop that couldn't be made, or examples that weren't placed,
         * say so on the Quarks page and in Matter's log; the kit's own failure
         * says itself. */
        const failed = (error: WorkshopFailure | unknown) =>
          isCodedFailure(error) && error.code === "KIT_UNAVAILABLE"
            ? Effect.void
            : Effect.andThen(
                SubscriptionRef.set(workshopProblem, problemOf(error)),
                Effect.logError(`The workshop couldn't be made ready: ${failureAccount(error)}`),
              );
        /** A refresh that worked says no more of the one that failed before it. */
        const refreshed = Effect.flatMap(Ref.get(examplesProblem), (left) =>
          SubscriptionRef.set(workshopProblem, left),
        );
        return Kit.of({
          shellPath,
          packages,
          state,
          workshopProblem,
          startWorkshop: (quarks) =>
            workshop.start(quarks).pipe(
              Effect.flatMap(({ unplaced }) =>
                unplaced
                  ? Effect.andThen(Ref.set(examplesProblem, problemOf(unplaced)), failed(unplaced))
                  : Effect.void,
              ),
              Effect.catch(failed),
              // Made or not, it has said so: a kit that failed keeps saying it did.
              Effect.andThen(
                SubscriptionRef.update(
                  state,
                  (now): KitStatus => (now.status === "preparing" ? { status: "ready" } : now),
                ),
              ),
              Effect.forkIn(lifetime),
              Effect.asVoid,
            ),
          workshopChanged: (quarks) =>
            workshop.changed(quarks).pipe(Effect.andThen(refreshed), Effect.catch(failed)),
        });
      }),
    );
}

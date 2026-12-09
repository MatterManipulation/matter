import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { identityOf, type QuarkIdentity, sameIdentity } from "../contract/quark-identity.ts";
import { type Connection, type PerConnection, perConnection } from "../door/connection.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { MatterState, Permissions } from "../sdk/contracts.ts";
import { initialState } from "./state.ts";

class InstallationNotRunning extends matterFailure<InstallationNotRunning>()(
  "INSTALLATION_REMOVED",
  {
    message: "This quark was removed or replaced.",
    guidance: "Use the currently installed quark.",
    agentGuidance: `Use the currently installed quark.\nThis installation is no longer running.`,
  },
) {}

/** What the host starts on: the set it runs, the person's allowed actions,
 * and the quarks on screen whatever any connection shows (a quark's tests'). */
export interface HostStart {
  readonly installed: readonly InstalledQuark[];
  readonly permissions?: Permissions;
  readonly seen?: readonly string[];
}

/** The state as published: a failure the host can't know of itself (its
 * endpoint didn't start, a change to it threw) stands over it until it is
 * cleared, as the host starts again. */
const published = (raw: MatterState, failure: string | undefined): MatterState =>
  failure === undefined ? raw : { ...raw, hostStatus: "failed", hostError: failure };

/**
 * What the host publishes, which everyone else reads: Matter's state, the set
 * the host runs, and the quarks on screen. Only the host's modules change it,
 * each change a new value. Those who must have acted on a change before it
 * returns (a run on a grant taken back, the gluons on a quark that stopped)
 * hear it through `Listeners`; what is only shown follows `state`.
 */
export class QuarkStates extends Context.Service<
  QuarkStates,
  {
    /** Matter's state as the window and agents read it. */
    readonly state: SubscriptionRef.SubscriptionRef<MatterState>;
    /** The state as the host has it, without a failure standing over it. */
    readonly raw: Effect.Effect<MatterState>;
    /** Changes the host's state and publishes it; those who hear it act first. */
    readonly update: (change: (state: MatterState) => MatterState) => Effect.Effect<void>;
    /** Stands `failure` over what the host publishes, or clears it. */
    readonly fail: (failure: string | undefined) => Effect.Effect<void>;
    /** Hears each publish, in the turn it is made. */
    readonly published: Listeners<MatterState>["heard"];
    /** The set the host runs: during a change, the next one from before its quarks start. */
    readonly installed: Ref.Ref<readonly InstalledQuark[]>;
    /** The installed quark a process's identity names, exactly: a request from
     * one removed or replaced since is refused. */
    readonly bound: (identity: QuarkIdentity) => Effect.Effect<InstalledQuark, CodedFailure>;
    /** The quarks with something on screen in some connection, by ID. */
    readonly seen: SubscriptionRef.SubscriptionRef<ReadonlySet<string>>;
    /** Says the quarks on screen in the asking connection, in place of those
     * it said before, until it ends; each run hears what is on screen in any
     * before this returns. */
    readonly setSeen: (ids: readonly string[]) => Effect.Effect<void, never, Connection>;
    /** Hears the quarks on screen as they change. */
    readonly seenHeard: Listeners<ReadonlySet<string>>["heard"];
    /** Says the person's allowed actions; each run holds them before this returns. */
    readonly setPermissions: (permissions: Permissions) => Effect.Effect<void>;
    /** Hears the person's allowed actions as they change. */
    readonly grantsHeard: Listeners<Permissions>["heard"];
  }
>()("@matter/QuarkStates") {
  static layer(start: HostStart): Layer.Layer<QuarkStates> {
    return Layer.effect(
      QuarkStates,
      Effect.gen(function* () {
        const first = initialState([...start.installed], start.permissions);
        const raw = yield* Ref.make(first);
        const failure = yield* Ref.make<string | undefined>(undefined);
        const state = yield* SubscriptionRef.make(first);
        const told = listeners<MatterState>();
        const seenTold = listeners<ReadonlySet<string>>();
        const grantsTold = listeners<Permissions>();
        const always: ReadonlySet<string> = new Set(start.seen);
        const seen = yield* SubscriptionRef.make(always);
        /** What every connection has on screen, together, told to the runs. */
        const union = (
          each: readonly (readonly [unknown, ReadonlySet<string>])[],
        ): Effect.Effect<void> =>
          Effect.gen(function* () {
            const next: ReadonlySet<string> = new Set([
              ...always,
              ...each.flatMap(([, ids]) => [...ids]),
            ]);
            yield* SubscriptionRef.set(seen, next);
            yield* seenTold.tell(next);
          });
        const shown: PerConnection<ReadonlySet<string>> = yield* perConnection<ReadonlySet<string>>(
          () => new Set(),
          () => Effect.flatMap(shown.all, union),
        );
        const publish = Effect.gen(function* () {
          const next = published(yield* Ref.get(raw), yield* Ref.get(failure));
          yield* SubscriptionRef.set(state, next);
          yield* told.tell(next);
        });
        const update = (change: (state: MatterState) => MatterState) =>
          Effect.andThen(Ref.update(raw, change), publish);
        const installed = yield* Ref.make(start.installed);
        return QuarkStates.of({
          state,
          raw: Ref.get(raw),
          update,
          fail: (why) => Effect.andThen(Ref.set(failure, why), publish),
          published: told.heard,
          installed,
          bound: (identity) =>
            Effect.flatMap(Ref.get(installed), (all) => {
              const quark = all.find((each) => sameIdentity(identityOf(each), identity));
              return quark ? Effect.succeed(quark) : Effect.fail(new InstallationNotRunning());
            }),
          seen,
          setSeen: (ids) =>
            Effect.andThen(
              shown.modify(() => [undefined, new Set(ids)] as const),
              Effect.flatMap(shown.all, union),
            ),
          seenHeard: seenTold.heard,
          setPermissions: (permissions) =>
            Effect.gen(function* () {
              yield* update((now) => ({ ...now, permissions }));
              // Before anything else the host sends after the change: a
              // confirmation answered later never reaches a quark ahead of an
              // allowed action turned off.
              yield* grantsTold.tell(permissions);
            }),
          grantsHeard: grantsTold.heard,
        });
      }),
    );
  }
}

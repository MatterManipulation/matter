import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { installingProgram, workingOf } from "../agent/bridge.ts";
import type {
  ComputerUpdateAnswer,
  ComputerUpdateAsked,
  ComputerUpdateRefusal,
  ComputerUpdateSaid,
} from "../contract/computer-paths.ts";
import { failureAccount } from "../sdk/errors.ts";
import { Updates } from "../updates/updates.ts";
import { Agent } from "./agent.ts";
import { UpdateDesk } from "./desks.ts";
import { QuarkChanges } from "./quark-changes.ts";

const agentsWorking = (agent: Agent["Service"]): Effect.Effect<number> =>
  Effect.map(
    Effect.all([SubscriptionRef.get(agent.view), SubscriptionRef.get(agent.activity)]),
    ([matter, quarks]) => workingOf(matter, quarks),
  );

export const installBusy = (agent: Agent["Service"], quarks: QuarkChanges["Service"]) =>
  Effect.map(
    Effect.all([SubscriptionRef.get(agent.view), SubscriptionRef.get(quarks.snapshot)]),
    ([view, snapshot]) => installingProgram(view) || snapshot.building.length > 0,
  );

/** Where the session that asked for an update stands: still paired and
 * let in, unpaired, or paired while Remote access is off. */
export type Asking = "paired" | "unpaired" | "closed";
/** What a press answers: what this computer says to a session still let in,
 * and to any other only where it stands. */
type Pressed = ComputerUpdateAnswer | Exclude<Asking, "paired">;

/**
 * What another of the person's computers may ask of this one's own updates,
 * before any socket (`COMPUTER_UPDATE_PATH`): what an update would meet, and
 * a restart into the release it names. Nothing else is taken from the
 * asker: no version to install, no address, no file. This computer checks
 * for a release itself, and restarts only while it still runs the release
 * the asker read (`from`) and only into exactly the one it asks (`to`), once
 * its own check has that ready, as Settings → General's Restart would take
 * it. One restart is taken once: a second press while it restarts answers
 * as the first did.
 */
export class RemoteUpdate extends Context.Service<
  RemoteUpdate,
  {
    readonly said: Effect.Effect<ComputerUpdateSaid>;
    /** `asking` says where the session that asked stands now. It is read
     * again before every answer and before the restart: the check may take
     * minutes, and one unpaired meanwhile, or let in no more as Remote access
     * was turned off, is told only that, and restarts nothing. */
    readonly press: (
      asked: ComputerUpdateAsked,
      asking: Effect.Effect<Asking>,
    ) => Effect.Effect<Pressed>;
    /** Whether a press was taken and this Matter restarts: who it is then
     * answers that it is restarting, so the asker tries again on its own pace. */
    readonly restarting: () => boolean;
  }
>()("@matter/RemoteUpdate") {
  /** Counting the agents working by `working`. */
  static readonly layerWith = (
    working: Effect.Effect<number>,
    updating: Effect.Effect<void> = Effect.void,
    clearUpdating: Effect.Effect<void> = Effect.void,
    installing = Effect.succeed(false),
  ) =>
    Layer.effect(
      RemoteUpdate,
      Effect.gen(function* () {
        const updates = yield* Updates;
        const desk = yield* UpdateDesk;
        const restarting = yield* Ref.make(false);
        const said = Effect.map(
          Effect.all([updates.view, working]),
          ([view, count]): ComputerUpdateSaid => ({ updates: view, working: count }),
        );
        const refused = (refusal: ComputerUpdateRefusal) =>
          Effect.map(said, (now): ComputerUpdateAnswer => ({ restarts: false, refusal, ...now }));
        return RemoteUpdate.of({
          said,
          restarting: () => Ref.getUnsafe(restarting),
          press: Effect.fn("RemoteUpdate.press")(function* (
            { from, to }: ComputerUpdateAsked,
            asking: Effect.Effect<Asking>,
          ) {
            /** `answer`, to a session still let in; to any other, only where it stands. */
            const told = (answer: Effect.Effect<ComputerUpdateAnswer>) =>
              Effect.flatMap(
                asking,
                (now): Effect.Effect<Pressed> => (now === "paired" ? answer : Effect.succeed(now)),
              );
            if (updates.release !== from) return yield* told(refused("changed"));
            // Its own check first: what it finds is all it restarts into.
            yield* updates.checkNow;
            const refusal = yield* updates.restartsInto(to).pipe(
              Effect.match({
                onFailure: (failure): ComputerUpdateRefusal =>
                  failure._tag === "UPDATE_OTHER_HOME" ? "otherFormat" : "notReady",
                onSuccess: () => undefined,
              }),
            );
            if (refusal) return yield* told(refused(refusal));
            // The check may have taken minutes: the asker may be gone since.
            const now = yield* asking;
            if (now !== "paired") return now;
            if (yield* installing) return yield* told(refused("busy"));
            if (yield* Ref.getAndSet(restarting, true)) return { restarts: true } as const;
            // Only acknowledge once the desktop accepts the restart; the quit
            // that follows stops quarks first, long after this reply is written.
            const accepted = yield* updating.pipe(
              Effect.andThen(desk.restart),
              Effect.as(true),
              Effect.catch((failure) =>
                clearUpdating.pipe(
                  Effect.andThen(Ref.set(restarting, false)),
                  Effect.andThen(
                    Effect.logError(
                      `Another computer's update couldn't restart Matter: ${failureAccount(failure)}`,
                    ),
                  ),
                  Effect.as(false),
                ),
              ),
            );
            return accepted ? ({ restarts: true } as const) : yield* told(refused("notReady"));
          }),
        });
      }),
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const agent = yield* Agent;
      const quarks = yield* QuarkChanges;
      return RemoteUpdate.layerWith(
        agentsWorking(agent),
        agent.updating,
        agent.clearUpdating,
        installBusy(agent, quarks),
      );
    }),
  );
}

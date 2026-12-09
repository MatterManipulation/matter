import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { QuarkAgentActivity } from "../agent/bridge.ts";
import type { AgentView } from "../agent/view.ts";
import type {
  ComputerUpdateAnswer,
  ComputerUpdateAsked,
  ComputerUpdateRefusal,
  ComputerUpdateSaid,
} from "../contract/computer-paths.ts";
import { UNDER_WAY } from "../contract/computers.ts";
import { failureAccount } from "../sdk/errors.ts";
import { Updates } from "../updates/updates.ts";
import { Agent } from "./agent.ts";
import { UpdateDesk } from "./desks.ts";

/** How many of this computer's agents are working now: Matter's agent, its
 * helpers counted as its work, each of the quarks' agents, and each helper
 * working or asking here for another computer's agent (`LinkedView`), which
 * a restart stops too. */
export const workingOf = (
  matter: AgentView | null,
  quarks: readonly Pick<QuarkAgentActivity, "activity">[],
): number =>
  [matter?.session?.activity, ...quarks.map((each) => each.activity)].filter(
    (activity) => activity !== undefined && UNDER_WAY.has(activity.state),
  ).length + (matter?.linked?.length ?? 0);
const agentsWorking = (agent: Agent["Service"]): Effect.Effect<number> =>
  Effect.map(
    Effect.all([SubscriptionRef.get(agent.view), SubscriptionRef.get(agent.activity)]),
    ([matter, quarks]) => workingOf(matter, quarks),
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
  ) =>
    Layer.effect(
      RemoteUpdate,
      Effect.gen(function* () {
        const updates = yield* Updates;
        const desk = yield* UpdateDesk;
        const scope = yield* Effect.scope;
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
            if (yield* Ref.getAndSet(restarting, true)) return { restarts: true } as const;
            // In the service's scope, so the asker going doesn't stop it. Its
            // answer is written long before the listener closes: the quit
            // that follows stops every quark first. A restart the desk
            // can't take leaves this Matter as it was, answering as before.
            yield* updating.pipe(
              Effect.andThen(desk.restart),
              Effect.catch((failure) =>
                clearUpdating.pipe(
                  Effect.andThen(Ref.set(restarting, false)),
                  Effect.andThen(
                    Effect.logError(
                      `Another computer's update couldn't restart Matter: ${failureAccount(failure)}`,
                    ),
                  ),
                ),
              ),
              Effect.forkIn(scope),
            );
            return { restarts: true } as const;
          }),
        });
      }),
    );

  static readonly layer = Layer.unwrap(
    Effect.map(Agent, (agent) =>
      RemoteUpdate.layerWith(agentsWorking(agent), agent.updating, agent.clearUpdating),
    ),
  );
}

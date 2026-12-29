// Quark agents opened again after their agent process ended: one fiber on
// the Clock, from a minimum delay doubling with jitter, a few tries.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import type { QuarkAgentChange, QuarkAgentSnapshot } from "../../agent/conversation-news.ts";
import type { QuarkAgentKey, QuarkAgentRequest } from "../../agent/protocol.ts";
import type { QuarkAgentOwner } from "../../agent/quark-sessions.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";

/** How Matter opens quark agents again after their agent process ends:
 * first after `firstMs`, doubling for each end within `stableMs` of a
 * reopen, until `tries` such ends leave each one failed. */
export const REOPEN = { firstMs: 1_000, stableMs: 60_000, tries: 3 };

type OpenRequest = Extract<QuarkAgentRequest, { op: "get" }>;
export interface OpenAgent {
  readonly owner: QuarkAgentOwner;
  readonly request: OpenRequest;
}

/** What main hears of quarks' agents: a change of one, or how one came out
 * that Matter opened again after the agent process ended. */
export type QuarkAgentEvent =
  | { type: "change"; change: QuarkAgentChange }
  | { type: "reopened"; owner: QuarkAgentKey; snapshot: QuarkAgentSnapshot }
  | { type: "reopen-failed"; owner: QuarkAgentKey; problem: Problem };

const reopenFailure = (report: string): Problem => ({
  code: "AGENT_REOPEN_FAILED",
  message: "Matter's agents restarted, and this agent couldn't be opened again",
  guidance: "Open it again; its journal is kept.",
  report,
});

/** The wait before try `tries`: exponential, from a minimum, with jitter. */
const reopenDelay = (tries: number, random: number) =>
  Duration.millis(REOPEN.firstMs * 2 ** (tries - 1) * (1 + random / 2));

/** How an open fails: the agent process's answer or its end, or its quark stopping. */
type OpenFailure = import("./failures.ts").AskFailure | import("./failures.ts").AgentsUnavailable;

export interface ReopenPort {
  /** Every quark agent open now, by name, as its quark last opened it. */
  readonly open: Effect.Effect<ReadonlyMap<string, OpenAgent>>;
  /** Opens one again, as its quark's own request would. */
  readonly reopenOne: (agent: OpenAgent) => Effect.Effect<QuarkAgentSnapshot, OpenFailure>;
  /** It opened again: what it was told and didn't write goes to it again. */
  readonly reopened: (owner: QuarkAgentKey) => Effect.Effect<void>;
  readonly tell: (event: QuarkAgentEvent) => Effect.Effect<void>;
}

const keyOf = ({ installation, key }: QuarkAgentKey): QuarkAgentKey => ({ installation, key });

/** Opens again, in a new agent process, every quark agent the last one had
 * open, and says how each came out. One whose quark closed or deleted it
 * meanwhile says nothing; one that can't be opened stays failed, with why,
 * until its quark opens it. */
const reopenAll = Effect.fn("Agent.reopenAll")(function* (port: ReopenPort) {
  const agents = [...(yield* port.open)];
  yield* Effect.forEach(
    agents,
    ([name, agent]) =>
      Effect.gen(function* () {
        const owner = keyOf(agent.owner);
        const outcome: QuarkAgentEvent = yield* port.reopenOne(agent).pipe(
          Effect.map((snapshot): QuarkAgentEvent => ({ type: "reopened", owner, snapshot })),
          Effect.catch((error) =>
            Effect.succeed<QuarkAgentEvent>({
              type: "reopen-failed",
              owner,
              problem: reopenFailure(problemOf(error).message),
            }),
          ),
        );
        if ((yield* port.open).get(name)?.request !== agent.request) return;
        if (outcome.type === "reopened") yield* port.reopened(agent.owner);
        yield* port.tell(outcome);
      }),
    { concurrency: "unbounded", discard: true },
  );
});

/**
 * After an agent process ended with quark agents open (`deaths` hears each
 * end): opens them again after `reopenDelay`, holding `reopening` while it
 * does, then waits a quiet `stableMs`. An end within it is one more try;
 * past `tries`, each agent stays failed, so a process that can't keep
 * running isn't started in a loop. An end while they were being opened
 * leaves them failed with no second try. `from` is the first try's count,
 * and `now` skips its wait, as a restart the person asked for does.
 */
export const reopening = Effect.fn("Agent.reopening")(function* (
  port: ReopenPort,
  deaths: Queue.Queue<void>,
  reopen: <A, E>(step: Effect.Effect<A, E>) => Effect.Effect<A, E>,
  from = 1,
  now = false,
) {
  for (let tries = from; ; tries++) {
    if ((yield* port.open).size === 0) return;
    if (tries > REOPEN.tries) {
      for (const { owner } of (yield* port.open).values())
        yield* port.tell({
          type: "reopen-failed",
          owner: keyOf(owner),
          problem: reopenFailure("its agent process kept stopping"),
        });
      return;
    }
    if (!(now && tries === from)) yield* Effect.sleep(reopenDelay(tries, yield* Random.next));
    yield* reopen(reopenAll(port));
    yield* Queue.clear(deaths);
    const died = yield* Queue.take(deaths).pipe(
      Effect.timeoutOption(Duration.millis(REOPEN.stableMs)),
    );
    if (died._tag === "None") return;
  }
});

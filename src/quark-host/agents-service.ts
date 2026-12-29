import { randomUUID } from "node:crypto";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { type AgentJournal, type AgentNews, agentSnapshotSchema } from "../sdk/agent-entries.ts";
import { AgentJournalKeeper, keptWhereEqual } from "../sdk/agent-journal.ts";
import { agentStampOf } from "../sdk/agent-stamp.ts";
import {
  type AgentState,
  type AgentStatus,
  agentEngineOptionsSchema,
  agentStateSchema,
  agentStatusOf,
} from "../sdk/agent-state.ts";
import { type AgentDescriptor, type AgentEngine, AgentEngineChoice } from "../sdk/agents.ts";
import {
  type Agents,
  Call,
  type QuarkAgent,
  type QuarkAgentDescriptor,
} from "../sdk/backend/services.ts";
import { type MatterFailure, matterFailureOf } from "../sdk/coded-error.ts";
import { AgentForkRefused, arrivedFailure } from "../sdk/failures.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import type { ReadonlyValue } from "../sdk/readonly-value.ts";
import type { AgentsRequest } from "./agents-broker.ts";
import { whileCalled } from "./call-life.ts";
import { isFailure, type Native, type World } from "./quark-natives.ts";

const opened = Schema.Struct({ seq: Schema.Finite, state: agentStateSchema });
type Journal = SubscriptionRef.SubscriptionRef<{ value: AgentJournal; news: AgentNews }>;

/** Where an agent the run opened stands, as of the journal sequence it was
 * read at; no status yet while its first open is asked. */
interface Standing {
  readonly seq: number;
  readonly status?: AgentStatus;
}
/** `before`'s own status where nothing in it changed: main sends the state
 * with every batch of words, and `sameStatuses` compares by identity. */
const standingAt = (
  { seq, state }: { seq: number; state: AgentState },
  before: Standing | undefined,
): Standing => {
  const status = agentStatusOf(state);
  return { seq, status: before?.status ? keptWhereEqual(before.status, status) : status };
};
const statusesOf = (all: ReadonlyMap<string, Standing>): ReadonlyMap<string, AgentStatus> =>
  new Map([...all].flatMap(([key, { status }]) => (status ? [[key, status] as const] : [])));
const sameStatuses = (a: ReadonlyMap<string, AgentStatus>, b: ReadonlyMap<string, AgentStatus>) =>
  a.size === b.size && [...a].every(([key, status]) => b.get(key) === status);

/**
 * A quark's own agents, for one run. Conversations belong to the person:
 * releasing a run never deletes or stops one. Opening one reads no journal;
 * the run keeps where each it opened stands, from what the open answered and
 * main's news after it, which is all a list of them draws.
 */
export const agentsOf = Effect.fn("Agents.make")(function* (native: Native, world: World) {
  /** Main's answer about an agent, failing as main refused: one of `declares`
   * as its own class, any other of Matter's with main's code and words. What
   * is asked is read, never changed: a value kept in state may be sent. */
  const ask = <Declared extends MatterFailure = never>(
    request: ReadonlyValue<AgentsRequest>,
    declares?: Schema.Codec<Declared, unknown>,
  ) =>
    native.Agents({ request }).pipe(
      Effect.catch((failure) =>
        isFailure(failure) && failure.code !== undefined
          ? Effect.fail(arrivedFailure(declares, failure) as Declared | MatterFailure)
          : Effect.die(failure),
      ),
      Effect.timeoutOrElse({
        duration: Duration.millis(QUARK_LIMITS.callMs),
        orElse: () =>
          Effect.fail(
            matterFailureOf({
              code: "AGENT_REQUEST_TIMEOUT",
              message:
                "Matter didn't answer about the agent in time; the outcome is unknown and what was asked may still have happened.",
            }),
          ),
      }),
      Effect.map(({ value }) => value),
    );

  // An open's answer and main's news reach the run on fibers of their own, in
  // either order: each carries its journal sequence, and the newer stands.
  const standings = yield* SubscriptionRef.make<ReadonlyMap<string, Standing>>(new Map());
  const stand = (key: string, next: (before: Standing | undefined) => Standing | undefined) =>
    SubscriptionRef.update(standings, (all) => {
      const before = all.get(key);
      const after = next(before);
      if (after === before) return all;
      const changed = new Map(all);
      if (after) changed.set(key, after);
      else changed.delete(key);
      return changed;
    });
  // News is of an agent this run is opening or opened: none brings back one
  // it deleted, and none before its open's answer is lost.
  const news = yield* PubSub.subscribe(world.agentNews);
  yield* Stream.fromSubscription(news).pipe(
    Stream.runForEach((event) =>
      stand(event.key, (before) => {
        if (!before) return before;
        // Numbered afresh, in a new agent process.
        if (event.type === "reopened") return standingAt(event.snapshot, before);
        if (event.type === "change")
          return event.change.state && event.change.seq > before.seq
            ? standingAt({ seq: event.change.seq, state: event.change.state }, before)
            : before;
        // Matter couldn't open it again: it stands as it did, with why.
        return before.status
          ? { ...before, status: { ...before.status, problem: event.problem.message } }
          : before;
      }),
    ),
    Effect.forkScoped,
  );

  const journalIn = Effect.fn("Agents.journal")(function* (key: string) {
    // Subscribe before asking: news can arrive before the snapshot.
    const changes = yield* PubSub.subscribe(world.agentNews);
    const keeper = new AgentJournalKeeper();
    const snapshot = yield* ask({ op: "get", key }).pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(agentSnapshotSchema)(value).pipe(Effect.orDie),
      ),
    );
    keeper.read(snapshot);
    const journal: Journal = yield* SubscriptionRef.make({
      value: { state: snapshot.state, entries: snapshot.entries } as AgentJournal,
      news: { reset: true } as AgentNews,
    });
    yield* Stream.fromSubscription(changes).pipe(
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          if (event.key !== key) return;
          const said =
            event.type === "change"
              ? keeper.changed(event.change)
              : event.type === "reopened"
                ? keeper.read(event.snapshot)
                : keeper.failed(event.problem);
          const value = keeper.value;
          if (said && value) yield* SubscriptionRef.set(journal, { value, news: said });
        }),
      ),
      Effect.forkScoped,
    );
    return journal;
  });

  /** The agent's journal, kept from its snapshot and the news after it, in a
   * scope of its own under `scope`: read when a handle's `changes` or `read`
   * first asks. A read that fails leaves nothing listening. */
  const journalOf = (key: string, scope: Scope.Scope) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const own = yield* Scope.fork(scope);
        return yield* restore(journalIn(key)).pipe(
          Scope.provide(own),
          Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(own, exit) : Effect.void)),
        );
      }),
    );
  const open = Effect.fn("Agents.open")(function* (
    key: string,
    descriptor?: Omit<QuarkAgentDescriptor, "key">,
  ) {
    const scope = yield* Effect.scope;
    // Listed from the asking on, so news that outruns the answer counts.
    yield* stand(key, (before) => before ?? { seq: -1 });
    const answer = yield* ask({ op: "open", key, ...(descriptor ? { descriptor } : {}) }).pipe(
      Effect.flatMap((value) => Schema.decodeUnknownEffect(opened)(value).pipe(Effect.orDie)),
      // An agent that never opened is in no list.
      Effect.onError(() => stand(key, (before) => (before?.status ? before : undefined))),
    );
    yield* stand(key, (before) =>
      before?.status && before.seq >= answer.seq ? before : standingAt(answer, before),
    );
    // Read once, by whoever first asks; a read that failed is asked again.
    const kept = yield* Ref.make<Journal | undefined>(undefined);
    const reading = yield* Semaphore.make(1);
    const journal = reading.withPermit(
      Effect.gen(function* () {
        const known = yield* Ref.get(kept);
        if (known) return known;
        const read = yield* journalOf(key, scope);
        yield* Ref.set(kept, read);
        return read;
      }),
    );
    const handle: QuarkAgent = {
      key,
      fork: Effect.fn("Agents.fork")(function* ({ turn, ...into }) {
        yield* ask({ op: "fork", key, turn, into }, AgentForkRefused);
        return yield* open(into.key);
      }),
      tell: Effect.fn("Agents.tell")(function* (message) {
        const { from, ...body } = typeof message === "string" ? { text: message } : message;
        yield* ask({
          op: "send",
          key,
          message: {
            ...body,
            id: body.id ?? randomUUID(),
            // What Matter stamped of the writer, never its address.
            from: { kind: "quark", ...(from ? { writer: agentStampOf(from) } : {}) },
          },
        });
      }),
      send: Effect.fn("Agents.send")(function* (message) {
        yield* ask({ op: "send", key, message: { ...message, from: { kind: "person" } } });
      }),
      stop: Effect.fn("Agents.stop")(function* () {
        yield* ask({ op: "stop", key });
      }),
      retry: Effect.fn("Agents.retry")(function* () {
        yield* ask({ op: "retry", key });
      }),
      setOption: Effect.fn("Agents.setOption")(function* (option, value) {
        yield* ask({ op: "set-option", key, option, value });
      }),
      switchEngine: Effect.fn("Agents.switchEngine")(function* (engine, model) {
        yield* ask({ op: "switch-engine", key, engine, ...(model === undefined ? {} : { model }) });
      }),
      answerQuestion: Effect.fn("Agents.answerQuestion")(function* (question, answers) {
        const call = yield* Call;
        yield* whileCalled(call, "QuarkAgent.answerQuestion");
        yield* ask({ op: "answer-question", key, question, answers, call: call.id });
      }),
      delete: Effect.fn("Agents.delete")(function* () {
        yield* ask({ op: "delete", key });
        yield* stand(key, () => undefined);
      }),
      changes: Stream.unwrap(Effect.map(journal, SubscriptionRef.changes)),
      read: Effect.fn("Agents.read")(function* (page) {
        if (!Number.isSafeInteger(page) || page < 0)
          return yield* Effect.fail(
            matterFailureOf({
              code: "INVALID_INPUT",
              message: "Choose a nonnegative whole journal page.",
            }),
          );
        const { value } = yield* SubscriptionRef.get(yield* journal);
        return value.entries.slice(page * 100, (page + 1) * 100);
      }),
    };
    return handle;
  });
  return {
    engines: ask({ op: "engines" }).pipe(
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(Schema.Array(AgentEngineChoice))(value).pipe(Effect.orDie),
      ),
      Effect.withSpan("Agents.engines"),
    ),
    list: ask({ op: "list" }).pipe(
      Effect.map(
        (value) =>
          value as readonly { key: string; descriptor: AgentDescriptor; engine: AgentEngine }[],
      ),
    ),
    options: Effect.fn("Agents.options")(function* (engine) {
      return yield* ask({ op: "options", engine }).pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(agentEngineOptionsSchema)(value).pipe(Effect.orDie),
        ),
      );
    }),
    open: ({ key, ...descriptor }) => open(key, descriptor),
    statuses: SubscriptionRef.changes(standings).pipe(
      Stream.map(statusesOf),
      Stream.changesWith(sameStatuses),
    ),
  } satisfies Pick<typeof Agents.Service, "open" | "list" | "options" | "engines" | "statuses">;
});

import { randomBytes } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as MutableRef from "effect/MutableRef";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { CallShows } from "../agent/protocol.ts";
import { listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { ConfirmationDecision } from "../sdk/confirmations.ts";
import { type ConversationAddress, targetKey } from "../sdk/conversations.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { codedFailureIn, failureContent, jsonContent } from "../sdk/mcp-results.ts";
import { isThrown } from "../unmoved.ts";
import { boundedResult } from "./answer-size.ts";
import { type Caller, sameCaller } from "./callers.ts";
import { makeDeadlineWheel } from "./deadline-wheel.ts";
import type { PersonTurns, ToRead } from "./person-turns.ts";

/** How a task stands: running, or waiting for the person while a
 * confirmation of it is open, until it ends one of five ways. */
type TaskStatus =
  | "running"
  | "waiting"
  | "done"
  | "failed"
  | "declined"
  | "cancelled"
  | "interrupted";
type Ended = Exclude<TaskStatus, "running" | "waiting">;

/** One agent tool call that answered with a task and goes on in Matter. */
export interface Task {
  id: string;
  /** Whose tool it is: a quark, or Matter. */
  owner: { id: string; title: string };
  tool: string;
  caller: Caller;
  status: TaskStatus;
  startedAt: number;
  endedAt?: number;
  /** The call's own answer, once it has ended by itself. */
  result?: CallToolResult;
  /** What its call shows, once it finished with its own answer. */
  shown?: CallShows;
  /** What its agent may read while the person decides. */
  toRead?: ToRead;
}
/** What a call is, before it is a task. */
/** A call as Tasks runs it: whose, its tool, its caller, and whether it
 * only reads, which says how a refusal of its answer reads; a write unless
 * it says so, as a tool is. */
type TaskCall = Pick<Task, "owner" | "tool" | "caller"> & {
  readonly effect?: "read" | "write";
  /** The turn of its agent's conversation the call is made in, read as it
   * becomes a task, while that turn still waits on it. */
  readonly turn?: Effect.Effect<string | null>;
};

/** How a call came out: its own answer (a refusal included), or the task it
 * became, which goes on. */
export type CallOutcome =
  | { kind: "answer"; result: CallToolResult }
  | { kind: "task"; task: Pick<Task, "id" | "status" | "toRead" | "caller"> };

/** A call's outcome as its MCP result: the answer, or the task's envelope. */
export function toolResult(outcome: CallOutcome): CallToolResult {
  if (outcome.kind === "answer") return outcome.result;
  const { id, status, toRead, caller } = outcome.task;
  return jsonContent({
    ok: true,
    task: id,
    status,
    ...toRead,
    guidance:
      caller.kind !== "outside"
        ? "Carry on: the result comes to you as a message from Matter."
        : `Carry on; check it with ${MATTER_TOOLS.task}.`,
  });
}

/** Matter quit before the call began: it never ran. */
export class MatterQuitting extends matterFailure<MatterQuitting>()("MATTER_QUITTING", {
  message: "Matter is quitting; nothing was run.",
  guidance: "Call again once Matter runs.",
}) {}
/** Matter quit while the call ran, before it was a task. */
class MatterQuit extends matterFailure<MatterQuit>()("MATTER_QUITTING", {
  message: "Matter quit while this call ran; whether it took effect is unknown.",
  guidance: "Check what it was meant to change before calling it again.",
}) {}
const KEPT_GUIDANCE =
  "Matter keeps a task for an hour after it ends, and none from before it last started.";
/** No task of that ID answers this agent. */
export class UnknownTask extends matterFailure<UnknownTask>()("UNKNOWN_TASK", {
  fields: { task: Schema.String },
  unsent: ["task"],
  message: "That task isn't available.",
  agentGuidance: ({ task }) => `${KEPT_GUIDANCE}\nNo task ${task}.`,
}) {}
const CHECK_GUIDANCE = "Check what it was meant to change before calling it again.";
/** Cancelled; `left` where its call's cancel couldn't be confirmed where it
 * went on, in the call's own words. */
export class TaskCancelled extends matterFailure<TaskCancelled>()("TASK_CANCELLED", {
  fields: { task: Schema.String, left: Schema.optionalKey(Schema.String) },
  unsent: ["task", "left"],
  message: ({ left }) =>
    left
      ? `The task was cancelled here. ${left}`
      : "The task was cancelled; it may have taken effect before it stopped.",
  agentGuidance: ({ task, left }) =>
    left
      ? `Task ${task} was cancelled here. ${left}`
      : `${CHECK_GUIDANCE}\nTask ${task} was cancelled; it may have taken effect before it stopped.`,
}) {}
export class TaskInterrupted extends matterFailure<TaskInterrupted>()("TASK_INTERRUPTED", {
  fields: { task: Schema.String },
  unsent: ["task"],
  message: "Matter quit while the task ran; whether it took effect is unknown.",
  agentGuidance: ({ task }) =>
    `${CHECK_GUIDANCE}\nMatter quit while task ${task} ran; whether it took effect is unknown.`,
}) {}
export class TaskEnded extends matterFailure<TaskEnded>()("TASK_ENDED", {
  fields: { task: Schema.String, status: Schema.String },
  unsent: ["task", "status"],
  message: "The task has already ended.",
  guidance: "Open the task to see its result.",
  agentGuidance: ({ task, status }) =>
    `${MATTER_TOOLS.task} gives its result.\nTask ${task} has already ended (${status}).`,
}) {}

/** How long an agent's call runs before it answers with a task and goes on:
 * as long as a call with no deadline of its own may run, so such a call ends
 * by its deadline, never as a task for its time. */
const TASK_AFTER_MS = QUARK_LIMITS.callMs;

/** Finished tasks are kept this long, and at most this many. */
const KEPT_MS = 60 * 60_000;
const KEPT_AT_MOST = 200;

/** What a call whose work goes on elsewhere gives its task from the moment
 * it is asked there: how its stop there went, settled however the call ends
 * and bounded by the stop's own bound, as words where that place didn't
 * confirm it (what is left), else none. The call itself sends the stop as it
 * is interrupted; the task only records how it went. */
export type StopThere = (said: Effect.Effect<string | undefined>) => void;

/** What a call's turns with the person have said so far: the call's own,
 * written by its `PersonTurns` as they come. */
interface Turns {
  readonly asking: boolean;
  readonly answered?: ConfirmationDecision;
  readonly toRead?: ToRead;
}

/** A task as Matter keeps it: its record, its call's turns, and its end. */
interface Kept {
  readonly task: Omit<Task, "status" | "toRead"> & {
    readonly ended?: Ended;
    /** Its cancel's words where its stop elsewhere wasn't confirmed. */
    readonly left?: string;
  };
  readonly turns: MutableRef.MutableRef<Turns>;
  /** The turn of its agent's conversation it was made in, where it has one. */
  readonly turn: string | null;
  /** Its stop elsewhere, once its call has one (`StopThere`). */
  readonly there: MutableRef.MutableRef<Effect.Effect<string | undefined> | undefined>;
  readonly done: Deferred.Deferred<void>;
  /** Once its call has ended and, cancelled, how its stop elsewhere went is
   * recorded (`left`): what its cancel's answer and its reads wait for. */
  readonly settled: Deferred.Deferred<void>;
}

/** Hears how a task's call ended: its answer, a cancel's refusal included,
 * and whether it finished; answers what its report shows. */
type HeardEnd<R> = (
  result: CallToolResult,
  done: boolean,
) => Effect.Effect<CallShows | undefined, never, R>;

/** A kept task as its agent and listeners read it. */
const taskOf = ({ task: { ended, left: _left, ...task }, turns }: Kept): Task => {
  const { asking, toRead } = MutableRef.get(turns);
  return {
    ...task,
    status: ended ?? (asking ? "waiting" : "running"),
    ...(toRead ? { toRead } : {}),
  };
};

/** How a call that ended by itself ended: from its answer, and from the
 * person's last answer to it, which Matter saw itself. A call that failed
 * after the person declined was declined, whatever its quark calls that. */
function endOf(result: CallToolResult, answered: ConfirmationDecision | undefined): Ended {
  if (!codedFailureIn(result) && !result.isError) return "done";
  return answered === "cancelled" ? "declined" : "failed";
}

/** A call's end as its agent reads it: its answer, or how it failed. A call's
 * fiber ends in Tasks' scope, where no one else hears it: what it died of is
 * answered here, as the endpoint answers a request's. Interrupted, it ran
 * (`began`) or never did: Matter quit. */
const answerOf = (exit: Exit.Exit<CallToolResult, unknown>, began: boolean): CallToolResult =>
  Exit.isSuccess(exit)
    ? exit.value
    : failureContent(
        Cause.hasInterruptsOnly(exit.cause)
          ? began
            ? new MatterQuit()
            : new MatterQuitting()
          : said(Cause.squash(exit.cause)),
      );

/** What a call failed with, as its owner said it: what code not yet an
 * Effect threw, as it threw it. */
const said = (failure: unknown) => (isThrown(failure) ? failure.error : failure);

/**
 * Matter's tasks, in memory: agent tool calls that answer with a task ID and
 * go on while the agent carries on. A call runs as a fiber in Tasks' scope
 * from its start, and becomes a task once it has run `afterMs`, or the moment
 * it asks the person something. Tasks don't outlive Matter: closing the scope
 * ends the ones running as interrupted, told to no one.
 */
export class Tasks extends Context.Service<
  Tasks,
  {
    /**
     * Runs one agent tool call, from its start to its end, as a fiber of
     * Tasks'. It answers with the call's own result when the call ends first;
     * otherwise with the task it becomes, once it has run `afterMs` or starts
     * waiting for the person, and the call goes on. Until then, interrupting
     * this ends the call; after, cancelling the task does. `deadlineMs` is the
     * call's own deadline, which becoming a task never extends: a call it ends
     * by `afterMs` becomes a task only by asking the person. `ended` hears how
     * a task's call ended, by itself or cancelled by its agent: its answer,
     * whether it finished (`done`), and answers what its report shows.
     */
    readonly answer: <E, R>(
      call: TaskCall,
      run: (turns: PersonTurns, there: StopThere) => Effect.Effect<CallToolResult, E, R>,
      deadlineMs: number,
      ended?: HeardEnd<R>,
    ) => Effect.Effect<CallOutcome, never, R>;
    /** `matter_task` by `by`: how its task stands, then its call's own answer
     * once it has ended by itself. */
    readonly status: (
      id: string,
      by: Caller,
    ) => Effect.Effect<CallToolResult, UnknownTask | TaskCancelled | TaskInterrupted>;
    /** `matter_task_cancel` by `by`: its task's call is interrupted, as a
     * cancelled request's is, and a request of it waiting for the person
     * leaves the queue. Its agent asked, so nothing tells it. A call that
     * goes on elsewhere answers once its stop there has (`StopThere`), saying
     * what is left where it wasn't confirmed, as its read says after. */
    readonly cancel: (
      id: string,
      by: Caller,
    ) => Effect.Effect<CallToolResult, UnknownTask | TaskEnded>;
    /** Cancels every task not ended whose agent `of` holds, as its agent's
     * own cancel does: what a computer unpaired here started. For main. */
    readonly cancelOf: (of: (caller: Caller) => boolean) => Effect.Effect<void>;
    /** Cancels, as its agent's own cancel does, every task waiting on the
     * person now whose agent and turn `of` holds: what the person stopped
     * raised, or an outside session that closed. Its card goes, writing and
     * running nothing. For main. */
    readonly cancelWaiting: (
      of: (caller: Caller, turn: string | null) => boolean,
    ) => Effect.Effect<void>;
    /** How the task `id` of `by` stands while it goes on: none once it has
     * ended, and for a task that isn't `by`'s. */
    readonly going: (id: string, by: Caller) => Effect.Effect<"running" | "waiting" | undefined>;
    /** Once the task `id` has ended, however it ended; at once for one Matter
     * doesn't have. For main and tests: no agent's call reaches it. */
    readonly ended: (id: string) => Effect.Effect<void>;
    /** Hears, for the scope it is asked in, every task that ends by itself,
     * once: not those Matter's quitting ends, nor those their agent cancels. */
    readonly heard: (listener: (task: Task) => void) => Effect.Effect<void, never, Scope.Scope>;
    /** The agent conversations that have a task still running or waiting: each
     * by its address, derived from the live tasks kept here. */
    readonly working: SubscriptionRef.SubscriptionRef<readonly ConversationAddress[]>;
  }
>()("@matter/Tasks") {
  /** Tasks whose calls become tasks after `afterMs`. */
  static readonly layerAfter = (afterMs: number): Layer.Layer<Tasks> =>
    Layer.effect(Tasks, makeTasks(afterMs));
  static readonly layer: Layer.Layer<Tasks> = Tasks.layerAfter(TASK_AFTER_MS);
}

/** Each live agent conversation by its life: a quark agent's record stays part
 * of its key, so one made again under the same key never inherits an earlier
 * life's running tasks. */
const addressKey = (address: ConversationAddress): string =>
  address.kind === "quark"
    ? JSON.stringify(["quark", address.installation, address.key, address.record])
    : targetKey(address);

const activeAgents = (all: ReadonlyMap<string, Kept>): readonly ConversationAddress[] => {
  const seen = new Map<string, ConversationAddress>();
  for (const { task } of all.values()) {
    if (task.ended || task.caller.kind !== "agent") continue;
    seen.set(addressKey(task.caller.conversation), task.caller.conversation);
  }
  return [...seen.values()];
};

const sameWorking = (
  a: readonly ConversationAddress[],
  b: readonly ConversationAddress[],
): boolean => {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(addressKey));
  return b.every((each) => keys.has(addressKey(each)));
};

function makeTasks(afterMs: number) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const wheel = yield* makeDeadlineWheel;
    // Each task's call, by the task's ID, from the moment it is one.
    const running = yield* FiberMap.make<string, CallToolResult, unknown>();
    const kept = yield* Ref.make<ReadonlyMap<string, Kept>>(new Map());
    const working = yield* SubscriptionRef.make<readonly ConversationAddress[]>([]);
    const told = listeners<Task>();
    const publishWorking = Effect.gen(function* () {
      const next = activeAgents(yield* Ref.get(kept));
      if (sameWorking(yield* SubscriptionRef.get(working), next)) return;
      yield* SubscriptionRef.set(working, next);
    });

    /** Records `id`'s end, unless it has one: answers whether it did. */
    const end = (id: string, ended: Ended, more: Pick<Task, "result" | "shown"> = {}) =>
      Effect.gen(function* () {
        const endedAt = yield* Clock.currentTimeMillis;
        const now = yield* Ref.modify(
          kept,
          (all): [Kept | undefined, ReadonlyMap<string, Kept>] => {
            const was = all.get(id);
            if (!was || was.task.ended) return [undefined, all];
            const next: Kept = { ...was, task: { ...was.task, ended, endedAt, ...more } };
            return [next, new Map(all).set(id, next)];
          },
        );
        return now;
      });
    /** Records `id`'s end as its call's own stopping, told to no one. */
    const stopped = (id: string, ended: "cancelled" | "interrupted") =>
      Effect.flatMap(end(id, ended), (now) =>
        now ? Effect.andThen(publishWorking, Deferred.succeed(now.done, undefined)) : Effect.void,
      );

    // Quitting: each task still running is recorded interrupted, told to no
    // one. Its call's fiber is interrupted by the scope's own close, before
    // or after this, and its end finds the task recorded either way.
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Ref.get(kept), (all) =>
        Effect.forEach([...all.keys()], (id) => stopped(id, "interrupted"), { discard: true }),
      ),
    );

    /** Forgets finished tasks past their hour, and the oldest past the cap. */
    const prune = Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Ref.update(kept, (all) => {
        const finished = [...all.values()].filter(({ task }) => task.endedAt !== undefined);
        const gone = finished.filter(
          ({ task }, index) =>
            now - (task.endedAt ?? now) > KEPT_MS || finished.length - index > KEPT_AT_MOST,
        );
        if (!gone.length) return all;
        const left = new Map(all);
        for (const { task } of gone) left.delete(task.id);
        return left;
      }),
    );

    /** The task `id`, for `by`: the agent it answers. To any other agent it
     * is no task at all, as one Matter never had: an ID alone reads and
     * cancels nothing. */
    const known = (id: string, by: Caller) =>
      Effect.gen(function* () {
        yield* prune;
        const found = (yield* Ref.get(kept)).get(id);
        if (!found || !sameCaller(by, found.task.caller))
          return yield* Effect.fail(new UnknownTask({ task: id }));
        return found;
      });

    const newId = Effect.map(Ref.get(kept), (all) => {
      let id: string;
      do id = `t-${randomBytes(4).toString("hex")}`;
      while (all.has(id));
      return id;
    });

    /** Cancelled, how the task `id`'s stop elsewhere went, recorded once: its
     * call has ended, so what it settled it with answers at once. */
    const recordLeft = (id: string) =>
      Effect.gen(function* () {
        const now = (yield* Ref.get(kept)).get(id);
        const said = now?.task.ended === "cancelled" ? MutableRef.get(now.there) : undefined;
        const left = said ? yield* said : undefined;
        if (left)
          yield* Ref.update(kept, (all) => {
            const was = all.get(id);
            return was ? new Map(all).set(id, { ...was, task: { ...was.task, left } }) : all;
          });
        return left;
      });

    /** What is left where the task went on elsewhere, cancelled: once its
     * own end has recorded it, where it has a stop there; else nothing. */
    const leftOf = (found: Kept) =>
      Effect.gen(function* () {
        if (!MutableRef.get(found.there)) return undefined;
        yield* Deferred.await(found.settled);
        return (yield* Ref.get(kept)).get(found.task.id)?.task.left;
      });

    /** The call `fiber` ran on as the task `id`: its end recorded and told. */
    const followed = <R>(
      id: string,
      fiber: Fiber.Fiber<CallToolResult, unknown>,
      turns: MutableRef.MutableRef<Turns>,
      settled: Deferred.Deferred<void>,
      ended: HeardEnd<R> | undefined,
    ) =>
      Effect.gen(function* () {
        const exit = yield* Fiber.await(fiber);
        // Cancelled, however its call ended after: how its stop elsewhere
        // went, recorded here alone, before anyone waiting reads it.
        const left = yield* recordLeft(id);
        yield* Deferred.succeed(settled, undefined);
        // Ended by its cancel or Matter's quit, which recorded it; a call
        // that ended interrupted otherwise is recorded so too, told to no one.
        // Its agent's cancel is heard where the call shows.
        if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
          if ((yield* Ref.get(kept)).get(id)?.task.ended === "cancelled" && ended)
            yield* ended(
              failureContent(new TaskCancelled({ task: id, ...(left ? { left } : {}) })),
              false,
            );
          return yield* stopped(id, "interrupted");
        }
        if ((yield* Ref.get(kept)).get(id)?.task.ended) return;
        const result = answerOf(exit, true);
        const status = endOf(result, MutableRef.get(turns).answered);
        const shown = ended ? yield* ended(result, status === "done") : undefined;
        // Recorded, told and read as ended as one: Matter quitting between
        // would leave it ended with no end anyone hears.
        yield* Effect.uninterruptible(
          Effect.gen(function* () {
            const now = yield* end(id, status, {
              result,
              ...(status === "done" && shown ? { shown } : {}),
            });
            yield* prune;
            if (!now) return;
            // Told before it reads as ended: whoever awaits its end finds it told.
            yield* told.tell(structuredClone(taskOf(now)));
            yield* publishWorking;
            yield* Deferred.succeed(now.done, undefined);
          }),
        );
      }).pipe(Effect.ensuring(Deferred.succeed(settled, undefined)));

    const answer = <E, R>(
      call: TaskCall,
      run: (turns: PersonTurns, there: StopThere) => Effect.Effect<CallToolResult, E, R>,
      deadlineMs: number,
      ended?: HeardEnd<R>,
    ): Effect.Effect<CallOutcome, never, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const turns = MutableRef.make<Turns>({ asking: false });
          const there = MutableRef.make<Effect.Effect<string | undefined> | undefined>(undefined);
          // Its first turn asking the person, or `afterMs` run: a task now.
          const becomes = yield* Deferred.make<void>();
          // Started at all: one Matter quit before never ran.
          const began = yield* Deferred.make<void>();
          const heard: PersonTurns = (turn, toRead) => {
            MutableRef.update(turns, (now) => ({
              asking: turn === "asking",
              answered: turn === "asking" ? now.answered : turn,
              toRead: toRead ?? now.toRead,
            }));
            if (turn === "asking") Deferred.doneUnsafe(becomes, Effect.void);
          };
          // Bounded as it ends, so a task's answer is as a direct one is.
          const fiber = yield* Effect.forkIn(
            Effect.andThen(
              Deferred.succeed(began, undefined),
              Effect.map(
                run(heard, (said) => MutableRef.set(there, said)),
                (result) => boundedResult(call.tool, call.effect ?? "write", result),
              ),
            ),
            scope,
          );
          const first = yield* restore(
            Effect.scoped(
              Effect.gen(function* () {
                if (deadlineMs > afterMs)
                  yield* wheel.deadline(afterMs, Deferred.done(becomes, Exit.void));
                return yield* Effect.raceFirst(
                  Fiber.await(fiber),
                  Effect.as(Deferred.await(becomes), "task" as const),
                );
              }),
            ),
          ).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
          if (first !== "task")
            return { kind: "answer", result: answerOf(first, yield* Deferred.isDone(began)) };
          // Matter is quitting: a call it stops never becomes a task, whatever
          // it does as it stops.
          if (scope.state._tag === "Closed") {
            yield* Fiber.interrupt(fiber);
            return { kind: "answer", result: answerOf(yield* Fiber.await(fiber), true) };
          }
          const id = yield* newId;
          const done = yield* Deferred.make<void>();
          const settled = yield* Deferred.make<void>();
          const startedAt = yield* Clock.currentTimeMillis;
          const { effect: _effect, turn: turnOf, ...owned } = call;
          // Read while the turn still waits on the call: its answer comes after.
          const turn = turnOf ? yield* turnOf : null;
          const task: Kept = {
            task: { ...owned, id, startedAt },
            turns,
            turn,
            there,
            done,
            settled,
          };
          yield* Ref.update(kept, (all) => new Map(all).set(id, task));
          yield* publishWorking;
          yield* FiberMap.set(running, id, fiber);
          yield* Effect.forkIn(followed(id, fiber, turns, settled, ended), scope);
          const { status, toRead } = taskOf(task);
          return {
            kind: "task",
            task: { id, status, ...(toRead ? { toRead } : {}), caller: call.caller },
          };
        }),
      );

    /** Ends a task as its agent's cancel does: marked cancelled and its call
     * interrupted as one, the interrupt delivered before this answers. */
    const cancelled = (id: string) =>
      Effect.uninterruptible(
        Effect.andThen(
          stopped(id, "cancelled"),
          Effect.forkIn(FiberMap.remove(running, id), scope, { startImmediately: true }),
        ),
      );

    return Tasks.of({
      answer,
      status: (id, by) =>
        Effect.gen(function* () {
          const found = yield* known(id, by);
          const task = taskOf(found);
          if (task.status === "cancelled") {
            const left = yield* leftOf(found);
            return yield* Effect.fail(new TaskCancelled({ task: id, ...(left ? { left } : {}) }));
          }
          if (task.status === "interrupted")
            return yield* Effect.fail(new TaskInterrupted({ task: id }));
          if (task.result) return task.result;
          return jsonContent({ ok: true, task: id, status: task.status, ...task.toRead });
        }),
      cancel: (id, by) =>
        Effect.gen(function* () {
          const found = yield* known(id, by);
          if (found.task.ended)
            return yield* Effect.fail(new TaskEnded({ task: id, status: found.task.ended }));
          // Marked cancelled and its call interrupted as one, the interrupt
          // delivered before this answers: nothing of its call runs past its
          // cancel. Its agent doesn't wait for the call to finish ending.
          yield* Effect.uninterruptible(
            Effect.andThen(
              stopped(id, "cancelled"),
              Effect.forkIn(FiberMap.remove(running, id), scope, { startImmediately: true }),
            ),
          );
          // Where it went on elsewhere: what its stop there left, as the task
          // recorded it, bounded by that stop.
          const left = yield* leftOf(found);
          return jsonContent({
            ok: true,
            task: id,
            status: "cancelled",
            ...(left ? { left } : {}),
          });
        }),
      cancelOf: (of) =>
        Effect.gen(function* () {
          for (const { task } of (yield* Ref.get(kept)).values())
            if (!task.ended && of(task.caller)) yield* cancelled(task.id);
        }),
      cancelWaiting: (of) =>
        Effect.gen(function* () {
          for (const { task, turns, turn } of (yield* Ref.get(kept)).values())
            if (!task.ended && MutableRef.get(turns).asking && of(task.caller, turn))
              yield* cancelled(task.id);
        }),
      going: (id, by) =>
        known(id, by).pipe(
          Effect.map((found) => {
            const { status } = taskOf(found);
            return status === "running" || status === "waiting" ? status : undefined;
          }),
          Effect.orElseSucceed(() => undefined),
        ),
      ended: (id) =>
        Effect.flatMap(Ref.get(kept), (all) => {
          const found = all.get(id);
          return found ? Deferred.await(found.done) : Effect.void;
        }),
      heard: told.heard,
      working,
    });
  });
}

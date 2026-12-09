import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { CHOICE_MS, SETUP_MS } from "../src/agent/engine-session.ts";
import { publicState } from "../src/agent/public-agent.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { isSubagentAtWork, subagentState } from "../src/ui/conversation/subagent-reading.ts";
import { effectTest, run } from "./claude-effect.ts";
import { asked, driverWith, fakeEngine, frame } from "./claude-harness.ts";
import { recorded, replay, rootOf } from "./codex-replay.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval, catalogue, gate } from "./session-scenarios.ts";

const stopped =
  'The subagent "Review" stopped when its engine\'s connection ended, so no answer will come from it';

const own = Effect.fn(function* (told = false, stuck = false) {
  const setting = yield* gate;
  const stops = yield* Queue.unbounded<string>();
  const h = yield* sessionHarness({
    session: (c) =>
      Effect.succeed({
        stopSubagent: (call) =>
          Effect.gen(function* () {
            yield* Queue.offer(stops, call);
            yield* c.emit({ kind: "subagent", call, state: "stopped" });
            return { told };
          }),
        ...(stuck ? { setOption: () => setting.hold } : {}),
      }),
  });
  yield* h.session.send({ text: "Survey it" });
  const c = yield* h.opened;
  const p = yield* Queue.take(c.prompts);
  yield* c.emit({
    kind: "tool",
    turn: p.turn,
    call: "own1",
    report: { title: "Survey", status: "completed" },
  });
  yield* c.emit({ kind: "subagent", call: "own1", state: "running", description: "Survey" });
  yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "running");
  yield* h.finish(c, p.turn);
  return { ...h, c, p, setting, stops, call: toolEntryId("fake-1", "own1") };
});
const pendingNativeStop = Effect.fn(function* () {
  const stop = yield* gate;
  const h = yield* sessionHarness({
    session: () => Effect.succeed({ stopSubagent: () => Effect.as(stop.hold, { told: true }) }),
  });
  yield* h.session.send({ text: "Review" });
  const c = yield* h.opened;
  const p = yield* Queue.take(c.prompts);
  yield* c.emit({
    kind: "tool",
    turn: p.turn,
    call: "helper",
    report: { title: "Review", status: "completed" },
  });
  yield* c.emit({ kind: "subagent", call: "helper", state: "running" });
  const call = toolEntryId("fake-1", "helper");
  yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && !!e.subagent);
  yield* h.finish(c, p.turn);
  const stopping = yield* Effect.forkScoped(h.session.stopSubagent(call));
  yield* stop.entered;
  return { ...h, c, call, stopping, stop };
});
it.effect("a side question's start, with no Matter endpoint, is given no skills", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      {},
      {
        deps: {
          endpoint: undefined,
          skills: () => Effect.die("A side question must not ask for skills"),
        },
      },
    );
    yield* h.session.open();
    const c = yield* h.opened;
    expect(c.start).not.toHaveProperty("skills");
  }),
);
it.effect(
  "a start whose skills never come fails where the person sees it at its setup's deadline, and starts no engine",
  () =>
    Effect.gen(function* () {
      const skills = yield* gate;
      const h = yield* sessionHarness({}, { deps: { skills: () => Effect.as(skills.hold, []) } });
      const f = yield* Effect.forkScoped(h.session.open());
      yield* skills.entered;
      yield* TestClock.adjust(SETUP_MS);
      yield* Fiber.join(f);
      expect((yield* h.session.view).connection).toMatchObject({
        state: "failed",
        problem: { code: "ENGINE_START_FAILED" },
      });
      expect(yield* Queue.size(h.engine.opened)).toBe(0);
    }),
);
it.effect(
  "the person's stop of an engine's own subagent asks its engine, and its agent hears so",
  () =>
    Effect.gen(function* () {
      const h = yield* own();
      yield* h.session.stopSubagent(h.call);
      expect(yield* Queue.take(h.stops)).toBe("own1");
      yield* h.whenEntry((e) => e.kind === "matter");
      expect(h.of("matter").map((e) => e.text)).toEqual([
        'The person stopped the subagent "Survey"',
      ]);
    }),
);
it.effect(
  "an engine that tells its agent of a stopped subagent itself gets no message from Matter",
  () =>
    Effect.gen(function* () {
      const h = yield* own(true);
      yield* h.session.stopSubagent(h.call);
      expect(yield* Queue.take(h.stops)).toBe("own1");
      yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "stopped");
      expect(h.of("matter")).toEqual([]);
    }),
);
it.effect(
  "an accepted native Stop survives late progress and failure, and a new run starts afresh",
  () =>
    Effect.gen(function* () {
      const h = yield* pendingNativeStop();
      yield* h.stop.release;
      yield* Fiber.join(h.stopping);
      yield* h.c.emit({
        kind: "subagent",
        call: "helper",
        state: "running",
        summary: "late progress",
      });
      const progress = yield* h.whenEntry(
        (e) => e.kind === "tool" && e.subagent?.summary === "late progress",
      );
      expect(progress).toMatchObject({ subagent: { state: "stopped" } });
      yield* h.c.emit({ kind: "subagent", call: "helper", state: "failed", report: "interrupted" });
      const late = yield* h.whenEntry((e) => e.kind === "tool" && e.output === "interrupted");
      expect(late).toMatchObject({ subagent: { state: "stopped" } });
      expect(h.transcript.get(h.call)).toMatchObject({ subagent: { state: "stopped" } });
      yield* h.c.emit({ kind: "subagent", call: "helper", state: "running", started: true });
      const again = yield* h.whenEntry(
        (e) => e.id === h.call && e.kind === "tool" && e.subagent?.state === "running",
      );
      // Its time is the new run's.
      expect(again).toMatchObject({ subagent: { startedAt: yield* Clock.currentTimeMillis } });
      yield* h.c.emit({
        kind: "subagent",
        call: "helper",
        state: "failed",
        report: "new run failed",
      });
      const failed = yield* h.whenEntry((e) => e.kind === "tool" && e.output === "new run failed");
      expect(failed).toMatchObject({ subagent: { state: "failed" } });
    }),
);

it.effect("guard: closing the connection cancels a native Stop still waiting for its engine", () =>
  Effect.gen(function* () {
    const h = yield* pendingNativeStop();
    yield* h.session.close("done");
    yield* Fiber.await(h.stopping);
    expect(yield* Deferred.isDone(h.c.released)).toBe(true);
    expect(h.transcript.get(h.call)).toMatchObject({ subagent: { state: "stopped" } });
  }),
);

it.effect("guard: a native Stop's late acceptance cannot stop a newer run of the same helper", () =>
  Effect.gen(function* () {
    const h = yield* pendingNativeStop();
    yield* h.c.emit({
      kind: "subagent",
      call: "helper",
      state: "failed",
      report: "old run failed",
    });
    yield* h.whenEntry((e) => e.kind === "tool" && e.output === "old run failed");
    yield* h.c.emit({ kind: "subagent", call: "helper", state: "running", started: true });
    yield* h.whenEntry(
      (e) => e.id === h.call && e.kind === "tool" && e.subagent?.state === "running",
    );
    yield* h.stop.release;
    yield* Fiber.join(h.stopping);
    expect(h.transcript.get(h.call)).toMatchObject({ subagent: { state: "running" } });
    yield* h.c.emit({
      kind: "subagent",
      call: "helper",
      state: "failed",
      report: "new run failed",
    });
    yield* h.whenEntry((e) => e.kind === "tool" && e.output === "new run failed");
    expect(h.transcript.get(h.call)).toMatchObject({ subagent: { state: "failed" } });
  }),
);

for (const kind of ["approval", "question"] as const)
  it.effect(`a withdrawn native helper ${kind} leaves its word on the exact saved step`, () =>
    Effect.gen(function* () {
      const h = yield* own(true);
      yield* h.session.setMode("default");
      for (const call of ["asking", "other"])
        yield* h.c.emit({
          kind: "tool",
          turn: h.p.turn,
          parent: "own1",
          call,
          report: { title: call, status: "pending" },
        });
      const call = toolEntryId("fake-1", "asking");
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "other"));
      const asking = yield* Effect.forkScoped(
        kind === "approval"
          ? h.c.host.approve(approval("pending", "asking"))
          : h.c.host.ask({
              kind: "agent",
              id: "pending",
              call: "asking",
              fields: [{ key: "file", title: "File", kind: "text", required: true }],
            }),
      );
      yield* h.whenView((v) => v.approvals.length + v.questions.length === 1);
      yield* h.session.send({ text: "Anything else?" });
      const p = yield* Queue.take(h.c.prompts);
      yield* h.finish(h.c, p.turn);
      expect((yield* h.session.view)[kind === "approval" ? "approvals" : "questions"]).toHaveLength(
        1,
      );
      // The driver interrupts this host request when its helper ends.
      yield* Fiber.interrupt(asking);
      yield* h.c.emit({ kind: "subagent", call: "own1", state: "done" });
      yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && e.status === "completed");
      expect((yield* h.session.view).approvals).toEqual([]);
      expect((yield* h.session.view).questions).toEqual([]);
      expect(h.transcript.get(call)).toMatchObject({
        parent: h.call,
        ended: `The helper ended before this ${kind} was answered.`,
      });
      expect(h.transcript.get(toolEntryId("fake-1", "other"))).not.toHaveProperty("ended");
    }),
  );

it.effect(
  "a connection ending tells the agent of each subagent still at work, once, through the queue, a quit included",
  () =>
    Effect.gen(function* () {
      const h = yield* own();
      yield* h.c.emit({ kind: "subagent", call: "own2", state: "done", description: "Done one" });
      yield* h.session.close("Matter quit");
      expect(h.of("matter").map((e) => e.text)).toEqual([stopped.replaceAll("Review", "Survey")]);
      expect(h.of("matter")[0]?.delivery.state).toBe("queued");
    }),
);
it.effect(
  "what a subagent asked and the person answered is kept under its call, in that call's turn and subagent, not in whatever runs when they answer",
  () =>
    Effect.gen(function* () {
      // The turn that started the subagent has ended: nothing runs now.
      const h = yield* own();
      yield* h.c.emit({
        kind: "tool",
        turn: h.p.turn,
        parent: "own1",
        call: "ask1",
        report: { title: "Ask a question", status: "pending" },
      });
      const step = yield* h.whenEntry((e) => e.kind === "tool" && e.title === "Ask a question");
      if (step.kind !== "tool") throw new Error("No step");
      expect(step.parent).toBe(h.call);
      const asking = yield* Effect.forkScoped(
        h.c.host.ask({
          kind: "agent",
          id: "q1",
          call: "ask1",
          fields: [{ key: "name", title: "Name", kind: "text", required: true }],
        }),
      );
      const view = yield* h.whenView((v) => v.questions.length === 1);
      yield* h.session.reply(view.questions[0]?.id ?? "", {
        action: "accept",
        content: { name: "Atlas" },
      });
      expect(yield* Fiber.join(asking)).toEqual({ action: "accept", content: { name: "Atlas" } });
      expect(yield* h.whenEntry((e) => e.kind === "asked")).toMatchObject({
        turn: h.p.turn,
        parent: h.call,
        call: step.id,
        reply: { kind: "answered", answers: [{ question: "Name", chose: [], said: "Atlas" }] },
      });
    }),
);
it.effect("what an engine's own subagent asks outlasts the turns around it, as its work does", () =>
  Effect.gen(function* () {
    const h = yield* own();
    yield* h.session.setMode("default");
    yield* h.c.emit({
      kind: "tool",
      turn: h.p.turn,
      parent: "own1",
      call: "in1",
      report: { title: "rm -rf build", status: "pending" },
    });
    yield* h.whenEntry((e) => e.kind === "tool" && e.title === "rm -rf build");
    const asking = yield* Effect.forkScoped(h.c.host.approve(approval("inside", "in1")));
    yield* h.whenView((v) => v.approvals.length === 1);
    yield* h.session.send({ text: "Anything else?" });
    const p = yield* Queue.take(h.c.prompts);
    yield* h.finish(h.c, p.turn);
    expect((yield* h.session.view).approvals).toHaveLength(1);
    yield* h.session.close("done");
    expect(yield* Fiber.join(asking)).toEqual({ cancelled: true });
  }),
);
it.effect(
  "Reconnect ends an engine's own running subagent too: its row doesn't stick, and rest waits for one",
  () =>
    Effect.gen(function* () {
      const h = yield* own();
      yield* h.session.rest();
      expect((yield* h.session.view).connection.state).toBe("ready");
      yield* h.session.reconnect();
      yield* h.whenEntry(
        (e) => e.kind === "tool" && e.id === h.call && e.subagent?.state === "stopped",
      );
    }),
);
it.effect(
  "an engine that ends while the choices saved for it are applied ends the subagent it reported as it opened",
  () =>
    Effect.gen(function* () {
      const setting = yield* gate;
      // A resumed session reports its own subagent still at work before it is handed over.
      const h = yield* sessionHarness(
        {
          session: (c) =>
            Effect.gen(function* () {
              yield* c.emit({
                kind: "tool",
                turn: null,
                call: "own1",
                report: { title: "Survey", status: "completed" },
              });
              yield* c.emit({ kind: "subagent", call: "own1", state: "running" });
              return { setOption: () => setting.hold };
            }),
        },
        { saved: { choices: { model: "sonnet" } } },
      );
      yield* Effect.forkScoped(h.session.open());
      const c = yield* h.opened;
      yield* setting.entered;
      yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "running");
      yield* c.end("it exited with code 1");
      yield* h.whenView((view) => view.connection.state === "failed");
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      expect(h.transcript.get(toolEntryId("fake-1", "own1"))).toMatchObject({
        subagent: { state: "stopped" },
      });
    }),
);
it.effect(
  "Matter quitting while a crashed engine still winds down ends its own subagents' rows before the conversation closes",
  () =>
    Effect.gen(function* () {
      const windingDown = yield* gate;
      const h = yield* sessionHarness({
        session: () => Effect.addFinalizer(() => windingDown.hold).pipe(Effect.as({})),
      });
      yield* h.session.send({ text: "Survey it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "own1",
        report: { title: "Survey", status: "completed" },
      });
      yield* c.emit({ kind: "subagent", call: "own1", state: "running" });
      yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "running");
      yield* h.finish(c, p.turn);
      yield* c.end("it exited with code 1");
      yield* windingDown.entered;
      const closing = yield* Effect.forkScoped(h.session.close("Matter quit", "clean"));
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* windingDown.release;
      yield* Fiber.join(closing);
      expect(h.transcript.get(toolEntryId("fake-1", "own1"))).toMatchObject({
        subagent: { state: "stopped" },
      });
    }),
);
it.effect(
  "a choice its engine never answers ends a running subagent's row with the connection, and tells the agent",
  () =>
    Effect.gen(function* () {
      const h = yield* own(false, true);
      const f = yield* Effect.forkScoped(
        h.session.setOption("model", "sonnet").pipe(Effect.result),
      );
      yield* h.setting.entered;
      yield* TestClock.adjust(CHOICE_MS);
      expect(yield* Fiber.join(f)).toMatchObject({ _tag: "Failure" });
      yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "stopped");
      expect(h.of("matter").map((e) => e.text)).toEqual([stopped.replaceAll("Review", "Survey")]);
    }),
);
it.effect(
  "a turn whose only call under way is its engine's own subagent stands waiting, and working once it calls anything else",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      const standing = Effect.map(h.session.view, (view) =>
        agentStandingOf(publicState(view, false)),
      );
      yield* h.session.send({ text: "Survey it" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "own1",
        report: { title: "Survey", status: "in_progress" },
      });
      yield* c.emit({ kind: "subagent", call: "own1", state: "running", description: "Survey" });
      yield* h.whenEntry((e) => e.kind === "tool" && e.subagent?.state === "running");
      expect(yield* standing).toBe("waiting");
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "read1",
        report: { title: "Read notes.md", toolKind: "read", status: "in_progress" },
      });
      yield* h.whenEntry((e) => e.kind === "tool" && e.title === "Read notes.md");
      expect(yield* standing).toBe("working");
    }),
);

it.effect(
  "a Codex native helper interrupted by its engine resumes on the same call and keeps its work",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({ engine: "codex" }, { deps: { engine: "codex" } });
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      const lines = recorded("subagent-v1");
      const root = rootOf(lines);
      const start = lines.find(
        (line) => line.method === "turn/started" && line.params.threadId !== root,
      );
      if (!start?.params.turn || !start.params.threadId) throw new Error("No child turn");
      const { table, events } = replay(
        "subagent-v1",
        (line) =>
          line === start ||
          (line.method === start.method && line.params.threadId === start.params.threadId),
      );
      const emit = (events: readonly EngineEvent[]) =>
        Effect.forEach(events, (event) =>
          c.emit("turn" in event ? { ...event, turn: p.turn } : event),
        );
      yield* emit(events);
      yield* emit(table.take(start.method, start.params).events);
      const helper = events.find((event) => event.kind === "subagent");
      if (helper?.kind !== "subagent") throw new Error("No helper");
      const call = toolEntryId("fake-1", helper.call);
      yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && !!e.subagent);
      yield* emit(
        table.take("turn/completed", {
          ...start.params,
          turn: { ...start.params.turn, status: "interrupted" },
        }).events,
      );
      yield* h.whenEntry(
        (e) => e.id === call && e.kind === "tool" && e.subagent?.state === "stopped",
      );
      const turn = "resumed-child-turn";
      yield* emit(
        table.take("turn/started", { ...start.params, turn: { ...start.params.turn, id: turn } })
          .events,
      );
      yield* emit(
        table.take("item/started", {
          threadId: start.params.threadId,
          turnId: turn,
          item: {
            type: "agentMessage",
            id: "resumed-message",
            text: "",
            phase: "final_answer",
            memoryCitation: null,
          },
        }).events,
      );
      yield* emit(
        table.take("item/agentMessage/delta", {
          threadId: start.params.threadId,
          turnId: turn,
          itemId: "resumed-message",
          delta: "resumed work",
        }).events,
      );
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "barrier",
        report: { title: "Barrier", status: "completed" },
      });
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "barrier"));
      expect(h.transcript.get(call)).toMatchObject({ subagent: { state: "running" } });
      expect(h.of("agent").some((e) => e.parent === call && e.text === "resumed work")).toBe(true);
    }),
);

for (const order of ["failure after start", "start after failure"] as const)
  it.effect(`a failed helper call ends its saved helper and reads Failed: ${order}`, () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "helper",
        report: { title: "Review", status: order === "failure after start" ? "pending" : "failed" },
      });
      yield* c.emit({ kind: "subagent", call: "helper", state: "running" });
      if (order === "failure after start")
        yield* c.emit({ kind: "tool", turn: p.turn, call: "helper", report: { status: "failed" } });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "barrier",
        report: { status: "completed" },
      });
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "barrier"));
      const call = h.transcript.get(toolEntryId("fake-1", "helper"));
      if (call?.kind !== "tool") throw new Error("No helper");
      expect(call.subagent?.state).toBe("failed");
      expect(subagentState(call)).toBe("Failed");
      expect(isSubagentAtWork(call)).toBe(false);
    }),
  );

for (const kind of ["codex", "opencode"] as const)
  it.effect(
    `an accepted native ${kind} Stop is cleared by that run's ending before an unmarked resume`,
    () =>
      Effect.gen(function* () {
        const h = yield* sessionHarness(
          {
            engine: kind,
            catalogue: {
              ...catalogue,
              modes: [...catalogue.modes, { id: "full-access", name: "Full access" }],
            },
            session: (c) =>
              Effect.succeed({
                stopSubagent: (call) =>
                  c
                    .emit({ kind: "subagent", call, state: "failed" })
                    .pipe(Effect.as({ told: true })),
              }),
          },
          { deps: { engine: kind } },
        );
        yield* h.session.send({ text: "Review" });
        const c = yield* h.opened;
        const p = yield* Queue.take(c.prompts);
        const call = toolEntryId("fake-1", "helper");
        yield* c.emit({
          kind: "tool",
          turn: p.turn,
          call: "helper",
          report: { status: "completed" },
        });
        yield* c.emit({ kind: "subagent", call: "helper", state: "running" });
        yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && !!e.subagent);
        yield* h.session.stopSubagent(call);
        expect(h.transcript.get(call)).toMatchObject({ subagent: { state: "stopped" } });
        yield* c.emit({ kind: "subagent", call: "helper", state: "running" });
        yield* c.emit({
          kind: "tool",
          turn: p.turn,
          call: "barrier",
          report: { status: "completed" },
        });
        yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "barrier"));
        expect(h.transcript.get(call)).toMatchObject({ subagent: { state: "running" } });
      }),
  );

it.effect(
  "cards whose asking steps have no record yet never hold another card back, and the latest 64 early withdrawals keep their word",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { access: "asks" });
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "tool", turn: p.turn, call: "helper", report: { status: "pending" } });
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "helper"));
      const asks = [];
      for (let i = 0; i < 65; i++)
        asks.push(yield* Effect.forkScoped(c.host.approve(approval(`request-${i}`, `call-${i}`))));
      // All 65 show: none waits for a record.
      yield* h.whenView((v) => v.approvals.length === 65);
      for (const ask of asks) yield* Fiber.interrupt(ask);
      yield* h.whenView((v) => v.approvals.length === 0);
      for (const call of ["call-0", "call-64"])
        yield* c.emit({
          kind: "tool",
          turn: p.turn,
          call,
          parent: "helper",
          report: { status: "completed" },
        });
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "call-64"));
      // The oldest of 65 was dropped; the latest kept its word.
      expect(h.transcript.get(toolEntryId("fake-1", "call-0"))).not.toHaveProperty("ended");
      expect(h.transcript.get(toolEntryId("fake-1", "call-64"))).toMatchObject({
        ended: "The helper ended before this approval was answered.",
      });
    }),
);

for (const kind of ["approval", "question"] as const)
  effectTest(
    `a helper's ${kind} withdrawn while its tool events wait for the journal keeps why on the saved step`,
    async () => {
      const sdk = fakeEngine();
      const { engineDriver: driver } = driverWith(sdk);
      const h = await run(sessionHarness({}, { access: "asks", deps: { driver } }));
      const sending = run(h.session.send({ text: "Review" }));
      const prompt = await sdk.waitWritten(1);
      if (!prompt?.uuid) throw new Error("No prompt");
      await sdk.say(frame.echo(prompt.uuid));
      await sending;
      const session = sdk.options?.sessionId;
      if (!session) throw new Error("No session ID");
      const helper = toolEntryId(session, "helper");
      const child = toolEntryId(session, "child");
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      await run(Effect.addFinalizer(() => Deferred.succeed(release, undefined)));
      h.disk.beforeAppend = async (text) => {
        if (text.includes('"kind":"tool"') && text.includes(`"id":"${helper}"`)) {
          await run(Deferred.succeed(entered, undefined));
          await run(Deferred.await(release));
        }
      };
      await sdk.say(frame.call("helper", "Agent"));
      await run(Deferred.await(entered));
      await sdk.say(frame.task("task_started", "run-1", "helper"));
      const asking =
        kind === "approval"
          ? sdk.canUseTool(
              "Write",
              { file_path: "/work/note.txt", content: "note" },
              { ...asked("child"), agentID: "task-1" },
            )
          : sdk.canUseTool(
              "AskUserQuestion",
              {
                questions: [
                  {
                    question: "Which file?",
                    header: "File",
                    options: [{ label: "A", description: "First" }],
                  },
                ],
              },
              { ...asked("child"), agentID: "task-1" },
            );
      await run(h.whenView((v) => v.approvals.length + v.questions.length === 1));
      await sdk.say(frame.task("task_notification", "run-1", "helper"));
      await expect(asking).resolves.toMatchObject({ behavior: "deny" });
      h.disk.beforeAppend = undefined;
      await run(Deferred.succeed(release, undefined));
      await run(
        h.whenEntry((e) => e.kind === "tool" && e.id === child && e.status === "completed"),
      );
      expect(h.transcript.get(child)).toMatchObject({
        ended: `The helper ended before this ${kind} was answered.`,
      });
      await run(h.session.close("done"));
      expect(h.disk.text).toContain(`The helper ended before this ${kind} was answered.`);
    },
  );

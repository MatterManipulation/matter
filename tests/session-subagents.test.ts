import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { CodexEvents } from "../src/agent/drivers/codex-events.ts";
import { CHOICE_MS, SETUP_MS } from "../src/agent/engine-session.ts";
import { publicState, settledOf } from "../src/agent/public-agent.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { agentStandingOf, agentStatusOf } from "../src/sdk/agent-state.ts";
import { outcomeOf } from "../src/ui/conversation/tool-steps.ts";
import { firstTurnOf, type Line, recorded, rootOf } from "./codex-replay.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval, gate } from "./session-scenarios.ts";

const stopped =
  'The subagent "Review" stopped when its engine\'s connection ended, so no answer will come from it';

const nativeWait = Effect.fn(function* () {
  const h = yield* sessionHarness({}, { deps: { engine: "codex" } });
  yield* h.session.send({ text: "Wait for the native subagent" });
  const c = yield* h.opened;
  const p = yield* Queue.take(c.prompts);
  const lines = recorded("subagent-v2");
  const root = rootOf(lines);
  const table = new CodexEvents(root, "/work", true, () => {});
  table.starting(p.turn);
  table.begun(p.turn, firstTurnOf(lines));
  const feed = (lines: Line[]) =>
    Effect.forEach(lines, (line) =>
      Effect.forEach(table.take(line.method, line.params).events, c.emit),
    );
  const answer = lines.findIndex(
    (line) => line.method === "item/started" && line.params.threadId !== root,
  );
  yield* feed(lines.slice(0, answer));
  const wait = yield* h.whenEntry(
    (entry) => entry.kind === "tool" && entry.title === "Wait for subagents",
  );
  const rest = lines.slice(answer);
  return { ...h, c, p, root, rest, wait, feed };
});

it.effect("Codex's recorded native wait stands Waiting until its child answers", () =>
  Effect.gen(function* () {
    const h = yield* nativeWait();
    const view = yield* h.session.view;
    expect(view.running).toBe(true);
    expect(agentStandingOf(publicState(view, false))).toBe("waiting");
    yield* h.feed(h.rest);
    yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === h.p.turn);
    expect(agentStandingOf(publicState(yield* h.session.view, true))).toBeUndefined();
  }),
);

it.effect("Codex stands Waiting after its native wait returns while its child still runs", () =>
  Effect.gen(function* () {
    const h = yield* nativeWait();
    // Replay the recorded wait and parent completion before the child's answer,
    // as when the native wait times out and the parent ends its turn.
    const parentEnd = h.rest.filter((line) => {
      const item = line.params.item;
      return (
        line.params.threadId === h.root &&
        (line.method === "turn/completed" ||
          (line.method === "item/completed" &&
            typeof item === "object" &&
            item !== null &&
            "id" in item &&
            typeof item.id === "string" &&
            toolEntryId("fake-1", item.id) === h.wait.id))
      );
    });
    yield* h.feed(parentEnd);
    yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === h.p.turn);
    const view = yield* h.session.view;
    const state = publicState(view, settledOf(view, h.transcript.list()));
    expect(h.of("tool").some((entry) => entry.subagent?.state === "running")).toBe(true);
    expect(agentStatusOf(state)).toMatchObject({ running: false, settled: true });
    expect(agentStandingOf(state)).toBe("waiting");
    yield* h.feed(h.rest.filter((line) => !parentEnd.includes(line)));
    yield* h.whenEntry((entry) => entry.kind === "tool" && entry.subagent?.state === "done");
    expect(agentStandingOf(publicState(yield* h.session.view, true))).toBeUndefined();
  }),
);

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
it.effect("a person's native helper stop stays stopped when its engine reports failure", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: (c) =>
        Effect.succeed({
          stopSubagent: (call) =>
            c.emit({ kind: "subagent", call, state: "failed" }).pipe(Effect.as({ told: true })),
        }),
    });
    yield* h.session.send({ text: "Start a native helper" });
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
    yield* h.session.stopSubagent(call);
    const ended = yield* h.whenEntry(
      (e) => e.id === call && e.kind === "tool" && e.subagent?.state !== "running",
    );
    expect(ended).toMatchObject({ kind: "tool", subagent: { state: "stopped" } });
    expect(h.transcript.get(call)).toMatchObject({ subagent: { state: "stopped" } });
  }),
);

it.effect(
  "a person's native helper stop reads stopped when its interrupted tool result is failed",
  () =>
    Effect.gen(function* () {
      let turn: string | null = null;
      const h = yield* sessionHarness({
        session: (c) =>
          Effect.succeed({
            stopSubagent: (call) =>
              Effect.gen(function* () {
                yield* c.emit({
                  kind: "tool",
                  turn,
                  call,
                  report: {
                    status: "failed",
                    output: "[Request interrupted by user for tool use]",
                  },
                });
                yield* c.emit({ kind: "subagent", call, state: "stopped" });
                return { told: true };
              }),
          }),
      });
      yield* h.session.send({ text: "Start a native helper" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      turn = p.turn;
      yield* c.emit({
        kind: "tool",
        turn,
        call: "helper",
        report: { title: "Review", status: "pending", toolKind: "think" },
      });
      yield* c.emit({ kind: "subagent", call: "helper", state: "running" });
      const call = toolEntryId("fake-1", "helper");
      yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && !!e.subagent);
      yield* h.session.stopSubagent(call);
      const ended = yield* h.whenEntry(
        (e) => e.id === call && e.kind === "tool" && e.subagent?.state === "stopped",
      );
      if (ended.kind !== "tool") throw new Error("No helper record");
      expect(outcomeOf(ended)).toBe("cancelled");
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

it.effect(
  "control: a native helper that fails by itself stays Failed in its saved record and view",
  () =>
    Effect.gen(function* () {
      const h = yield* own(true);
      yield* h.c.emit({ kind: "subagent", call: "own1", state: "failed", report: "Review failed" });
      const failed = yield* h.whenEntry(
        (e) => e.id === h.call && e.kind === "tool" && e.output === "Review failed",
      );
      if (failed.kind !== "tool") throw new Error("No helper record");
      expect(h.transcript.get(h.call)).toMatchObject({ subagent: { state: "failed" } });
      expect(outcomeOf(failed)).toBe("failed");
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
      const closing = yield* Effect.forkScoped(h.session.close("Matter quit", true));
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

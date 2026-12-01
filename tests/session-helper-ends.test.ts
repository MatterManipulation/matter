import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { step, tableOf } from "../src/agent/drivers/opencode-events.ts";
import type { Event } from "../src/agent/drivers/opencode-wire.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import { isSubagentAtWork, subagentState } from "../src/ui/conversation/subagent-reading.ts";
import { effectTest, run } from "./claude-effect.ts";
import { asked, driverWith, fakeEngine, frame } from "./claude-harness.ts";
import { recorded, replay, rootOf } from "./codex-replay.ts";
import { fixture } from "./opencode-replay.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval, catalogue } from "./session-scenarios.ts";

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

it.effect(
  "an OpenCode native helper interrupted by its engine resumes on the same call and keeps its work",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          engine: "opencode",
          catalogue: {
            ...catalogue,
            modes: [...catalogue.modes, { id: "full-access", name: "Full access" }],
          },
        },
        { deps: { engine: "opencode" } },
      );
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      const events = fixture("interrupt-subagent").flatMap((entry) =>
        "event" in entry ? [entry.event as Event] : [],
      );
      const first = events.find((event) => event.type === "session.created");
      if (first?.type !== "session.created") throw new Error("No session");
      let table = tableOf(first.data.sessionID, 0, new Map(), [], "/work");
      const emit = (events: readonly EngineEvent[]) =>
        Effect.forEach(events, (event) =>
          c.emit("turn" in event ? { ...event, turn: p.turn } : event),
        );
      for (const event of events) {
        const next = step(table, event);
        table = next.table;
        yield* emit(next.events);
        if (
          event.type === "session.execution.started" &&
          event.data.sessionID !== first.data.sessionID
        )
          break;
      }
      const child = [...table.subagents][0];
      if (!child) throw new Error("No helper");
      const [sessionID, engineCall] = child;
      const call = toolEntryId("fake-1", engineCall);
      const take = (event: Event) => {
        const next = step(table, event);
        table = next.table;
        return emit(next.events);
      };
      yield* h.whenEntry((e) => e.id === call && e.kind === "tool" && !!e.subagent);
      yield* take({
        type: "session.execution.interrupted",
        data: { sessionID, reason: "interrupted" },
      });
      yield* h.whenEntry(
        (e) => e.id === call && e.kind === "tool" && e.subagent?.state === "stopped",
      );
      yield* take({ type: "session.execution.started", data: { sessionID } });
      yield* take({
        type: "session.text.delta",
        data: {
          sessionID,
          assistantMessageID: "resumed-message",
          ordinal: 0,
          delta: "resumed work",
        },
      });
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

it.effect(
  "a resumed run after a failed helper call clears its earlier failure, stays running on progress, and ends Done",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      const id = toolEntryId("fake-1", "helper");
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "helper",
        report: { title: "Review", status: "pending" },
      });
      yield* c.emit({
        kind: "subagent",
        call: "helper",
        state: "running",
        summary: "Checking files",
      });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "helper",
        report: { status: "failed", output: "Hit usage limit" },
      });
      yield* c.emit({
        kind: "subagent",
        call: "helper",
        state: "failed",
        summary: "Hit usage limit",
      });
      // A late unstarted running event from the old run cannot reopen it.
      yield* c.emit({ kind: "subagent", call: "helper", state: "running", summary: "Stale step" });
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "barrier-1",
        report: { status: "completed" },
      });
      yield* h.whenEntry((e) => e.id === toolEntryId("fake-1", "barrier-1"));
      const failed = h.transcript.get(id);
      if (failed?.kind !== "tool") throw new Error("No helper");
      expect(subagentState(failed)).toBe("Failed");
      expect(isSubagentAtWork(failed)).toBe(false);

      // Resumed into a new run: clears failure, resets start time, and reads Running.
      yield* TestClock.adjust("5 minutes");
      const resumedAt = yield* Clock.currentTimeMillis;
      yield* c.emit({ kind: "subagent", call: "helper", state: "running", started: true });
      const working = yield* h.whenEntry(
        (e) => e.id === id && e.kind === "tool" && e.subagent?.state === "running",
      );
      if (working.kind !== "tool") throw new Error("No helper");
      expect(subagentState(working)).toBe("Running");
      expect(isSubagentAtWork(working)).toBe(true);
      expect(working.subagent?.summary).toBeUndefined();
      expect(working.subagent?.endedAt).toBeUndefined();
      expect(working.subagent?.startedAt).toBe(resumedAt);
      expect(working.output).toBeUndefined();

      // Progress on the resumed run stays Running.
      yield* c.emit({
        kind: "subagent",
        call: "helper",
        state: "running",
        summary: "Writing tests",
      });
      const progress = yield* h.whenEntry(
        (e) => e.id === id && e.kind === "tool" && e.subagent?.summary === "Writing tests",
      );
      if (progress.kind !== "tool") throw new Error("No helper");
      expect(subagentState(progress)).toBe("Running");
      expect(isSubagentAtWork(progress)).toBe(true);

      // Finishing the resumed run reads Done with the new summary.
      yield* TestClock.adjust("2 minutes");
      const doneAt = yield* Clock.currentTimeMillis;
      yield* c.emit({
        kind: "subagent",
        call: "helper",
        state: "done",
        summary: "All tests pass",
      });
      const done = yield* h.whenEntry(
        (e) => e.id === id && e.kind === "tool" && e.subagent?.state === "done",
      );
      if (done.kind !== "tool") throw new Error("No helper");
      expect(subagentState(done)).toBe("Done");
      expect(isSubagentAtWork(done)).toBe(false);
      expect(done.subagent?.summary).toBe("All tests pass");
      expect(done.subagent?.startedAt).toBe(resumedAt);
      expect(done.subagent?.endedAt).toBe(doneAt);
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

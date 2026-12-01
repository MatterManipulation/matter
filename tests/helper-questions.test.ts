import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { refusalOf } from "../src/agent/drivers/claude-requests.ts";
import { askedOf } from "../src/agent/drivers/codex-requests.ts";
import { questionOf as driverForm } from "../src/agent/drivers/opencode-requests.ts";
import { recorded, replay, rootOf } from "./codex-replay.ts";
import { call, helperHarness } from "./helper-harness.ts";
import { wholeFiles } from "./home.ts";
import { code, owner, setup } from "./quark-session-harness.ts";
import { textOf } from "./session-harness.ts";

const question = {
  kind: "agent" as const,
  id: "q1",
  fields: [
    {
      key: "target",
      title: "Which target?",
      kind: "choice" as const,
      required: true,
      options: [
        { value: "linux", title: "Linux" },
        { value: "mac", title: "macOS" },
      ],
    },
  ],
};
const start = Effect.fn(function* (
  h: Effect.Success<ReturnType<typeof helperHarness>>,
  name = "Review",
  engine = "codex",
) {
  const result = yield* call(h, name, { engine, description: name, prompt: `${name}.` });
  const helper = result.id;
  const child = h.child(helper);
  const c = yield* child.opened;
  const work = yield* Queue.take(c.prompts);
  return { helper, child, c, work };
});
const ask = Effect.fn(function* (h: Effect.Success<ReturnType<typeof start>>) {
  const waiting = yield* Effect.forkScoped(h.c.host.ask(question));
  const view = yield* h.child.whenView((v) => v.questions.length === 1);
  return { waiting, id: view.questions[0]?.id ?? "" };
});
it.effect("two helpers' questions identify their helpers and answering one leaves the other", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* start(h, "Alpha");
    const b = yield* start(h, "Beta");
    const qa = yield* ask(a);
    const qb = yield* ask(b);
    for (const [q, name] of [
      [qa, "Alpha"],
      [qb, "Beta"],
    ] as const) {
      const notice = yield* h.parent.whenEntry((e) => e.id === `helper-question:${q.id}`);
      expect(notice).toMatchObject({
        data: JSON.stringify({
          question: q.id,
          subagent: name,
          fields: question.fields,
        }),
        // The person reads it as its row, asking.
        ended: { state: "asks" },
      });
    }
    expect(
      yield* h.helpers
        .forStarter({ kind: "matter" }, "claude")
        .answer({ question: qa.id, answers: { target: "linux" } }),
    ).toMatchObject({ failed: false });
    expect(yield* Fiber.join(qa.waiting)).toEqual({
      action: "accept",
      content: { target: "linux" },
    });
    expect((yield* b.child.session.view).questions[0]?.id).toBe(qb.id);
  }),
);
it.effect.each(["person", "withdrawn"] as const)(
  "a question settled by %s drops its queued notice and refuses an agent answer",
  (kind) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const a = yield* start(h);
      // Keep the parent busy so the notice waits in its queue.
      yield* h.parent.session.send({ text: "Keep working" });
      const pc = h.connected.current;
      if (!pc) throw new Error("No parent");
      const p = yield* Queue.take(pc.prompts);
      const q = yield* ask(a);
      // The parent's engine doesn't take it into its running turn: it waits in the queue.
      yield* h.parent.whenEntry(
        (e) =>
          e.id === `helper-question:${q.id}` &&
          e.kind === "matter" &&
          e.delivery?.state === "queued",
      );
      if (kind === "person") {
        yield* a.child.session.reply(q.id, { action: "accept", content: { target: "mac" } });
        yield* Fiber.join(q.waiting);
      } else yield* Fiber.interrupt(q.waiting);
      yield* a.child.whenView((v) => v.questions.length === 0);
      yield* h.parent.finish(pc, p.turn);
      yield* h.parent.session.send({ text: "Continue" });
      expect(textOf(yield* Queue.take(pc.prompts))).not.toContain(q.id);
      expect(
        yield* h.helpers
          .forStarter({ kind: "matter" }, "claude")
          .answer({ question: q.id, answers: { target: "linux" } }),
      ).toMatchObject({ failed: true, text: expect.stringContaining("SUBAGENT_QUESTION_GONE") });
    }),
);
it.effect("the person and agent racing settle one matching answer in the helper journal", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* start(h);
    const q = yield* ask(a);
    yield* Effect.all(
      [
        a.child.session.reply(q.id, { action: "accept", content: { target: "mac" } }),
        h.helpers
          .forStarter({ kind: "matter" }, "claude")
          .answer({ question: q.id, answers: { target: "linux" } }),
      ],
      { concurrency: 2 },
    );
    const answer = yield* Fiber.join(q.waiting);
    const linux = answer.action === "accept" && answer.content.target === "linux";
    yield* a.child.whenEntry((e) => e.kind === "asked");
    expect(a.child.of("asked")).toHaveLength(1);
    expect(a.child.of("asked")[0]).toMatchObject({
      reply: { kind: "answered", answers: [{ chose: [linux ? "Linux" : "macOS"] }] },
    });
    expect(a.child.of("asked")[0]?.answeredBy).toBe(linux ? "claude" : undefined);
  }),
);
it.effect.each([undefined, "unreported"])(
  "a helper's question with call %s stays in its own turn",
  (callId) =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const a = yield* start(h);
      const waiting = yield* Effect.forkScoped(a.c.host.ask({ ...question, call: callId }));
      const view = yield* a.child.whenView((v) => v.questions.length === 1);
      const id = view.questions[0]?.id ?? "";
      yield* h.helpers
        .forStarter({ kind: "matter" }, "claude")
        .answer({ question: id, answers: { target: "linux" } });
      yield* Fiber.join(waiting);
      expect(yield* a.child.whenEntry((e) => e.kind === "asked")).toMatchObject({
        turn: a.work.turn,
        answeredBy: "claude",
      });
      expect(h.parent.of("asked")).toEqual([]);
    }),
);
it.effect.each(["fallback", "unmarked"] as const)(
  "a %s driver confirmation is the person's alone",
  (kind) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({ parent: "codex" });
      const a = yield* start(h, "Review", "claude");
      const refusal = refusalOf("fallback", { originalModel: "opus", fallbackModel: "sonnet" });
      const form = driverForm({
        id: "driver-form",
        sessionID: "child",
        title: "Continue?",
        fields: [{ key: "continue", type: "boolean", required: true }],
      });
      const request = kind === "fallback" ? refusal?.request : form;
      if (!request) throw new Error("No confirmation");
      const waiting = yield* Effect.forkScoped(a.c.host.ask(request));
      const view = yield* a.child.whenView((v) => v.questions.length === 1);
      const id = view.questions[0]?.id ?? "";
      expect(
        yield* h.helpers
          .forStarter({ kind: "matter" }, "codex")
          .answer({ question: id, answers: { choice: "retry_fallback", continue: true } }),
      ).toMatchObject({ failed: true, text: expect.stringContaining("SUBAGENT_QUESTION_GONE") });
      expect(h.parent.of("matter")).toEqual([]);
      const content = kind === "fallback" ? { choice: "retry_fallback" } : { continue: true };
      yield* a.child.session.reply(id, { action: "accept", content });
      expect(yield* Fiber.join(waiting)).toEqual({ action: "accept", content });
      expect(yield* a.child.whenEntry((e) => e.kind === "asked")).not.toHaveProperty("answeredBy");
    }),
);

it.effect(
  "a native child inside our run asks an agent question that its caller can answer under that run",
  () =>
    Effect.gen(function* () {
      const parent = yield* helperHarness();
      const h = yield* start(parent);
      const lines = recorded("subagent-v1");
      const root = rootOf(lines);
      const nativeStart = lines.find(
        (line) => line.method === "turn/started" && line.params.threadId !== root,
      );
      if (!nativeStart?.params.turn || !nativeStart.params.threadId)
        throw new Error("No native child turn");
      const { threadId, turn } = nativeStart.params;
      const { table, stopped, ended, events } = replay(
        "subagent-v1",
        (line) =>
          line.method === nativeStart.method &&
          line.params.threadId === threadId &&
          line.params.turn?.id === turn.id,
      );
      expect(stopped).toEqual(nativeStart);
      expect(ended).toBeUndefined();
      expect(
        events.filter((event) => event.kind === "subagent").map((event) => event.state),
      ).toEqual(["running"]);
      table.take(nativeStart.method, nativeStart.params);
      const owner = table.ownerOf(threadId, turn.id);
      expect(owner).toEqual({ turn: "turn-1", parent: expect.any(String) });
      expect(table.subagentRunning(owner?.parent ?? "")).toEqual({ threadId, turnId: turn.id });
      const parsed = askedOf(
        "item/tool/requestUserInput",
        {
          threadId,
          turnId: turn.id,
          itemId: "native-q",
          isBlocking: true,
          autoResolutionMs: null,
          questions: [
            {
              id: "target",
              header: "Target",
              question: "Which target?",
              options: [{ label: "Linux", description: "Target Linux" }],
              isOther: false,
              isSecret: false,
            },
          ],
        },
        "native-q",
        table,
      );
      if (parsed?.kind !== "question") throw new Error("No question");
      expect(parsed.card.kind).toBe("agent");
      const waiting = yield* Effect.forkScoped(h.c.host.ask(parsed.card));
      const view = yield* h.child.whenView((v) => v.questions.length === 1);
      const id = view.questions[0]?.id ?? "";
      const notice = yield* parent.parent.whenEntry(
        (e) => e.kind === "matter" && !!e.data?.includes(id),
      );
      expect(notice).toMatchObject({ report: expect.any(String) });
      expect(
        yield* parent.helpers
          .forStarter({ kind: "matter" }, "claude")
          .answer({ question: id, answers: { q0: "Linux" } }),
      ).toMatchObject({ failed: false });
      expect(parsed.reply(yield* Fiber.join(waiting))).toEqual({
        answers: { target: { answers: ["Linux"] } },
      });
      expect(yield* h.child.whenEntry((e) => e.kind === "asked")).toMatchObject({
        turn: h.work.turn,
      });
    }),
);

it.effect("a quark answers only its own agent's helper question", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* start(h);
    const q = yield* ask(a);
    const by = { kind: "outside", name: "Reviewer" } as const;
    const quarks = yield* setup({
      answerHelper: (_address, id, answers, stamp) =>
        a.child.session.answerQuestion(id, answers, stamp),
    });
    yield* quarks.sessions.get(owner("worker"), quarks.descriptor, "t");
    yield* quarks.sessions.get(owner("other"), quarks.descriptor, "t");
    const own = quarks.made[0];
    const other = quarks.made[1];
    if (!own || !other) throw new Error("No agents");
    own.current = {
      ...own.current,
      helpers: [
        {
          helper: a.helper,
          address: {
            kind: "helper",
            parent: {
              kind: "quark",
              installation: "inst-a",
              key: "worker",
              record: "a".repeat(32),
            },
            helper: a.helper,
          },
          call: "start",
          name: "Review",
          approvals: [],
          questions: (yield* a.child.session.view).questions,
        },
      ],
    };
    yield* quarks.sessions.answerQuestion(owner("other"), q.id, { target: "mac" }, by);
    expect((yield* a.child.session.view).questions[0]?.id).toBe(q.id);
    expect(other.answeredQuestions).toHaveLength(1);
    yield* quarks.sessions.answerQuestion(owner("worker"), q.id, { target: "linux" }, by);
    expect(yield* Fiber.join(q.waiting)).toEqual({
      action: "accept",
      content: { target: "linux" },
    });
    expect(own.answeredQuestions).toEqual([]);
    expect(yield* a.child.whenEntry((e) => e.kind === "asked")).toMatchObject({ answeredBy: by });
    yield* quarks.sessions.delete(owner("worker"));
    expect(yield* code(quarks.sessions.answerQuestion(owner("worker"), q.id, {}, by))).toBe(
      "AGENT_NOT_OPEN",
    );
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("what the person answered on a helper's card is told to its starter as theirs", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* start(h);
    const q = yield* ask(a);
    yield* a.child.session.reply(q.id, { action: "accept", content: { target: "mac" } });
    yield* Fiber.join(q.waiting);
    yield* a.child.finish(a.c, a.work.turn);
    const report = yield* h.parent.whenEntry(
      (e) => e.kind === "matter" && e.id.startsWith(`helper:${a.helper}:`),
    );
    expect(report.kind === "matter" && report.text).toBe(
      'Codex subagent "Review" ended without a final reply\nThe person, asked "Which target?" by it, answered: macOS.',
    );
  }),
);

it.effect("a question notice whose sending append failed stays conditional after retry", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* start(h);
    yield* h.parent.session.send({ text: "Keep working" });
    const c = h.connected.current;
    if (!c) throw new Error("No parent");
    const p = yield* Queue.take(c.prompts);
    const q = yield* ask(a);
    const notice = yield* h.parent.whenEntry(
      (e) =>
        e.id === `helper-question:${q.id}` && e.kind === "matter" && e.delivery?.state === "queued",
    );
    h.parent.disk.beforeAppend = async (text) => {
      if (text.includes('"kind":"matter"') && text.includes('"state":"sending"'))
        throw new Error("ENOSPC");
    };
    yield* h.parent.finish(c, p.turn);
    yield* h.parent.whenView((v) => !!v.transcriptProblem);
    yield* a.child.session.reply(q.id, { action: "accept", content: { target: "linux" } });
    yield* Fiber.join(q.waiting);
    h.parent.disk.beforeAppend = undefined;
    yield* h.parent.session.retryWrites();
    expect(yield* Queue.size(c.prompts)).toBe(0);
    expect(h.parent.of("matter").find((e) => e.id === notice.id)).toMatchObject({
      delivery: { state: "dropped" },
    });
  }),
);

it.effect("a helper in Plan returns its proposal to the parent from its own conversation", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "own" });
    const started = yield* call(h, "plan", {
      engine: "codex",
      access: "read",
      description: "Plan",
      prompt: "Plan it.",
    });
    const child = h.child(started.id);
    const c = yield* child.opened;
    const work = yield* Queue.take(c.prompts);
    expect(c.start.mode).toBe("plan");
    yield* c.emit({ kind: "proposal", turn: work.turn, id: "plan", text: "1. Read\n2. Report" });
    yield* child.whenEntry((e) => e.kind === "proposal");
    yield* child.finish(c, work.turn);
    const report = yield* h.parent.whenEntry(
      (e) => e.kind === "matter" && e.text.endsWith("answered"),
    );
    expect(report).toMatchObject({ data: expect.stringContaining("1. Read\n2. Report") });
  }),
);
it.effect(
  "a helper's question outlasts parent Stop and Reconnect; the helper can't answer it itself",
  () =>
    Effect.gen(function* () {
      const h = yield* helperHarness();
      const a = yield* start(h);
      const q = yield* ask(a);
      yield* h.parent.whenView((v) => v.helpers?.[0]?.questions.length === 1);
      expect(
        yield* a.child.session.subagent({
          tool: "answer",
          input: { question: q.id, answers: { target: "linux" } },
        }),
        // Its own answer tool reaches only helpers it started.
      ).toMatchObject({ failed: true, text: expect.stringContaining("SUBAGENT_QUESTION_GONE") });
      yield* h.parent.session.stop();
      expect((yield* a.child.session.view).questions[0]?.id).toBe(q.id);
      yield* h.parent.session.reconnect();
      expect((yield* a.child.session.view).questions[0]?.id).toBe(q.id);
      expect(
        yield* h.parent.session.subagent({
          tool: "answer",
          input: { question: q.id, answers: { target: "mac" } },
        }),
      ).toMatchObject({ failed: false });
      expect(yield* Fiber.join(q.waiting)).toEqual({
        action: "accept",
        content: { target: "mac" },
      });
    }),
);

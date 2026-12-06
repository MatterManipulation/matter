import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { makeSessionAsks } from "../src/agent/engine-session/asks.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import type { SessionView } from "../src/agent/view.ts";
import { sessionHarness, textOf } from "./session-harness.ts";

const approval = {
  id: "p1",
  title: "run rm -rf build",
  options: [
    { id: "yes", name: "Allow", kind: "allow_once" as const },
    { id: "no", name: "Deny", kind: "reject_once" as const },
  ],
};

it.effect(
  "in full access everything is on the table: even a request the engine's own safety check marks goes ahead unasked",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "force push" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      expect(yield* connection.host.approve({ ...approval, defaultToNo: true })).toEqual({
        option: "yes",
        unasked: true,
      });
      expect((yield* h.session.view).approvals).toEqual([]);
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect(
  "in full access a request is allowed once; in another mode the person answers it on a card",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "clean up" });
      const connection = yield* h.opened;
      const first = yield* Queue.take(connection.prompts);
      expect(yield* connection.host.approve(approval)).toEqual({ option: "yes", unasked: true });
      yield* h.finish(connection, first.turn);
      yield* h.session.setMode("default");
      expect((yield* h.session.view).mode?.current).toBe("default");
      expect(h.saved().mode).toBe("default");
      yield* h.session.send({ text: "clean up again" });
      const next = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "tool",
        turn: next.turn,
        call: "c1",
        report: { title: "Clean up", status: "pending" },
      });
      const step = yield* h.whenEntry((entry) => entry.kind === "tool");
      const asking = yield* Effect.forkScoped(
        connection.host.approve({ ...approval, call: "c1", defaultToNo: true }),
      );
      const view = yield* h.whenView((view) => view.approvals.length === 1);
      const card = view.approvals[0];
      expect(card).toMatchObject({ title: approval.title, defaultToNo: true, call: step.id });
      yield* h.session.answer(card?.id ?? "", "maybe");
      expect((yield* h.session.view).approvals).toHaveLength(1);
      yield* h.session.answer(card?.id ?? "", "no");
      expect(yield* Fiber.join(asking)).toEqual({ option: "no" });
      expect((yield* h.session.view).approvals).toEqual([]);
      // When the card was shown is kept with the answer: the turn waited from then.
      expect(h.of("answer")).toMatchObject([
        {
          turn: next.turn,
          call: step.id,
          decision: "reject_once",
          engine: "claude",
          askedAt: card?.askedAt,
        },
      ]);
      expect(h.of("note")).toEqual([]);
    }),
);

it.effect(
  "a decline's reason is kept under the step and reaches the agent: with the decline on an engine that takes it, from Matter right after on one that doesn't",
  () =>
    Effect.gen(function* () {
      for (const declineNotes of [true, false]) {
        const h = yield* sessionHarness({ declineNotes }, { access: "asks" });
        yield* h.session.send({ text: "clean up" });
        const connection = yield* h.opened;
        const prompt = yield* Queue.take(connection.prompts);
        yield* connection.emit({
          kind: "tool",
          turn: prompt.turn,
          call: "c1",
          report: { title: "Clean up", status: "pending" },
        });
        yield* h.whenEntry((entry) => entry.kind === "tool");
        const asking = yield* Effect.forkScoped(
          connection.host.approve({ ...approval, call: "c1" }),
        );
        const view = yield* h.whenView((view) => view.approvals.length === 1);
        const card = view.approvals[0]?.id ?? "";
        expect(yield* Effect.flip(h.session.answer(card, "yes", "not now"))).toMatchObject({
          code: "NOTE_WITHOUT_DECLINE",
        });
        expect((yield* h.session.view).approvals).toHaveLength(1);
        yield* h.session.answer(card, "no", "Keep the build folder, I need it");
        expect(yield* Fiber.join(asking)).toEqual(
          declineNotes
            ? { option: "no", note: "Keep the build folder, I need it" }
            : { option: "no" },
        );
        expect(h.of("answer")).toMatchObject([
          { decision: "reject_once", note: "Keep the build folder, I need it" },
        ]);
        expect(yield* Queue.size(connection.prompts)).toBe(0);
        if (!declineNotes)
          expect(h.of("matter")).toMatchObject([{ delivery: { state: "queued" } }]);
        yield* h.finish(connection, prompt.turn);
        if (!declineNotes) {
          const next = yield* Queue.take(connection.prompts);
          expect(textOf(next)).toContain("Keep the build folder, I need it");
          yield* h.finish(connection, next.turn);
        }
        expect(h.of("turn")).toHaveLength(declineNotes ? 1 : 2);
      }
    }),
);

it.effect(
  "an answer is kept whether its call's record is written yet or the request names no call",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { access: "asks" });
      yield* h.session.send({ text: "clean up" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      for (const call of ["not-yet", undefined]) {
        const asking = yield* Effect.forkScoped(
          connection.host.approve({ ...approval, ...(call ? { call } : {}) }),
        );
        const view = yield* h.whenView((view) => view.approvals.length === 1);
        yield* h.session.answer(view.approvals[0]?.id ?? "", "yes");
        yield* Fiber.join(asking);
      }
      yield* h.finish(connection, prompt.turn);
      expect(h.of("tool")).toEqual([]);
      expect(h.of("answer").map(({ call, decision }) => ({ call, decision }))).toEqual([
        { call: toolEntryId("fake-1", "not-yet"), decision: "allow_once" },
        { call: undefined, decision: "allow_once" },
      ]);
    }),
);

it.effect(
  "the engine's own plan mode is followed, and its way back to the person's mode, and Stop answers a waiting card as cancelled",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { mode: "default" } });
      yield* h.session.send({ text: "go" });
      const connection = yield* h.opened;
      yield* Queue.take(connection.prompts);
      expect(connection.start.mode).toBe("default");
      yield* connection.emit({ kind: "mode", mode: "plan" });
      yield* h.whenView((view) => view.mode?.current === "plan");
      yield* connection.emit({ kind: "mode", mode: "default" });
      yield* h.whenView((view) => view.mode?.current === "default");
      const asking = yield* Effect.forkScoped(connection.host.approve(approval));
      yield* h.whenView((view) => view.approvals.length === 1);
      yield* h.session.stop();
      expect(yield* Fiber.join(asking)).toEqual({ cancelled: true });
      expect((yield* h.session.view).approvals).toEqual([]);
    }),
);

it.effect(
  "the conversation keeps what the person was asked and answered, under the call that asked, and a decline too",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "make a quark" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "tool",
        turn: prompt.turn,
        call: "c1",
        report: { title: "Ask a question", status: "pending" },
      });
      const step = yield* h.whenEntry((entry) => entry.kind === "tool");
      const fields = [
        {
          key: "engine",
          title: "Which database?",
          kind: "choice" as const,
          required: true,
          options: [
            { value: "sqlite", title: "SQLite" },
            { value: "pg", title: "Postgres" },
          ],
          own: true as const,
        },
      ];
      const asking = yield* Effect.forkScoped(
        connection.host.ask({ kind: "agent", id: "q1", call: "c1", fields }),
      );
      const view = yield* h.whenView((view) => view.questions.length === 1);
      // The agent's own question has no words but its fields'.
      expect(view.questions[0]).not.toHaveProperty("message");
      yield* h.session.reply(view.questions[0]?.id ?? "", {
        action: "accept",
        content: { engine: { own: "DuckDB" } },
      });
      expect(yield* Fiber.join(asking)).toEqual({
        action: "accept",
        content: { engine: { own: "DuckDB" } },
      });
      expect(yield* h.whenEntry((entry) => entry.kind === "asked")).toMatchObject({
        turn: prompt.turn,
        call: step.id,
        askedAt: view.questions[0]?.askedAt,
        reply: {
          kind: "answered",
          answers: [{ question: "Which database?", chose: [], said: "DuckDB" }],
        },
      });
      // One that names no call is kept in the turn running now.
      const again = yield* Effect.forkScoped(
        connection.host.ask({ kind: "agent", id: "q2", message: "Set up the quark", fields }),
      );
      const next = yield* h.whenView((view) => view.questions.length === 1);
      yield* h.session.reply(next.questions[0]?.id ?? "", { action: "decline" });
      expect(yield* Fiber.join(again)).toEqual({ action: "decline" });
      const declined = yield* h.whenEntry(
        (entry) => entry.kind === "asked" && entry.reply.kind === "declined",
      );
      expect(declined).toMatchObject({
        turn: prompt.turn,
        message: "Set up the quark",
        reply: { kind: "declined", questions: ["Which database?"] },
      });
      expect(declined).not.toHaveProperty("call");
    }),
);

it.effect(
  "the agent asks the person on a card of fields; an answer that fits goes back, and Stop cancels one still open",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "make a quark" });
      const connection = yield* h.opened;
      yield* Queue.take(connection.prompts);
      const asking = yield* Effect.forkScoped(
        connection.host.ask({
          kind: "agent",
          id: "q1",
          message: "Which database?",
          fields: [
            {
              key: "engine",
              title: "Engine",
              kind: "choice",
              required: true,
              options: ["sqlite", "pg"].map((value) => ({ value, title: value })),
            },
          ],
        }),
      );
      const view = yield* h.whenView((view) => view.questions.length === 1);
      const card = view.questions[0];
      expect(card).toMatchObject({
        message: "Which database?",
        fields: [{ key: "engine", kind: "choice", required: true }],
      });
      yield* h.session.reply(card?.id ?? "", { action: "accept", content: { engine: "mysql" } });
      expect((yield* h.session.view).questions).toHaveLength(1);
      yield* h.session.reply(card?.id ?? "", { action: "accept", content: { engine: "pg" } });
      expect(yield* Fiber.join(asking)).toEqual({ action: "accept", content: { engine: "pg" } });
      // The answer that didn't fit was never kept: the first kept is the one that went.
      expect(yield* h.whenEntry((entry) => entry.kind === "asked")).toMatchObject({
        reply: { kind: "answered", answers: [{ chose: ["pg"] }] },
      });
      // Unsupported upstream form types are parsed in the driver, before this contract.
      const next = yield* Effect.forkScoped(
        connection.host.ask({
          kind: "agent",
          id: "q2",
          message: "Name?",
          fields: [{ key: "name", title: "Name", kind: "text", required: false }],
        }),
      );
      yield* h.whenView((view) => view.questions.length === 1);
      yield* h.session.stop();
      expect(yield* Fiber.join(next)).toEqual({ action: "cancel" });
      expect((yield* h.session.view).questions).toEqual([]);
    }),
);

it.effect(
  "an option that chooses a mode is the person choosing it: the mode is theirs for the conversation before the engine hears the answer, and the engine's move to it is followed",
  () =>
    Effect.gen(function* () {
      const modes = [
        { id: "default", name: "Default" },
        { id: "acceptEdits", name: "Accept edits" },
      ];
      const catalogue = { mode: "default", modes, options: [], commands: [], images: false };
      const h = yield* sessionHarness({ catalogue }, { access: "asks" });
      yield* h.session.send({ text: "fix the typo" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      expect(connection.start.mode).toBe("default");
      const edits = {
        id: "edits",
        name: "Allow edits for this conversation",
        kind: "allow_always" as const,
      };
      const asking = yield* Effect.forkScoped(
        connection.host.approve({
          ...approval,
          options: [
            { id: "yes", name: "Allow", kind: "allow_once" },
            { ...edits, mode: "acceptEdits" },
            { id: "no", name: "Deny", kind: "reject_once" },
          ],
        }),
      );
      const card = (yield* h.whenView((view) => view.approvals.length === 1)).approvals[0];
      // The card shows the choice; which mode it chooses stays Matter's.
      expect(card?.options[1]).toEqual(edits);
      yield* h.session.answer(card?.id ?? "", "edits");
      expect(yield* Fiber.join(asking)).toEqual({ option: "edits" });
      expect(h.saved().mode).toBe("acceptEdits");
      // The engine moves itself there, as Claude does with the answer: it is followed.
      yield* connection.emit({ kind: "mode", mode: "acceptEdits" });
      yield* h.whenView((view) => view.mode?.current === "acceptEdits");
      expect((yield* h.session.view).connection.state).not.toBe("needsChoice");
      expect(h.of("note")).toEqual([]);
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect(
  "a decline with words is a no to the turn's asking: every other card of the turn still waiting is declined with the same words, on an engine that takes them and on one that doesn't; one without words declines its own card alone",
  () =>
    Effect.gen(function* () {
      for (const declineNotes of [true, false]) {
        const h = yield* sessionHarness({ declineNotes }, { access: "asks" });
        yield* h.session.send({ text: "edit three files" });
        const connection = yield* h.opened;
        const prompt = yield* Queue.take(connection.prompts);
        const ask = (id: string) =>
          Effect.forkScoped(connection.host.approve({ ...approval, id, title: `edit ${id}` }));
        const [a, b, c] = [yield* ask("a"), yield* ask("b"), yield* ask("c")];
        const cards = (yield* h.whenView((view) => view.approvals.length === 3)).approvals;
        // Without words: that card alone.
        yield* h.session.answer(cards[0]?.id ?? "", "no");
        expect(yield* Fiber.join(a)).toEqual({ option: "no" });
        expect((yield* h.session.view).approvals).toHaveLength(2);
        // With words: the rest of the turn's cards too.
        yield* h.session.answer(cards[1]?.id ?? "", "no", "Stop, don't change them");
        const declined = declineNotes
          ? { option: "no", note: "Stop, don't change them" }
          : { option: "no" };
        expect([yield* Fiber.join(b), yield* Fiber.join(c)]).toEqual([declined, declined]);
        expect((yield* h.session.view).approvals).toEqual([]);
        expect(h.of("answer").map((entry) => [entry.decision, entry.note])).toEqual([
          ["reject_once", undefined],
          ["reject_once", "Stop, don't change them"],
          ["reject_once", "Stop, don't change them"],
        ]);
        // An engine that takes no reason hears it once from Matter.
        expect(h.of("matter")).toHaveLength(declineNotes ? 0 : 1);
        yield* h.finish(connection, prompt.turn);
      }
    }),
);

it.effect(
  "an engine that asks one card at a time, as Claude does, has the rest of the batch the decline was a no to: calls the turn announced before it are declined with the same words as they ask, and a call it announces after is asked as any",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({ declineNotes: true }, { access: "asks" });
      yield* h.session.send({ text: "edit three files" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      const announce = (call: string) =>
        connection.emit({
          kind: "tool",
          turn: prompt.turn,
          call,
          report: { title: `Write ${call}`, status: "pending" },
        });
      for (const call of ["c1", "c2", "c3"]) yield* announce(call);
      yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Write c3");
      const ask = (call: string) =>
        Effect.forkScoped(
          connection.host.approve({ ...approval, id: call, call, title: `Write ${call}` }),
        );
      const first = yield* ask("c1");
      const card = (yield* h.whenView((view) => view.approvals.length === 1)).approvals[0];
      yield* h.session.answer(card?.id ?? "", "no", "Stop, don't change them");
      expect(yield* Fiber.join(first)).toEqual({ option: "no", note: "Stop, don't change them" });
      // The batch's next card never shows: it is declined with the same words.
      expect(yield* Fiber.join(yield* ask("c2"))).toEqual({
        option: "no",
        note: "Stop, don't change them",
      });
      expect((yield* h.session.view).approvals).toEqual([]);
      // A call the turn announces after the decline is asked as any.
      yield* announce("c4");
      yield* h.whenEntry((entry) => entry.kind === "tool" && entry.title === "Write c4");
      const later = yield* ask("c4");
      yield* h.whenView((view) => view.approvals.length === 1);
      expect(h.of("answer").map((entry) => [entry.call, entry.note])).toEqual([
        [card?.call, "Stop, don't change them"],
        [expect.stringContaining("c2"), "Stop, don't change them"],
      ]);
      yield* Fiber.interrupt(later);
      yield* h.finish(connection, prompt.turn);
    }),
);

it.effect(
  "an option that chooses a mode the conversation doesn't offer is refused before anything is recorded: the card stays and the person's mode is theirs",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { access: "asks" });
      yield* h.session.send({ text: "fix the typo" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      const before = h.saved().mode;
      const asking = yield* Effect.forkScoped(
        connection.host.approve({
          ...approval,
          options: [
            { id: "yes", name: "Allow", kind: "allow_once" },
            {
              id: "all",
              name: "Allow for this conversation",
              kind: "allow_always",
              mode: "anything",
            },
            { id: "no", name: "Deny", kind: "reject_once" },
          ],
        }),
      );
      const card = (yield* h.whenView((view) => view.approvals.length === 1)).approvals[0];
      expect(yield* Effect.flip(h.session.answer(card?.id ?? "", "all"))).toMatchObject({
        code: "AGENT_MODE_UNAVAILABLE",
      });
      expect(h.saved().mode).toBe(before);
      expect((yield* h.session.view).approvals).toHaveLength(1);
      expect((yield* h.session.view).mode?.choice).toBeUndefined();
      yield* h.session.answer(card?.id ?? "", "no");
      expect(yield* Fiber.join(asking)).toEqual({ option: "no" });
      yield* h.finish(connection, prompt.turn);
    }),
);

for (const kind of ["approval", "question"] as const) {
  it.effect(`interrupting a host ${kind} removes its card before interruption completes`, () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<void>();
      let cards: Partial<SessionView> = {};
      const asks = yield* makeSessionAsks({
        spawn: () => Effect.void,
        live: Effect.succeed({ link: {}, session: { id: "session" } }),
        turns: {
          turn: Effect.succeed(undefined),
          underRunningSubagent: () => Effect.succeed(false),
          requestWithdrawn: () => Effect.void,
        },
        deps: { engine: "claude", driver: { declineNotes: true, questionNotes: true } },
        policy: () => Effect.succeed(undefined),
        chooseMode: () => Effect.void,
        openSteps: () => Effect.succeed(new Set()),
        latest: () => Effect.succeed(undefined),
        goneAhead: () => Effect.void,
        record: () => Effect.succeed(true),
        hold: () => Effect.void,
        tell: () => Effect.void,
        drain: () => Effect.void,
        set: (patch) =>
          Effect.sync(() => {
            cards = patch;
            if (patch.approvals?.length || patch.questions?.length)
              Deferred.doneUnsafe(shown, Exit.void);
          }),
      });
      const waiting =
        kind === "approval"
          ? asks.permission({
              id: "request",
              title: "Run?",
              options: [{ id: "allow", name: "Allow", kind: "allow_once" }],
            })
          : asks.question({ kind: "agent", id: "question", message: "Which?", fields: [] });
      const fiber = yield* waiting.pipe(Effect.forkScoped);
      yield* Deferred.await(shown);
      expect(kind === "approval" ? cards.approvals : cards.questions).toHaveLength(1);
      yield* Fiber.interrupt(fiber);
      expect(cards.approvals).toEqual([]);
      expect(cards.questions).toEqual([]);
    }),
  );
}

it.effect(
  "a reply to a question from a connection that has ended keeps no record and goes nowhere",
  () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<void>();
      let live: { link: object; session: { id: string } } | undefined = {
        link: {},
        session: { id: "session" },
      };
      let cards: Partial<SessionView> = {};
      const recorded: string[] = [];
      const asks = yield* makeSessionAsks({
        spawn: () => Effect.void,
        live: Effect.sync(() => live),
        turns: {
          turn: Effect.succeed(undefined),
          underRunningSubagent: () => Effect.succeed(false),
          requestWithdrawn: () => Effect.void,
        },
        deps: { engine: "claude", driver: { declineNotes: true, questionNotes: true } },
        policy: () => Effect.succeed(undefined),
        chooseMode: () => Effect.void,
        openSteps: () => Effect.succeed(new Set()),
        latest: () => Effect.succeed(undefined),
        goneAhead: () => Effect.void,
        record: (entry) => Effect.sync(() => recorded.push(entry.kind) > 0),
        hold: () => Effect.void,
        tell: () => Effect.void,
        drain: () => Effect.void,
        set: (patch) =>
          Effect.sync(() => {
            cards = patch;
            if (patch.questions?.length) Deferred.doneUnsafe(shown, Exit.void);
          }),
      });
      const asking = yield* asks
        .question({ kind: "agent", id: "question", message: "Which?", fields: [] })
        .pipe(Effect.forkScoped);
      yield* Deferred.await(shown);
      const id = cards.questions?.[0]?.id ?? "";
      // The connection ended; its cards are cancelled just after.
      live = undefined;
      yield* asks.reply(id, { action: "accept", content: {} });
      expect(recorded).toEqual([]);
      expect(cards.questions).toEqual([]);
      expect(asking.pollUnsafe()).toBeUndefined();
    }),
);

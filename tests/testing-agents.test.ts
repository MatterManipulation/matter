// What a quark's test does with its scripted agents, in either runner: the
// journals it writes reach the quark as Matter's news does, a message starts a
// turn or goes into the running one, and what Matter would refuse, hold,
// stop or delete, it does, recorded for the test to read.

import { expect, it } from "@effect/vitest";
import { defineService } from "@matter/sdk";
import { Agents, defineQuark, implement, Quark } from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { Probe } from "./fixtures/runner-probe/src/service.ts";

const Desk = defineService("desk", {
  /** Opens the agent under `key`, gives it `text`, and answers its entries' kinds. */
  ask: { input: { key: Schema.String, text: Schema.String } },
  entries: { input: { key: Schema.String }, output: Schema.Array(Schema.String) },
  /** Whether the agent under `key` runs a turn, by its status. */
  running: { input: { key: Schema.String }, output: Schema.Boolean },
  stop: { input: { key: Schema.String } },
  answerQuestion: {
    input: { question: Schema.String, answers: Schema.Record(Schema.String, Schema.String) },
    tool: { title: "Answer the scribe", description: "Answers the scribe's open question." },
  },
  remove: { input: { key: Schema.String } },
  choose: { input: { key: Schema.String, option: Schema.String, value: Schema.String } },
  move: {
    input: { key: Schema.String, engine: Schema.String, model: Schema.optional(Schema.String) },
  },
  models: { input: { engine: Schema.String }, output: Schema.Array(Schema.String) },
  engines: { output: Schema.Array(Schema.String) },
});

for (const runner of ["startQuark", "runQuark"] as const) {
  const run = runner === "startQuark" ? it.effect : it.live;
  run(
    `${runner} answers the scripted agent's open question as the agent behind the call, never from the window`,
    () =>
      Effect.gen(function* () {
        const quark = yield* runner === "startQuark"
          ? startQuark(desk)
          : runQuark({ folder: "tests/fixtures/runner-probe" });
        if (runner === "startQuark") yield* quark.call(Desk.entries, { key: "scribe" });
        const answer = runner === "startQuark" ? Desk.answerQuestion : Probe.answerQuestion;
        const before = quark.agents.journal("scribe").state;
        const pending = {
          id: "q1",
          kind: "question" as const,
          title: "Which target?",
          question: {
            fields: [
              {
                key: "target",
                title: "Which target?",
                required: true,
                kind: "choice" as const,
                options: [{ value: "Linux", title: "Linux" }],
              },
            ],
          },
        };
        yield* quark.agents.news("scribe", {
          state: {
            ...before,
            settled: false,
            waiting: [pending, { id: "a1", kind: "approval", title: "Run a command" }],
          },
        });
        expect(
          yield* Effect.flip(quark.agent.call(answer, { question: "a1", answers: {} })),
        ).toMatchObject({ _tag: "QUESTION_GONE" });
        // The person's own press in the window has no agent behind it.
        expect(
          yield* Effect.flip(quark.call(answer, { question: "q1", answers: { target: "Linux" } })),
        ).toMatchObject({ _tag: "NO_CALLING_AGENT" });
        yield* quark.agent.call(answer, { question: "q1", answers: { target: "Linux" } });
        expect(quark.agents.journal("scribe")).toMatchObject({
          state: { waiting: [{ id: "a1" }] },
          entries: [
            {
              kind: "asked",
              id: "q1",
              // Stamped from the call, as Matter words it.
              answeredBy:
                runner === "startQuark"
                  ? 'an agent outside Matter ("Test client")'
                  : 'an agent outside Matter ("@matter/testing")',
              reply: {
                kind: "answered",
                answers: [{ question: "Which target?", chose: ["Linux"] }],
              },
            },
          ],
        });
        expect(
          yield* Effect.flip(
            quark.agent.call(answer, { question: "q1", answers: { target: "Linux" } }),
          ),
        ).toMatchObject({ _tag: "QUESTION_GONE" });
      }),
  );
}

const desk = defineQuark({
  services: [Desk],
  start: Effect.gen(function* () {
    const { dataDir } = yield* Quark;
    const open = (key: string) => Agents.open({ key, name: key, folder: dataDir });
    return [
      implement(Desk, {
        ask: ({ key, text }) =>
          Effect.scoped(Effect.flatMap(open(key), (agent) => agent.tell(text))),
        entries: ({ key }) =>
          Effect.scoped(
            Effect.flatMap(open(key), (agent) =>
              Effect.map(agent.read(0), (all) => all.map((entry) => entry.kind)),
            ),
          ),
        running: ({ key }) =>
          Effect.scoped(
            Effect.flatMap(open(key), (agent) =>
              agent.changes.pipe(
                Stream.runHead,
                Effect.map((head) => head._tag === "Some" && head.value.value.state.running),
                Effect.orDie,
              ),
            ),
          ),
        answerQuestion: ({ question, answers }) =>
          Effect.scoped(
            Effect.flatMap(open("scribe"), (agent) => agent.answerQuestion(question, answers)),
          ),
        stop: ({ key }) => Effect.scoped(Effect.flatMap(open(key), (agent) => agent.stop())),
        remove: ({ key }) => Effect.scoped(Effect.flatMap(open(key), (agent) => agent.delete())),
        choose: ({ key, option, value }) =>
          Effect.scoped(Effect.flatMap(open(key), (agent) => agent.setOption(option, value))),
        move: ({ key, engine, model }) =>
          Effect.scoped(
            Effect.flatMap(open(key), (agent) => agent.switchEngine(engine as never, model)),
          ),
        models: ({ engine }) =>
          Effect.map(Agents.options(engine as never), ({ options }) =>
            options.flatMap((option) => option.values.map((each) => each.value)),
          ),
        engines: () => Effect.map(Agents.engines, (all) => all.map((each) => each.id)),
      }),
    ];
  }),
});

it.effect("a message starts a turn the test ends, and one in its turn goes into it", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(desk);
    yield* quark.call(Desk.ask, { key: "scribe", text: "first" });
    expect(yield* quark.call(Desk.running, { key: "scribe" })).toBe(true);
    yield* quark.call(Desk.ask, { key: "scribe", text: "more" });
    expect(yield* quark.call(Desk.entries, { key: "scribe" })).toEqual([
      "start",
      "message",
      "message",
    ]);
    yield* quark.agents.finish("scribe", "completed", "Done.");
    expect(yield* quark.call(Desk.running, { key: "scribe" })).toBe(false);
    expect(yield* quark.call(Desk.entries, { key: "scribe" })).toEqual([
      "start",
      "message",
      "message",
      "reply",
      "turn",
    ]);
    expect(quark.agents.messages).toMatchObject([
      { kind: "quark", key: "scribe", text: "first" },
      { kind: "quark", key: "scribe", text: "more" },
    ]);
  }),
);

it.effect("a journal the test writes is the quark's to read, and a working agent works", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(desk);
    yield* quark.call(Desk.entries, { key: "scribe" });
    const turn = yield* quark.agents.working("scribe");
    yield* quark.agents.news("scribe", {
      entries: [{ kind: "reply", id: "said", at: 1, turn, text: "Looking." }],
    });
    yield* quark.agents.personWrites("scribe", "Also this.");
    expect(yield* quark.call(Desk.running, { key: "scribe" })).toBe(true);
    expect(yield* quark.call(Desk.entries, { key: "scribe" })).toEqual([
      "start",
      "reply",
      "message",
    ]);
    expect(quark.agents.journal("scribe").entries.at(-1)).toMatchObject({
      from: { kind: "person" },
      text: "Also this.",
      delivery: { turn },
    });
  }),
);

it.effect("stopping ends the agent's turn as cancelled; a deleted agent is gone", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(desk);
    yield* quark.call(Desk.ask, { key: "scribe", text: "go" });
    yield* quark.call(Desk.stop, { key: "scribe" });
    expect(quark.agents.stopped).toEqual(["scribe"]);
    expect(quark.agents.journal("scribe").entries.at(-1)).toMatchObject({
      kind: "turn",
      outcome: "cancelled",
    });
    yield* quark.call(Desk.remove, { key: "scribe" });
    expect(quark.agents.deleted).toEqual(["scribe"]);
    expect(quark.agents.opened).toEqual([]);
  }),
);

it.effect("what Matter refuses or holds of an agent, it does, for the test to say", () =>
  Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const quark = yield* startQuark(desk, {
      refuseAgent: ({ op, key }) =>
        op === "delete" && key === "kept"
          ? { code: "AGENT_BUSY", message: "It is working." }
          : undefined,
      agentWaits: ({ op, key }) =>
        op === "open" && key === "slow" ? Deferred.await(release) : undefined,
    });
    expect(yield* Effect.flip(quark.call(Desk.remove, { key: "kept" }))).toMatchObject({
      code: "AGENT_BUSY",
    });
    expect(quark.agents.deleted).toEqual([]);
    const held = yield* Effect.forkScoped(quark.call(Desk.entries, { key: "slow" }));
    expect(quark.agents.opened.map((agent) => agent.key)).toEqual(["kept"]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(held);
    yield* quark.agents.until(({ opened }) => opened.some((agent) => agent.key === "slow"));
  }),
);

it.effect("a held message is held with its id, and goes on when the test lets it", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<string>();
    const release = yield* Deferred.make<void>();
    const quark = yield* startQuark(desk, {
      agentWaits: (request) =>
        request.op === "tell"
          ? Deferred.succeed(reached, request.id ?? "").pipe(
              Effect.andThen(Deferred.await(release)),
            )
          : undefined,
    });
    const asking = yield* Effect.forkScoped(quark.call(Desk.ask, { key: "scribe", text: "wait" }));
    const id = yield* Deferred.await(reached);
    expect(quark.agents.messages).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(asking);
    expect(
      quark.agents.journal("scribe").entries.find((entry) => entry.kind === "message")?.id,
    ).toBe(id);
  }),
);

it.effect("Matter's engines and what each offers are the test's to say", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(desk, {
      engines: [],
      engineOptions: {
        claude: {
          options: [
            {
              id: "model",
              name: "Model",
              value: "opus",
              values: [
                { value: "opus", name: "Opus" },
                { value: "sonnet", name: "Sonnet" },
              ],
            },
          ],
        },
      },
    });
    expect(yield* quark.call(Desk.models, { engine: "claude" })).toEqual(["opus", "sonnet"]);
    expect(yield* quark.call(Desk.models, { engine: "codex" })).toEqual([]);
    expect(yield* quark.call(Desk.engines)).toEqual([]);
  }),
);

it.effect(
  "an agent's options and engine change as Matter changes them: an option its engine offers, never its mode, and a move once its turn ends, with its line",
  () =>
    Effect.gen(function* () {
      const model = (values: string[]) => ({
        id: "model",
        name: "Model",
        value: "default",
        values: values.map((value) => ({ value, name: value })),
      });
      const quark = yield* startQuark(desk, {
        engineOptions: {
          claude: { options: [model(["opus", "sonnet"])] },
          codex: { options: [model(["gpt-6", "gpt-6-mini"])] },
        },
      });
      yield* quark.call(Desk.choose, { key: "scribe", option: "model", value: "sonnet" });
      const state = () => quark.agents.journal("scribe").state;
      expect(state().options.map(({ id, value }) => [id, value])).toEqual([["model", "sonnet"]]);
      for (const [option, value] of [
        ["model", "gpt-6"],
        ["mode", "bypassPermissions"],
      ] as const)
        expect(
          yield* Effect.flip(quark.call(Desk.choose, { key: "scribe", option, value })),
        ).toMatchObject({ code: "AGENT_OPTION_UNAVAILABLE" });
      // While it works, the move waits for its turn's end.
      yield* quark.call(Desk.ask, { key: "scribe", text: "go" });
      yield* quark.call(Desk.move, { key: "scribe", engine: "codex", model: "gpt-6-mini" });
      expect(state()).toMatchObject({
        engine: "claude",
        engineChoice: { state: "pending", value: "codex", when: "turn" },
      });
      yield* quark.agents.finish("scribe");
      expect(state().engine).toBe("codex");
      expect(state().engineChoice).toBeUndefined();
      expect(state().options.map(({ id, value }) => [id, value])).toEqual([
        ["model", "gpt-6-mini"],
      ]);
      expect(quark.agents.journal("scribe").entries.at(-1)).toMatchObject({
        kind: "switch",
        from: { id: "claude", name: "Claude" },
        to: { id: "codex", name: "Codex" },
      });
    }),
);

it.live("runQuark's agents keep the same journals: a message starts a turn the test ends", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    yield* quark.call(Probe.sendOwn, { text: "hello" });
    yield* quark.agents.finish("scribe");
    const ids = yield* quark.call(Probe.scribeJournal);
    expect(ids).toHaveLength(3);
    expect(quark.agents.journal("scribe").entries.map((entry) => entry.kind)).toEqual([
      "start",
      "message",
      "turn",
    ]);
  }),
);

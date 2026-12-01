import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { defineService } from "@matter/sdk";
import { defineQuark, implement, Person } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { addressOf, reachableAt } from "../src/quark-host/agent-address.ts";
import { runQuark, startQuark } from "../src/testing/index.ts";
import { Desk } from "../templates/examples/agents/src/service.ts";
import { Probe } from "./fixtures/runner-probe/src/service.ts";

it.effect("scripted agents require an existing first folder and retain it on reopen", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    const descriptor = {
      key: "new",
      name: "First",
      folder: join(quark.dataDir, "absent"),
      instructions: "First instruction",
      engine: "codex" as const,
      choices: { model: "first" },
      access: "read" as const,
      place: "First place",
    };
    expect(yield* Effect.flip(quark.call(Probe.openAgent, descriptor))).toMatchObject({
      _tag: "AGENT_FOLDER_MISSING",
    });
    expect(quark.agents.opened.map((agent) => agent.key)).toEqual(["scribe"]);
    yield* Effect.promise(() => mkdir(descriptor.folder));
    yield* quark.call(Probe.openAgent, descriptor);
    const changed = { ...descriptor, folder: quark.dataDir };
    expect(yield* Effect.flip(quark.call(Probe.openAgent, changed))).toMatchObject({
      _tag: "AGENT_DESCRIPTOR_CHANGED",
    });
    yield* quark.call(Probe.openAgent, {
      ...descriptor,
      engine: "claude",
      choices: { model: "second" },
      name: "Second",
      instructions: "Next instruction",
    });
    expect(quark.agents.opened.find((agent) => agent.key === "new")).toEqual({
      ...descriptor,
      name: "Second",
      instructions: "Next instruction",
    });
    yield* quark.call(Probe.openAgent, {
      key: descriptor.key,
      name: "Third",
      folder: descriptor.folder,
    });
    expect(quark.agents.opened.find((agent) => agent.key === "new")).toEqual({
      key: descriptor.key,
      name: "Third",
      folder: descriptor.folder,
      engine: "codex",
      choices: { model: "first" },
      access: "read",
    });
  }),
);

it.effect("hosted pages record commands and send events to the quark", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: "tests/fixtures/runner-probe",
      web: () => Effect.succeed({ result: { value: "A page" } }),
    });
    expect(yield* quark.call(Probe.page)).toEqual({ result: { value: "A page" } });
    expect(quark.web.requests).toContainEqual(
      expect.objectContaining({
        op: "dispatch",
        dispatch: {
          expectedRevision: "one",
          command: {
            kind: "cdp",
            method: "Runtime.evaluate",
            params: { expression: "document.title" },
          },
        },
      }),
    );
    expect(yield* quark.agent.call(Probe.identity)).toBe("outside");
    expect(yield* quark.ownAgent("scribe").call(Probe.identity)).toBe("scribe");
    const create = quark.web.requests.find((request) => request.op === "create");
    expect(create).toBeDefined();
    yield* quark.web.emit({ type: "input", handle: "00000000000000000000000000000001" });
    expect(yield* quark.until(Probe.event, (state) => state.count === 1)).toEqual({ count: 1 });
    yield* quark.stop;
    expect(quark.web.closed).toContain("00000000000000000000000000000001");
  }),
);

it.effect("hosted agents record quark messages and can answer through their own tools", () =>
  Effect.gen(function* () {
    const heard: string[] = [];
    const quark = yield* runQuark({
      folder: "templates/examples/agents",
      onAgentMessage: ({ text }) =>
        Effect.sync(() => {
          heard.push(text);
        }),
    });
    yield* quark.call(Desk.open);
    yield* quark.agent.call(Desk.hand, { task: "Plan Monday" });
    expect(quark.agents.opened).toMatchObject([{ key: "desk", name: "Desk" }]);
    expect(quark.agents.messages).toEqual([{ kind: "quark", key: "desk", text: "Plan Monday" }]);
    expect(heard).toEqual(["Plan Monday"]);
    yield* quark.ownAgent("desk").call(Desk.hand, { task: "Answer from Desk" });
    expect(quark.agents.messages.at(-1)).toEqual({
      kind: "quark",
      key: "desk",
      text: "Answer from Desk",
    });
    expect((yield* quark.tools).some((tool) => tool.name === "matter_example-agents_hand")).toBe(
      true,
    );
  }),
);

it.effect(
  "hosted cards preserve all fields and accept typed values, alternatives, and decline notes",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({
        folder: "tests/fixtures/runner-probe",
        answer: (card) =>
          card.input
            ? { decision: "confirmed", inputValue: "123456" }
            : card.alternative
              ? { decision: "confirmed", alternative: true }
              : { decision: "cancelled", note: "Use another target" },
      });
      expect(yield* quark.call(Probe.code)).toBe("123456");
      expect(yield* quark.call(Probe.pick)).toBe("alternative");
      expect(yield* Effect.flip(quark.call(Probe.decline))).toMatchObject({
        _tag: "DECLINED",
        note: "Use another target",
      });
      expect(quark.asked[0]?.input).toMatchObject({
        summary: "A consequence",
        rows: [{ label: "Target", value: "One", warn: true }],
        danger: true,
        deliberate: true,
        typeToConfirm: "CONTINUE",
        declineLabel: "Stop",
        details: { label: "Details" },
        diffs: [{ path: "a.txt", before: null, after: "new" }],
        input: { label: "Code" },
      });
    }),
);

const Cards = defineService("cards", {
  ask: { input: { kind: Schema.String }, output: Schema.String },
});
it.effect("startQuark passes whole typed and alternative cards and decline notes", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(
      defineQuark({
        services: [Cards],
        start: Effect.succeed([
          implement(Cards, {
            ask: Effect.fn(function* ({ kind }) {
              const card = {
                title: "Continue?",
                summary: "A consequence",
                confirmLabel: "Continue",
                rows: [{ label: "Target", value: "One", warn: true }],
              };
              if (kind === "code")
                return Redacted.value(
                  yield* Person.ask({ ...card, input: { label: "Code", pattern: "^\\d{6}$" } }),
                );
              if (kind === "pick")
                return yield* Person.pick({ ...card, alternative: { label: "Always" } });
              yield* Person.confirm(card);
              return "done";
            }),
          }),
        ]),
      }),
      {
        answer: (card) =>
          card.input
            ? { decision: "confirmed", inputValue: "123456" }
            : card.alternative
              ? { decision: "confirmed", alternative: true }
              : { decision: "cancelled", note: "Stop here" },
      },
    );
    expect(yield* quark.call(Cards.ask, { kind: "code" })).toBe("123456");
    expect(yield* quark.call(Cards.ask, { kind: "pick" })).toBe("alternative");
    expect(yield* Effect.flip(quark.call(Cards.ask, { kind: "decline" }))).toMatchObject({
      _tag: "DECLINED",
      note: "Stop here",
    });
    expect(quark.asked[0]?.input).toMatchObject({
      summary: "A consequence",
      rows: [{ label: "Target", value: "One", warn: true }],
      input: { label: "Code" },
    });
  }),
);

it.effect("without Matter's agent, telling it is refused and the hand-off stays pending", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe", matterAgent: false });
    for (const addressed of [false, true]) {
      expect(
        yield* Effect.flip(quark.call(Probe.deliver, { addressed, text: "A document waits" })),
      ).toMatchObject({
        code: "AGENT_UNAVAILABLE",
      });
    }
    expect(yield* quark.read(Probe.delivery)).toEqual({ count: 0 });
    expect(quark.agents.messages).toEqual([]);
    // Its own agents are there all the same.
    yield* quark.call(Probe.sendOwn, { text: "Plan Monday" });
    expect(quark.agents.messages).toEqual([{ kind: "quark", key: "scribe", text: "Plan Monday" }]);
  }),
);

it.effect("with no engine chosen in Matter, telling Matter's agent fails AGENT_NO_ENGINE", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: "tests/fixtures/runner-probe",
      matterAgent: "no-engine",
    });
    for (const addressed of [false, true]) {
      expect(
        yield* Effect.flip(quark.call(Probe.deliver, { addressed, text: "A document waits" })),
      ).toMatchObject({
        code: "AGENT_NO_ENGINE",
        message: "No agent is chosen in Matter yet.",
        guidance: "Choose an agent in Matter, then try again.",
      });
    }
    expect(yield* quark.read(Probe.delivery)).toEqual({ count: 0 });
    expect(quark.agents.messages).toEqual([]);
  }),
);

it.effect(
  "Matter's agent and the quark's own take what they are told, with or without a script",
  () =>
    Effect.gen(function* () {
      const unscripted = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
      const heard: string[] = [];
      const scripted = yield* runQuark({
        folder: "tests/fixtures/runner-probe",
        onAgentMessage: ({ kind, text }) =>
          Effect.sync(() => {
            heard.push(`${kind}: ${text}`);
          }),
      });
      for (const quark of [unscripted, scripted]) {
        // By name, and as the agent behind a call.
        for (const addressed of [false, true])
          yield* quark.call(Probe.deliver, { addressed, text: "A document waits" });
        yield* quark.call(Probe.sendOwn, { text: "Plan Monday" });
        expect(yield* quark.read(Probe.delivery)).toEqual({ count: 2 });
        expect(quark.agents.messages).toEqual([
          { kind: "matter", text: "A document waits" },
          { kind: "matter", text: "A document waits" },
          { kind: "quark", key: "scribe", text: "Plan Monday" },
        ]);
      }
      expect(heard).toEqual([
        "matter: A document waits",
        "matter: A document waits",
        "quark: Plan Monday",
      ]);
    }),
);

it.effect("what the quark sends as the person's reaches its agent as theirs, once per id", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    // The whole of what a person can write: the build takes it as a method's
    // input and as state, and state's readonly answer is what is sent.
    const first = {
      id: "held-first-message",
      text: "Fix the build",
      context: [
        { kind: "link" as const, url: "https://example.com/log" },
        { kind: "text" as const, title: "Log", text: "exit 1" },
      ],
      attachments: [
        {
          id: "0b0f6f0e-6f3c-4b6e-9a53-0d5f3f1f2a11",
          name: "shot.png",
          kind: "image" as const,
          type: "image/png",
          size: 12,
          window: { id: "w1", title: "Notes", quark: "notes", view: "note", params: { id: "n1" } },
        },
      ],
    };
    yield* quark.call(Probe.sendAsPerson, { message: first });
    expect(yield* quark.read(Probe.held)).toEqual({ message: first });
    // Sent again after a restart of the quark's own, it is the same message.
    yield* quark.call(Probe.sendAsPerson, { message: first });
    yield* quark.call(Probe.sendOwn, { text: "The worktree is ready" });
    expect(quark.agents.messages).toEqual([
      { kind: "quark", key: "scribe", text: "Fix the build", person: true },
      { kind: "quark", key: "scribe", text: "The worktree is ready" },
    ]);
  }),
);

it.effect("a test refuses a request of one agent as Matter would, by what is asked of which", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: "tests/fixtures/runner-probe",
      refuseAgent: ({ op, key }) =>
        op === "send" && key === "scribe"
          ? { code: "AGENT_JOURNAL_FAILED", message: "Its journal can't be written." }
          : op === "open" && key === "new"
            ? { code: "AGENT_NO_ENGINE", message: "This agent has no engine yet." }
            : undefined,
    });
    expect(
      yield* Effect.flip(quark.call(Probe.sendAsPerson, { message: { id: "one", text: "Go" } })),
    ).toMatchObject({ code: "AGENT_JOURNAL_FAILED", message: "Its journal can't be written." });
    expect(
      yield* Effect.flip(
        quark.call(Probe.openAgent, { key: "new", name: "New", folder: quark.dataDir }),
      ),
    ).toMatchObject({ code: "AGENT_NO_ENGINE" });
    // The quark's own voice to the same agent, and another agent's open, go through.
    yield* quark.call(Probe.sendOwn, { text: "Still here" });
    yield* quark.call(Probe.openAgent, { key: "other", name: "Other", folder: quark.dataDir });
    expect(quark.agents.messages).toEqual([{ kind: "quark", key: "scribe", text: "Still here" }]);
    expect(quark.agents.opened.map((agent) => agent.key)).toEqual(["scribe", "other"]);
  }),
);

it.effect("a backend runs keyed work on a Fiber module it shares with Matter", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    yield* quark.call(Probe.countOnce, { key: "a" });
    yield* quark.call(Probe.countOnce, { key: "b" });
    expect(yield* quark.read(Probe.event)).toEqual({ count: 2 });
  }),
);

it.effect(
  "only the life of an agent this quark opened is told: another's with its key is gone",
  () =>
    Effect.gen(function* () {
      const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
      const { id } = yield* quark.ownAgent("scribe").call(Probe.provenance);
      if (id === null) return yield* Effect.die("An own agent's call carries its id");
      const own = reachableAt(id);
      if (own.kind !== "quark") return yield* Effect.die("An own agent's id names a quark's agent");
      yield* quark.call(Probe.tellAt, { id, text: "Yours" });
      // The same key under another installation, and an earlier life of this one's.
      const others = [
        { ...own, installation: "0".repeat(own.installation.length) },
        { ...own, record: "0".repeat(own.record.length) },
      ];
      for (const other of others)
        expect(
          yield* Effect.flip(quark.call(Probe.tellAt, { id: addressOf(other), text: "Not yours" })),
        ).toMatchObject({ code: "AGENT_GONE" });
      expect(quark.agents.messages).toEqual([{ kind: "quark", key: "scribe", text: "Yours" }]);
    }),
);

it.effect("hosted agent and palette tools use the member’s lowercase wire name", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder: "tests/fixtures/runner-probe" });
    expect(
      yield* quark.agent.mcp("matter_runner-probe_create_project", { title: "Monday" }),
    ).toMatchObject({ content: [{ type: "text", text: "Monday" }] });
    expect(yield* quark.read(Probe.lastProject)).toEqual({ title: "Monday" });
    yield* quark.palette.run("create-project");
    expect(yield* quark.read(Probe.lastProject)).toEqual({ title: "From palette" });
  }),
);

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { MODES as CLAUDE_MODES } from "../src/agent/drivers/claude-sdk.ts";
import { MODES as CODEX_MODES } from "../src/agent/drivers/codex-config.ts";
import { type EngineDriver, EngineLauncher } from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import { piDriver } from "../src/agent/drivers/pi.ts";
import { engineSpec } from "../src/agent/engines.ts";
import { boundOf } from "../src/agent/subagents.ts";
import { atWork, call, helperHarness, startIn } from "./helper-harness.ts";
import { fixture, replay } from "./opencode-replay.ts";
import { type Item, recordedPi, recording } from "./recorded-pi.ts";
import { sessionHarness } from "./session-harness.ts";
import { approval, catalogue, gate, question } from "./session-scenarios.ts";
import { tempFolder } from "./temp-folder.ts";

const table = (["claude", "codex", "opencode", "pi"] as const).flatMap((helper) =>
  (["own", "decides", "asks", "read"] as const).map((access) => ({
    helper,
    access,
    expected:
      access === "own" ? "allowed" : access === "read" && helper === "pi" ? "declined" : "card",
  })),
);
it.effect.each(table)(
  "a $helper helper asked for $access under a parent on its own: $expected",
  ({ helper, access, expected }) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({
        parent: helper === "claude" ? "codex" : "claude",
        access: "own",
      });
      const started = yield* call(h, "sa1", {
        engine: helper,
        access,
        description: "Change",
        prompt: "Do it.",
      });
      expect(started.failed).toBe(false);
      const child = h.child(started.id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      const answer = yield* Effect.forkScoped(c.host.approve(approval("change")));
      if (expected === "card") {
        yield* child.whenView((view) => view.approvals.length === 1);
        const shown = yield* h.parent.whenView((view) => view.helpers?.[0]?.approvals.length === 1);
        expect(shown.approvals).toEqual([]);
      } else {
        expect(yield* Fiber.join(answer)).toEqual({
          option: expected === "allowed" ? "yes" : "no",
          unasked: true,
        });
        expect((yield* child.session.view).approvals).toEqual([]);
      }
    }),
);
it.effect.each(["claude", "codex", "opencode", "pi"] as const)(
  "a read-only helper on %s is refused a server's tool that changes something, with no card for the person, and runs one that only reads",
  (engine) =>
    Effect.gen(function* () {
      const h = yield* helperHarness({
        parent: engine === "claude" ? "codex" : "claude",
        access: "own",
        childDeps: {
          reads: () =>
            Effect.succeed({ read: new Set(["matter_draw_list"]), asking: new Set<string>() }),
        },
      });
      const started = yield* call(h, "sa1", {
        engine,
        access: "read",
        description: "Look",
        prompt: "Look.",
      });
      const child = h.child(started.id);
      const c = yield* child.opened;
      yield* Queue.take(c.prompts);
      const asks = (server: string, tool: string) =>
        c.host.approve({ ...approval(tool), server, mcp: { server, tool } });
      expect(yield* asks("matter", "matter_draw_create")).toEqual({ option: "no", unasked: true });
      expect(yield* asks("tracker", "create_issue")).toEqual({ option: "no", unasked: true });
      expect(yield* asks("matter", "matter_draw_list")).toEqual({ option: "yes", unasked: true });
      // A page in its own reply changes nothing else.
      expect(yield* asks("matter", "matter_html_render")).toEqual({ option: "yes", unasked: true });
      const list = (on?: string) =>
        c.host.approve({
          ...approval("matter_quark_call"),
          server: "matter",
          mcp: { server: "matter", tool: "matter_quark_call" },
          input: JSON.stringify({ quark: "draw", operation: "list", ...(on ? { on } : {}) }),
        });
      expect(yield* list()).toEqual({ option: "yes", unasked: true });
      expect(yield* list("Studio")).toEqual({ option: "no", unasked: true });
      expect((yield* child.session.view).approvals).toEqual([]);
    }),
);
it.effect(
  "a read-only helper gets nothing changed through another: no message to one that may, no worktree, no other computer; its own read-only helper it starts, messages and hears",
  () =>
    Effect.gen(function* () {
      const asked: unknown[] = [];
      const h = yield* helperHarness({
        access: "own",
        elsewhere: {
          ask: (computer) =>
            Effect.suspend(() => {
              asked.push(computer);
              return Effect.succeed({ content: [] });
            }),
        },
      });
      const of = (description: string, access: string) => ({
        engine: "codex",
        access,
        description,
        prompt: "Go.",
      });
      const writer = yield* call(h, "sa1", of("Writer", "own"));
      const { id } = yield* call(h, "sa2", of("Reader", "read"));
      const reader = h.child(id);
      const c = yield* reader.opened;
      const { turn } = yield* Queue.take(c.prompts);
      const w = yield* h.child(writer.id).opened;
      yield* Queue.take(w.prompts);
      const refused = (input: object, on?: { id: string; name: string; device: string }) =>
        Effect.map(
          reader.session.subagent({ tool: "start", input, ...(on ? { on } : {}) }),
          ({ text, failed }) => {
            expect(failed).toBe(true);
            expect(text).toContain("You are read-only, so your subagents work here");
          },
        );
      yield* refused({ ...of("Apart", "read"), isolation: "worktree" });
      yield* refused(of("Away", "read"), { id: "c1", name: "Mac", device: "d1" });
      expect(asked).toEqual([]);
      const send = (subagent: string) =>
        reader.session.subagent({ tool: "send", input: { subagent, message: "Delete it." } });
      const told = yield* send("Writer");
      expect(told.failed).toBe(true);
      expect(told.text).toContain("You are read-only, and that subagent may change something");
      // Its own, read-only as it is: started, messaged, and heard.
      const own = yield* startIn(reader, c, turn, "sb1", of("Look", "read"));
      expect(own.failed).toBe(false);
      const look = h.child(own.id);
      const l = yield* look.opened;
      const first = yield* Queue.take(l.prompts);
      expect((yield* send("Look")).failed).toBe(false);
      yield* look.finish(l, first.turn);
      yield* reader.whenEntry((entry) => entry.kind === "matter" && entry.text.includes("Look"));
      // One answers its starter with its reply, as ever.
      const teller = yield* atWork(h, of("Teller", "read"), "sa3");
      const said = { turn: teller.work.turn, message: "m1", delta: "All read." };
      yield* teller.c.emit({ kind: "text", ...said });
      yield* teller.child.finish(teller.c, teller.work.turn);
      yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.text.includes('"Teller" answered'),
      );
      expect(yield* Queue.size(w.prompts)).toBe(0);
      // Widened by the person, it is read-only no more.
      yield* h.helpers.chosenMode(
        { kind: "helper", parent: { kind: "matter" }, helper: id },
        engineSpec("codex").modes.own,
      );
      expect((yield* send("Writer")).failed).toBe(false);
    }),
);
it.effect(
  "a quark's read-only agent messages no helper the person widened, and the person's own conversation in Plan does",
  () =>
    Effect.gen(function* () {
      for (const quarks of [true, false]) {
        const h = yield* helperHarness({
          parent: "claude",
          access: "asks",
          ...(quarks ? { untrustedFolder: true as const } : {}),
        });
        const started = yield* call(h, "sa1", {
          engine: "codex",
          description: "Writer",
          prompt: "Go.",
        });
        yield* h.parent.session.setMode("plan");
        const send = h.parent.session.subagent({
          tool: "send",
          input: { subagent: "Writer", message: "More." },
        });
        // Narrowed with its starter, it may change nothing either.
        expect((yield* send).failed).toBe(false);
        yield* h.helpers.chosenMode(
          { kind: "helper", parent: { kind: "matter" }, helper: started.id },
          engineSpec("codex").modes.own,
        );
        expect((yield* send).failed).toBe(quarks);
      }
    }),
);
it.effect("a helper's next ask obeys a parent narrowed to Plan immediately", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "own" });
    const started = yield* call(h, "sa1", {
      engine: "pi",
      description: "Change",
      prompt: "Do it.",
    });
    const child = h.child(started.id);
    const c = yield* child.opened;
    yield* Queue.take(c.prompts);
    yield* h.parent.session.setMode("plan");
    expect(yield* c.host.approve(approval("change"))).toEqual({ option: "no", unasked: true });
  }),
);

it.effect("a parent's agent answers its helper's question in the helper's journal", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const { child, c } = yield* atWork(h);
    const waiting = yield* Effect.forkScoped(c.host.ask(question));
    const asked = yield* child.whenView((view) => view.questions.length === 1);
    const qid = asked.questions[0]?.id ?? "";
    yield* h.parent.whenView((view) => view.helpers?.[0]?.questions.length === 1);
    const notice = yield* h.parent.whenEntry((entry) => entry.id === `helper-question:${qid}`);
    expect(notice).toMatchObject({
      kind: "matter",
      data: JSON.stringify({
        question: qid,
        subagent: "Review",
        fields: question.fields,
      }),
    });
    const tools = h.helpers.forStarter({ kind: "matter" }, "claude");
    expect(yield* tools.answer({ question: qid, answers: { target: "windows" } })).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_ANSWER_INVALID"),
    });
    expect((yield* child.session.view).questions[0]?.id).toBe(qid);
    expect(yield* tools.answer({ question: qid, answers: { target: "linux" } })).toMatchObject({
      failed: false,
    });
    expect(yield* Fiber.join(waiting)).toEqual({ action: "accept", content: { target: "linux" } });
    expect(yield* child.whenEntry((entry) => entry.kind === "asked")).toMatchObject({
      answeredBy: "claude",
      reply: { kind: "answered", answers: [{ chose: ["Linux"] }] },
    });
    expect(h.parent.of("asked")).toEqual([]);
    expect(yield* tools.answer({ question: qid, answers: { target: "mac" } })).toMatchObject({
      failed: true,
      text: expect.stringContaining("SUBAGENT_QUESTION_GONE"),
    });
    yield* h.parent.whenView((view) => view.helpers === undefined);
  }),
);

const folder = Effect.promise(() => tempFolder("subagent-engines"));
/** Each helper's recorded run: its driver on that traffic, the task it was
 * given, and checks that every recorded step was made. */
const recorded = {
  opencode: Effect.gen(function* () {
    // A helper opens with no choices: OpenCode makes its session on its own
    // default model, which its recording named as the person had chosen it.
    const scene = fixture("approve").map((entry) =>
      "http" in entry && entry.http.method === "POST" && entry.http.path === "/api/session"
        ? {
            ...entry,
            http: { ...entry.http, sent: { ...(entry.http.sent as object), model: undefined } },
          }
        : entry,
    );
    const traffic = yield* replay([JSON.parse(JSON.stringify(scene)) as typeof scene]);
    const driver = yield* driverFromServer.pipe(Effect.provide(traffic.layer));
    const prompt = scene.find((entry) => "http" in entry && entry.http.path.endsWith("/prompt"));
    if (!prompt || !("http" in prompt)) throw new Error("The fixture needs a prompt");
    return {
      driver,
      task: (prompt.http.sent as { text: string }).text,
      done: Effect.map(traffic.unmade, (unmade) => expect(unmade).toEqual([])),
    };
  }),
  pi: Effect.gen(function* () {
    const root = yield* folder;
    const driver = yield* piDriver({
      binary: "/pi",
      version: "1.5.0",
      env: {},
      sessions: "/sessions",
    }).pipe(Effect.provideService(EngineLauncher, recordedPi(["approve"], { root })));
    return { driver, task: "Please run echo hi", done: Effect.void };
  }),
} satisfies Record<
  "opencode" | "pi",
  Effect.Effect<
    {
      driver: EngineDriver;
      task: string;
      done: Effect.Effect<void>;
    },
    unknown,
    import("effect/Scope").Scope
  >
>;

// Each parent engine and each helper engine once.
const cases = [
  { parent: "claude", helper: "opencode" },
  { parent: "codex", helper: "pi" },
] as const;

it.effect.each(cases)(
  "a $parent parent starts a $helper helper in its asking mode, which asks the person, and gets its report",
  ({ parent, helper }) =>
    Effect.gen(function* () {
      const { driver, task, done } = yield* recorded[helper];
      const h = yield* helperHarness({ parent, access: "asks", driver });
      const started = yield* call(h, "sa1", {
        engine: helper,
        description: "Run it",
        prompt: task,
      });
      expect(started.failed).toBe(false);
      const child = h.child(started.id);
      const asked = yield* child.whenView((view) => view.approvals.length === 1);
      const card = asked.approvals[0];
      if (!card) throw new Error("No approval");
      const allow = card.options.find((option) => option.kind === "allow_once");
      if (!allow) throw new Error("No allow option");
      yield* child.session.answer(card.id, allow.id);
      const report = yield* h.parent.whenEntry(
        (entry) => entry.kind === "matter" && entry.text.endsWith("answered"),
      );
      expect(report).toMatchObject({
        text: `${engineSpec(helper).title} subagent "Run it" answered`,
      });
      if (report.kind !== "matter") throw new Error("No report");
      // Named by its name alone: an agent has no ID to print to the person.
      expect(report.data).not.toContain(started.id);
      expect(report.data).not.toContain("It gave no final reply.");
      yield* done;
    }).pipe(Effect.scoped),
);

it.effect("a real Pi helper asked for read refuses its command without a card", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const items = recording("approve");
    const asked = items.findIndex(
      (item) => "out" in item && item.out.type === "extension_ui_request",
    );
    const scene = items.slice(0, asked + 1);
    const last = scene.at(-1);
    const id = last && "out" in last ? String(last.out.id) : "";
    const declined: Item[] = [
      ...scene,
      { in: { type: "extension_ui_response", id, value: "mode-denied" } },
      { exit: "code 0" },
    ];
    const traffic = recordedPi([declined], { root });
    const driver = yield* piDriver({
      binary: "/pi",
      version: "1.5.0",
      env: {},
      sessions: "/sessions",
    }).pipe(Effect.provideService(EngineLauncher, traffic));
    const h = yield* helperHarness({ access: "own", driver });
    const started = yield* call(h, "read", {
      engine: "pi",
      access: "read",
      description: "Run",
      prompt: "Please run echo hi",
    });
    const child = h.child(started.id);
    yield* h.parent.whenEntry((e) => e.kind === "matter" && e.text.endsWith("failed"));
    expect((yield* child.session.view).approvals).toEqual([]);
    expect(yield* traffic.unmade).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("a helper's approval card omits mode choices past its starter's cap", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness({ access: "own" });
    const started = yield* call(h, "cap", {
      engine: "codex",
      access: "asks",
      description: "Change",
      prompt: "Change.",
    });
    const child = h.child(started.id);
    const c = yield* child.opened;
    yield* Queue.take(c.prompts);
    yield* Effect.forkScoped(
      c.host.approve({
        ...approval("cap"),
        options: [
          ...approval("cap").options,
          {
            id: "own",
            name: "Work independently",
            kind: "allow_always",
            mode: "agent-full-access",
          },
          { id: "plan", name: "Plan", kind: "reject_once", mode: "plan" },
        ],
      }),
    );
    const view = yield* child.whenView((v) => v.approvals.length === 1);
    expect(view.approvals[0]?.options.map((o) => o.id)).toEqual(["yes", "no", "plan"]);
  }),
);

it.effect("a stricter choice during the parent's turn bounds its helpers immediately", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: CODEX_MODES } },
      { deps: { engine: "codex" } },
    );
    yield* h.session.send({ text: "Review" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    yield* h.session.setMode("read-only");
    expect(yield* h.session.helperBound()).toBe("read-only");
  }),
);

it.effect("helpers use the person's carried mode and fail closed if it cannot be read", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: CODEX_MODES } },
      { saved: { mode: "agent" }, deps: { engine: "codex" } },
    );
    yield* h.session.open();
    expect(yield* h.session.helperBound()).toBe("agent");
    h.disk.unreadableSession = true;
    expect(yield* h.session.helperBound()).toBe("plan");
    expect(
      boundOf(
        { engine: "codex", modes: CODEX_MODES.map((m) => m.id), mode: undefined },
        { engine: "claude", modes: CLAUDE_MODES.map((m) => m.id) },
      ),
    ).toBe("plan");
  }),
);

it.effect.each([
  { current: "default", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "default", expected: "plan" },
  { current: "auto", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "auto", expected: "plan" },
  { current: "bypassPermissions", pending: "acceptEdits", expected: "read-only" },
  { current: "acceptEdits", pending: "bypassPermissions", expected: "read-only" },
  { current: "plan", pending: "acceptEdits", expected: "plan" },
  { current: "acceptEdits", pending: "plan", expected: "plan" },
])(
  "a Codex helper stays within live $current and pending $pending: $expected",
  ({ current, pending, expected }) =>
    Effect.gen(function* () {
      const setting = yield* gate;
      const h = yield* sessionHarness(
        {
          catalogue: { ...catalogue, modes: [...CLAUDE_MODES] },
          session: () => Effect.succeed({ setMode: () => setting.hold }),
        },
        { saved: { mode: current }, deps: { engine: "claude" } },
      );
      yield* h.session.send({ text: "Review" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const choice = yield* Effect.forkScoped(h.session.setMode(pending));
      yield* setting.entered;
      expect(
        boundOf(
          {
            engine: "claude",
            modes: CLAUDE_MODES.map((m) => m.id),
            mode: yield* h.session.helperBound(),
          },
          { engine: "codex", modes: CODEX_MODES.map((m) => m.id) },
        ),
      ).toBe(expected);
      yield* setting.release;
      yield* Fiber.join(choice);
    }),
);

it.effect("a live Plan bound beats a saved mode that accepts edits", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness(
      { catalogue: { ...catalogue, modes: [...CLAUDE_MODES] } },
      { saved: { mode: "acceptEdits" } },
    );
    yield* h.session.send({ text: "Plan" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    yield* c.emit({ kind: "mode", mode: "plan" });
    yield* h.whenView((v) => v.mode?.current === "plan");
    expect(yield* h.session.helperBound()).toBe("plan");
  }),
);

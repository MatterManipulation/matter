import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { MODES as CLAUDE_MODES } from "../src/agent/drivers/claude-sdk.ts";
import { EngineEnded, ModeRefused } from "../src/agent/drivers/engine.ts";
import { CHOICE_MS } from "../src/agent/engine-session.ts";
import { SIDE_TOLD } from "../src/agent/own-conversations.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import { gate as heldWrite } from "./session-port-helpers.ts";
import { approval, catalogue, gate } from "./session-scenarios.ts";

it.effect(
  "a side question, with no Matter endpoint, refuses unasked a server of the person's under Matter's name, and hears first that Matter's tools aren't there",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          deps: { endpoint: undefined, readOnly: true, instructions: () => SIDE_TOLD },
          saved: {
            mode: "plan",
            origin: { kind: "fork", session: "p-1", at: "m-1", ephemeral: true },
            seen: "t-1",
          },
        },
      );
      yield* h.session.send({ text: "what does this do?" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      expect(yield* c.host.approve({ ...approval(), server: "matter" })).toEqual({
        option: "no",
        unasked: true,
      });
      expect((yield* h.session.view).approvals).toEqual([]);
      expect(textOf(p).startsWith(`<context>\n${SIDE_TOLD}`)).toBe(true);
      expect(textOf(p).endsWith("what does this do?")).toBe(true);
    }),
);
it.effect(
  "a mode its engine moves itself to that allows more than the person's is refused: a read-only agent stops for a choice, its mode kept, and nothing it asks is allowed",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { deps: { readOnly: true }, saved: { mode: "plan" } });
      yield* h.session.send({ text: "look around" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "mode", mode: "bypassPermissions" });
      const view = yield* h.whenView(
        (v) => v.mode?.current === "bypassPermissions" || v.connection.state === "needsChoice",
      );
      expect(yield* c.host.approve(approval())).not.toMatchObject({ option: "yes" });
      expect(view.mode?.current).toBe("plan");
      expect(view.connection).toMatchObject({
        state: "needsChoice",
        option: "mode",
        saved: "plan",
      });
      expect(h.saved().mode).toBe("plan");
      expect(h.of("note").some((note) => note.tone === "problem")).toBe(true);
      // The engine's connection ends, rather than living on in the mode it reported.
      yield* Deferred.await(c.released);
    }),
);
it.effect(
  "Claude reporting Default under Accept edits stops for the person's choice, preserving the native-agent permission bound",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { catalogue: { ...catalogue, modes: [...CLAUDE_MODES] } },
        { deps: { engine: "claude" }, saved: { mode: "acceptEdits" } },
      );
      yield* h.session.send({ text: "Build it" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* c.emit({ kind: "mode", mode: "default" });
      const view = yield* h.whenView(
        (v) => v.mode?.current === "default" || v.connection.state === "needsChoice",
      );
      expect(view.mode?.current).toBe("acceptEdits");
      expect(view.connection).toMatchObject({
        state: "needsChoice",
        option: "mode",
        saved: "acceptEdits",
      });
      expect(h.saved().mode).toBe("acceptEdits");
      expect(yield* c.host.approve(approval())).not.toMatchObject({ option: "yes" });
      yield* Deferred.await(c.released);
    }),
);
it.effect(
  "a read-only agent whose session file is gone keeps its read-only ceiling: a wider mode its engine reports stops it, whatever access the person gave agents",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { access: "own", deps: { readOnly: true }, saved: { mode: "plan" } },
      );
      yield* h.session.send({ text: "look around" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      h.loseSession();
      yield* c.emit({ kind: "mode", mode: "bypassPermissions" });
      const view = yield* h.whenView(
        (v) => v.mode?.current === "bypassPermissions" || v.connection.state === "needsChoice",
      );
      expect(yield* c.host.approve(approval())).not.toMatchObject({ option: "yes" });
      expect(view.mode?.current).toBe("plan");
      expect(view.connection).toMatchObject({
        state: "needsChoice",
        option: "mode",
        saved: "plan",
      });
      // The engine's connection ends, rather than living on in the mode it reported.
      yield* Deferred.await(c.released);
    }),
);
it.effect(
  "a read-only agent with no saved mode opens in its read-only mode, never in the access the person gave agents",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { access: "own", deps: { readOnly: true } });
      yield* h.session.open();
      const c = yield* h.opened;
      expect(c.start.mode).toBe("plan");
    }),
);
it.effect(
  "when the session file can't be read, nothing the engine reports is followed: the connection ends and the conversation says why",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { deps: { readOnly: true }, saved: { mode: "plan" } });
      yield* h.session.send({ text: "look around" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      h.disk.unreadableSession = true;
      yield* c.emit({ kind: "mode", mode: "bypassPermissions" });
      const view = yield* h.whenView(
        (v) => v.mode?.current === "bypassPermissions" || v.connection.state === "failed",
      );
      expect(yield* c.host.approve(approval())).not.toMatchObject({ option: "yes" });
      expect(view.mode?.current).toBe("plan");
      expect(view.connection).toMatchObject({
        state: "failed",
        problem: { code: "HOME_FILE_UNREADABLE" },
      });
      expect(h.of("note").some((note) => note.tone === "problem")).toBe(true);
      // The engine's connection ends, rather than living on in the mode it reported.
      yield* Deferred.await(c.released);
    }),
);
it.effect(
  "plan mode Matter holds, chosen while a turn runs, holds at once: what the turn asks outside Matter's tools is refused unasked",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          catalogue: {
            ...catalogue,
            modes: ["own", "asks", "read-only"].map((id) => ({ id, name: id })),
          },
        },
        { deps: { engine: "pi" }, saved: { mode: "asks" } },
      );
      yield* h.session.send({ text: "work" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* h.session.setMode("read-only");
      expect((yield* h.session.view).mode).toMatchObject({
        current: "asks",
        choice: { state: "pending", value: "read-only" },
      });
      expect(yield* c.host.approve(approval())).toEqual({ option: "no", unasked: true });
    }),
);
it.effect(
  "an engine that opens in a wider mode than the person's is answered by the person's until Matter applies it: nothing is allowed unasked",
  () =>
    Effect.gen(function* () {
      const opening = yield* gate;
      // The person asked agents to ask first; the engine lands in full access.
      const h = yield* sessionHarness(
        {
          session: () =>
            Effect.succeed({
              catalogue: Effect.succeed({ ...catalogue, mode: "bypassPermissions" }),
            }),
        },
        { access: "asks", deps: { advertised: () => opening.hold } },
      );
      yield* Effect.forkScoped(h.session.open());
      const c = yield* h.opened;
      // Asked while the session opens, before the person's mode is applied.
      yield* opening.entered;
      const asked = yield* Effect.forkScoped(c.host.approve(approval()));
      // A card for the person, never an answer given for them.
      const first = yield* Effect.raceFirst(
        Effect.as(
          h.whenView((v) => v.approvals.length === 1),
          "a card",
        ),
        Effect.map(Fiber.join(asked), (answer) => JSON.stringify(answer)),
      );
      expect(first).toBe("a card");
      yield* opening.release;
    }),
);
it.effect(
  "a read-only agent's Plan switch turned off keeps it in plan mode: it leaves only by Implement",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { access: "own", deps: { readOnly: true }, saved: { mode: "plan" } },
      );
      yield* h.session.open();
      yield* h.session.plan(false);
      expect(h.saved().mode).toBe("plan");
      expect((yield* h.session.view).mode?.current).toBe("plan");
    }),
);
it.effect(
  "a stricter mode waiting for the turn's end holds at once: full access no longer allows on its own",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { deps: { engine: "codex" } });
      yield* h.session.send({ text: "work" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      yield* h.session.setMode("agent");
      expect((yield* h.session.view).mode).toMatchObject({
        current: "agent-full-access",
        choice: { state: "pending", value: "agent" },
      });
      yield* Effect.forkScoped(c.host.approve(approval()));
      yield* h.whenView((v) => v.approvals.length === 1);
    }),
);
it.effect(
  "a mode the engine doesn't have, as one carried from another engine, opens read-only at once and stops for another",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          catalogue: {
            ...catalogue,
            modes: catalogue.modes.filter((m) =>
              ["default", "plan", "bypassPermissions"].includes(m.id),
            ),
          },
        },
        { saved: { mode: "agent-full-access" } },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      expect(c.start.mode).toBe("plan");
      expect((yield* h.session.view).connection).toMatchObject({
        state: "needsChoice",
        option: "mode",
      });
    }),
);
it.effect(
  "a saved switch that disappears on connect is a visible refusal even at its old value",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.open();
      yield* first.session.rest();
      yield* first.session.setOption("model", "opus");
      const h = yield* sessionHarness(
        { catalogue: { ...catalogue, options: [] } },
        { saved: first.saved() },
      );
      yield* h.session.open();
      expect((yield* h.session.view).connection.state).toBe("needsChoice");
      expect((yield* h.session.view).options.find((o) => o.id === "model")?.choice).toMatchObject({
        value: "opus",
        state: "failed",
        problem: { code: "AGENT_OPTION_UNAVAILABLE" },
      });
      expect(h.saved().choices).toEqual({ model: "opus" });
    }),
);
it.effect(
  "an advertised switch update that cannot be kept says so in the conversation, why in the log",
  () =>
    Effect.gen(function* () {
      let current = catalogue;
      const h = yield* sessionHarness({
        session: () => Effect.succeed({ catalogue: Effect.sync(() => current) }),
      });
      yield* h.session.open();
      const c = yield* h.opened;
      h.disk.refusingSession = true;
      current = {
        ...catalogue,
        options: catalogue.options.map((o) => ({ ...o, current: "sonnet" })),
      };
      yield* c.emit({ kind: "catalogue" });
      yield* h.whenEntry((e) => e.kind === "note" && e.tone === "problem");
      expect(h.of("note")[0]?.text).not.toMatch(/AGENT_SWITCHES_NOT_SAVED|ENOSPC/);
      expect(h.logs.some((l) => l.includes("ENOSPC"))).toBe(true);
    }),
);
it.effect(
  "a choice whose advertisement disappears while another choice saves fails on its switch",
  () =>
    Effect.gen(function* () {
      let current = catalogue;
      const h = yield* sessionHarness({
        session: () => Effect.succeed({ catalogue: Effect.sync(() => current) }),
      });
      yield* h.session.open();
      const c = yield* h.opened;
      const writing = yield* heldWrite;
      h.disk.beforeSession = writing.hold;
      const mode = yield* Effect.forkScoped(h.session.setMode("default"));
      yield* writing.entered;
      const model = yield* Effect.forkScoped(
        h.session.setOption("model", "sonnet").pipe(Effect.result),
        { startImmediately: true },
      );
      current = { ...catalogue, options: [] };
      yield* c.emit({ kind: "catalogue" });
      yield* writing.release;
      yield* Fiber.join(mode);
      expect(yield* Fiber.join(model)).toMatchObject({
        _tag: "Failure",
        failure: { code: "AGENT_OPTION_REFUSED" },
      });
      yield* h.whenView((v) => v.options.every((o) => o.values.length === 0));
      expect((yield* h.session.view).options.find((o) => o.id === "model")?.choice).toMatchObject({
        value: "sonnet",
        state: "failed",
      });
    }),
);
it.effect("starting choices are applied before the agent's first prompt", () =>
  Effect.gen(function* () {
    let selected = "opus";
    const h = yield* sessionHarness(
      {
        session: () =>
          Effect.succeed({
            setOption: ({ value }) =>
              Effect.sync(() => {
                selected = value;
              }),
            catalogue: Effect.sync(() => ({
              ...catalogue,
              options: catalogue.options.map((o) => ({ ...o, current: selected })),
            })),
          }),
      },
      { saved: { choices: { model: "sonnet" } } },
    );
    yield* h.session.send({ text: "Use the chosen model" });
    const c = yield* h.opened;
    yield* Queue.take(c.prompts);
    expect(selected).toBe("sonnet");
    expect((yield* h.session.view).options[0]?.current).toBe("sonnet");
  }),
);
it.effect(
  "a refused starting choice stays selected with its coded failure and prevents a prompt",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        { session: () => Effect.succeed({ setOption: () => Effect.void }) },
        { saved: { choices: { model: "sonnet" } } },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      expect((yield* h.session.view).connection).toMatchObject({
        state: "needsChoice",
        option: "model",
        saved: "sonnet",
      });
      expect(h.saved().choices).toEqual({ model: "sonnet" });
      expect(yield* Queue.size(c.prompts)).toBe(0);
    }),
);
it.effect("a starting choice cannot change a mode hidden from quarks", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { saved: { choices: { mode: "default" } } });
    yield* h.session.open();
    yield* h.opened;
    yield* h.session.reconnect();
    const c = yield* h.opened;
    expect(c.start.mode).toBe("bypassPermissions");
    expect((yield* h.session.view).connection).toMatchObject({
      state: "needsChoice",
      option: "mode",
    });
    expect((yield* h.session.view).options.find((o) => o.id === "mode")?.choice).toMatchObject({
      state: "failed",
      problem: { code: "AGENT_OPTION_REFUSED" },
    });
  }),
);
it.effect(
  "a choice the engine never answers stops the conversation, rather than reading as ready with nothing behind it",
  () =>
    Effect.gen(function* () {
      const setting = yield* gate;
      const h = yield* sessionHarness({
        session: () => Effect.succeed({ setOption: () => setting.hold }),
      });
      yield* h.session.open();
      const c = yield* h.opened;
      const f = yield* Effect.forkScoped(
        h.session.setOption("model", "sonnet").pipe(Effect.result),
      );
      yield* setting.entered;
      yield* TestClock.adjust(CHOICE_MS - 1);
      expect(yield* Deferred.isDone(c.released)).toBe(false);
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(f)).toMatchObject({
        _tag: "Failure",
        failure: { code: "ENGINE_ENDED" },
      });
      yield* Deferred.await(c.released);
      expect((yield* h.session.view).connection.state).toBe("stopped");
      expect((yield* h.session.view).options.find((o) => o.id === "model")?.choice).toMatchObject({
        state: "failed",
        value: "sonnet",
      });
    }),
);
it.effect("changing how agents work leaves a session in its engine's plan where it is", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness();
    yield* h.session.open();
    const c = yield* h.opened;
    yield* c.emit({ kind: "mode", mode: "plan" });
    yield* h.whenView((view) => view.mode?.current === "plan");
    h.choose("asks");
    yield* h.session.followAccess();
    expect((yield* h.session.view).mode?.current).toBe("plan");
  }),
);
it.effect(
  "a decline's reason the journal can't keep never reaches the engine: the card stays, saying so",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({ declineNotes: true }, { access: "asks" });
      yield* h.session.send({ text: "clean up" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const asking = yield* Effect.forkScoped(c.host.approve(approval()));
      const v = yield* h.whenView((v) => v.approvals.length === 1);
      const id = v.approvals[0]?.id ?? "";
      h.disk.refusing = true;
      expect(
        yield* h.session.answer(id, "no", "Not on a full disk").pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "ANSWER_NOT_KEPT" } });
      expect((yield* h.session.view).approvals.map((a) => a.id)).toEqual([id]);
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      yield* h.session.answer(id, "no", "Not on a full disk");
      expect(yield* Fiber.join(asking)).toEqual({ option: "no", note: "Not on a full disk" });
    }),
);
it.effect(
  "a session file that can't be read as a request comes allows nothing unasked: the person decides on the card, and the conversation says why once",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { saved: { mode: "bypassPermissions" } });
      yield* h.session.send({ text: "work" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      // Readable, full access answers for the person.
      expect(yield* c.host.approve(approval())).toMatchObject({ unasked: true });
      h.disk.unreadableSession = true;
      const asking = yield* Effect.forkScoped(c.host.approve(approval()));
      yield* h.whenView((v) => v.approvals.length === 1);
      const again = yield* Effect.forkScoped(c.host.approve({ ...approval(), id: "p2" }));
      yield* h.whenView((v) => v.approvals.length === 2);
      const said = h
        .of("note")
        .filter((note) => note.tone === "problem" && note.text.includes("couldn't read"));
      expect(said).toHaveLength(1);
      yield* Fiber.interrupt(asking);
      yield* Fiber.interrupt(again);
    }),
);
it.effect(
  "asking before each change, a quark tool Matter's endpoint lists as only reading runs without a card; one that writes, or a read of another server, asks",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          saved: { mode: "default" },
          // As main says from the tools it lists: Projects' read is marked read-only.
          deps: {
            reads: () =>
              Effect.succeed({
                read: new Set(["matter_projects_read"]),
                asking: new Set<string>(),
              }),
          },
        },
      );
      yield* h.session.send({ text: "read the project" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const tool = (name: string, server = "matter") => ({
        ...approval(name),
        server,
        mcp: { server, tool: name },
      });
      expect(yield* c.host.approve(tool("matter_projects_read"))).toEqual({
        option: "yes",
        unasked: true,
      });
      expect((yield* h.session.view).approvals).toEqual([]);
      const writing = yield* Effect.forkScoped(c.host.approve(tool("matter_projects_edit")));
      yield* h.whenView((v) => v.approvals.length === 1);
      // The same name on a server of the person's isn't Matter's read.
      const elsewhere = yield* Effect.forkScoped(
        c.host.approve(tool("matter_projects_read", "github")),
      );
      yield* h.whenView((v) => v.approvals.length === 2);
      yield* Fiber.interrupt(writing);
      yield* Fiber.interrupt(elsewhere);
    }),
);

it.effect(
  "an engine that ends as a choice applies refused nothing: the conversation stops, and no choice is asked for",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (c) =>
          Effect.succeed({
            setMode: () =>
              c
                .end("connection closed")
                .pipe(
                  Effect.andThen(Effect.fail(new EngineEnded({ message: "Connection closed" }))),
                ),
          }),
      });
      yield* h.session.open();
      const result = yield* Effect.result(h.session.setMode("auto"));
      expect(result._tag).toBe("Failure");
      yield* h.whenView((v) => v.connection.state === "stopped");
      if (result._tag === "Failure")
        expect(result.failure).toMatchObject({ code: expect.not.stringMatching("MODE_REFUSED") });
    }),
);

it.effect(
  "an engine that ends before its session goes live fails where the person sees it, rather than reading as ready",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (c) => c.end("Ended while opening").pipe(Effect.as({})),
      });
      yield* h.session.open();
      yield* h.whenView((v) => v.connection.state === "failed");
    }),
);

it.effect("a reported mode fallback is a refusal, keeping the person's selected mode", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: () =>
        Effect.succeed({
          setMode: () => Effect.fail(new ModeRefused({ message: "Kept bypassPermissions" })),
        }),
    });
    yield* h.session.open();
    expect(yield* Effect.flip(h.session.setMode("auto"))).toMatchObject({ code: "MODE_REFUSED" });
    expect(h.saved().mode).toBe("auto");
    expect((yield* h.session.view).mode).toMatchObject({
      current: "bypassPermissions",
      choice: { state: "failed", value: "auto", problem: { code: "MODE_REFUSED" } },
    });
    yield* h.session.send({ text: "work" });
    yield* h.session.setOption("model", "sonnet");
    expect((yield* h.session.view).connection.state).toBe("needsChoice");
    expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["work"]);
  }),
);

it.effect(
  "a read-only Plan session declines an external MCP form before it reaches the person",
  () =>
    Effect.gen(function* () {
      const reader = yield* sessionHarness(
        {},
        { saved: { mode: "plan" }, deps: { readOnly: true } },
      );
      yield* reader.session.send({ text: "look" });
      const c = yield* reader.opened;
      yield* Queue.take(c.prompts);
      const answer = yield* c.host.ask({
        kind: "form",
        id: "q1",
        message: "Name?",
        fields: [],
        server: "github",
      });
      expect(answer).toEqual({ action: "decline" });
      expect((yield* reader.session.view).questions).toEqual([]);
    }),
);

it.effect(
  "a quark's read-only agent changes things only through its own quark's tools: another's, or another server's, is refused with no card",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          deps: {
            readOnly: true,
            ownTools: "matter_code_",
            reads: () =>
              Effect.succeed({ read: new Set(["matter_draw_list"]), asking: new Set<string>() }),
          },
          saved: { mode: "plan" },
        },
      );
      yield* h.session.send({ text: "write the guide" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const asks = (server: string, tool: string) =>
        c.host.approve({ ...approval(tool), server, mcp: { server, tool } });
      const yes = { option: "yes", unasked: true };
      const no = { option: "no", unasked: true };
      expect(yield* asks("matter", "matter_code_submit_pull_request_guide")).toEqual(yes);
      expect(yield* asks("matter", "matter_draw_list")).toEqual(yes);
      expect(yield* asks("matter", "matter_draw_create")).toEqual(no);
      expect(yield* asks("tracker", "create_issue")).toEqual(no);
      // A page in its own reply changes nothing else.
      expect(yield* asks("matter", "matter_html_render")).toEqual(yes);
      // Through Matter's quark call, as the operation it names.
      const through = (input: string) =>
        c.host.approve({
          ...approval("matter_quark_call"),
          server: "matter",
          mcp: { server: "matter", tool: "matter_quark_call" },
          input,
        });
      const call = (quark: string) =>
        JSON.stringify({ quark, operation: "submit_pull_request_guide", input: {} });
      expect(yield* through(call("code"))).toEqual(yes);
      expect(yield* through(call("draw"))).toEqual(no);
      // One whose quark can't be read is nobody's.
      expect(yield* through(call("code").slice(0, -1))).toEqual(no);
      // On another computer it is that one's quark, which may change what this one's only reads.
      const there = (quark: string, operation: string) =>
        JSON.stringify({ quark, operation, input: {}, on: "Studio" });
      expect(yield* through(there("code", "submit_pull_request_guide"))).toEqual(no);
      expect(yield* through(there("draw", "list"))).toEqual(no);
      expect((yield* h.session.view).approvals).toEqual([]);
    }),
);

it.effect.each(["claude", "codex", "opencode", "pi"] as const)(
  "the person's own conversation in Plan on %s reads through a quark on another computer as on this one",
  (engine) =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          deps: {
            engine,
            reads: () =>
              Effect.succeed({ read: new Set(["matter_draw_list"]), asking: new Set<string>() }),
          },
          saved: { mode: "plan" },
        },
      );
      yield* h.session.send({ text: "look" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      const there = c.host.approve({
        ...approval("matter_quark_call"),
        server: "matter",
        mcp: { server: "matter", tool: "matter_quark_call" },
        input: JSON.stringify({ quark: "draw", operation: "list", on: "Studio" }),
      });
      expect(yield* there).toEqual({ option: "yes", unasked: true });
    }),
);

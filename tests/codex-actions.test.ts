import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { ENGINES } from "../src/agent/engines.ts";
import { opened } from "./codex-test-session.ts";

const available = <A>(value: A | undefined): A => {
  if (value === undefined) throw new Error("Codex must offer this member");
  return value;
};
const compaction = (
  side: Effect.Success<ReturnType<typeof opened>>,
  status: "completed" | "failed",
) =>
  Effect.gen(function* () {
    yield* side.say({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "compact", status: "inProgress", error: null } },
    });
    for (const method of ["item/started", "item/completed"])
      yield* side.say({
        method,
        params: {
          threadId: "thread",
          turnId: "compact",
          item: { type: "contextCompaction", id: "compaction" },
        },
      });
    yield* side.say({
      method: "turn/completed",
      params: {
        threadId: "thread",
        turn: {
          id: "compact",
          status,
          error: status === "failed" ? { message: "No space" } : null,
        },
      },
    });
  });
it.effect("typed review updates thread settings before starting the inline review", () =>
  Effect.gen(function* () {
    const side = yield* opened({}, { "thread/settings/update": () => ({}) });
    const prompt = yield* side.session
      .prompt({
        input: [{ kind: "text", text: "/review-branch main" }],
        turn: "review",
        speaker: "person",
      })
      .pipe(Effect.forkScoped);
    const settings = yield* side.request("thread/settings/update");
    expect(settings.params).toMatchObject({
      threadId: "thread",
      model: "gpt-6-luna",
      effort: "low",
    });
    const review = yield* side.request("review/start");
    expect(review.params).toEqual({
      threadId: "thread",
      target: { type: "baseBranch", branch: "main" },
      delivery: "inline",
    });
    yield* side.answer(review.id, { turn: { id: "native-review" } });
    yield* Fiber.join(prompt);
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "review" });
  }),
);
it.effect("typed compact starts a Matter turn and ends it when compaction completes", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* side.session.prompt({
      input: [{ kind: "text", text: "/compact" }],
      turn: "manual",
      speaker: "person",
    });
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "manual" });
    yield* side.request("thread/compact/start");
    yield* compaction(side, "completed");
    expect(yield* side.event("turn-ended")).toEqual({
      kind: "turn-ended",
      turn: "manual",
      end: { outcome: "completed" },
    });
  }),
);
it.effect("engine exit fails a compaction still waiting for its completion", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    const compact = yield* available(side.session.compact).pipe(Effect.flip, Effect.forkScoped);
    yield* side.request("thread/compact/start");
    yield* side.exit("it was ended by SIGKILL");
    expect(yield* Fiber.join(compact)).toMatchObject({
      _tag: "ENGINE_ENDED",
      detail: { report: "it was ended by SIGKILL" },
    });
  }),
);
it.effect("a new skills list changes the catalogue after Codex's notification", () =>
  Effect.gen(function* () {
    let skills = [{ name: "first", description: "One", path: "/first", enabled: true }];
    const side = yield* opened({}, { "skills/list": () => ({ data: [{ skills }] }) });
    yield* side.event("catalogue");
    skills = [{ name: "second", description: "Two", path: "/second", enabled: true }];
    yield* side.say({ method: "skills/changed", params: {} });
    yield* side.event("catalogue");
    expect((yield* side.session.catalogue).commands.map((command) => command.name)).toEqual([
      "review",
      "review-branch",
      "review-commit",
      "compact",
      "second",
    ]);
  }),
);
it.effect("saved model, effort and fast choices are carried on the next turn", () =>
  Effect.gen(function* () {
    const side = yield* opened({
      choices: { "fast-mode": "on", [ENGINES.codex.effortOption]: "xhigh", model: "gpt-6-luna" },
    });
    const catalogue = yield* side.session.catalogue;
    expect(catalogue.images).toBe(true);
    yield* side.session.setOption({ id: "fast-mode", value: "on" });
    const prompt = yield* side.prompt();
    expect(prompt.params.serviceTier).toBe("priority");
    expect(prompt.params.effort).toBe("xhigh");
  }),
);
it.effect("a prompt waits for an engine turn to end and then starts under its own ID", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* side.say({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "remote", status: "inProgress", error: null } },
    });
    yield* side.say({
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "remote",
        item: { type: "agentMessage", id: "remote-message", text: "Working", phase: "commentary" },
      },
    });
    yield* side.event("turn-started");
    const prompt = yield* side.session
      .prompt({ input: [], turn: "queued", speaker: "person" })
      .pipe(Effect.forkScoped);
    yield* side.say({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "remote", status: "completed", error: null } },
    });
    const request = yield* side.request("turn/start");
    expect(request.params.clientUserMessageId).toBe("queued");
    yield* side.answer(request.id, { turn: { id: "queued-native" } });
    yield* Fiber.join(prompt);
    yield* side.event("turn-ended");
    expect(yield* side.event("turn-started")).toEqual({ kind: "turn-started", turn: "queued" });
  }),
);
it.effect("a tool start and a turn end ask the launcher to record descendants", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* side.prompt();
    yield* side.say({
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "native-turn",
        item: {
          type: "commandExecution",
          id: "command",
          command: "touch a",
          commandActions: [],
          status: "inProgress",
          aggregatedOutput: null,
        },
      },
    });
    yield* Queue.take(side.looked);
    yield* side.completed();
    yield* Queue.take(side.looked);
    expect(yield* side.event("turn-ended")).toMatchObject({ end: { outcome: "completed" } });
  }),
);
it.effect.each(["start_subagent", "claude_subagent"])(
  "a thread started before calls its own %s: it is told the tool that replaced it, and nothing starts",
  (tool) =>
    Effect.gen(function* () {
      const side = yield* opened();
      yield* side.prompt();
      yield* side.say({
        id: 903,
        method: "item/tool/call",
        params: {
          threadId: "thread",
          turnId: "native-turn",
          callId: "old",
          tool,
          arguments: { description: "Review", prompt: "Review." },
        },
      });
      const reply = yield* Queue.take(side.replies);
      expect(reply).toMatchObject({ id: 903, result: { success: false } });
      expect(JSON.stringify(reply)).toContain("matter_subagent_start");
    }),
);

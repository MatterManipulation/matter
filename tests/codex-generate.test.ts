import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect } from "vitest";
import { server } from "./codex-test-server.ts";

const input = {
  folder: "/empty",
  prompt: "Choose",
  model: "catalogue-model",
  schema: { type: "object" },
};
it.effect("Codex generates schema JSON without tools or an endpoint and releases its process", () =>
  Effect.gen(function* () {
    const fake = yield* server({
      "turn/start": () => ({ turn: { id: "t" } }),
      "config/read": () => ({
        config: {
          mcp_servers: {
            matter: {
              url: "http://private-endpoint",
              http_headers: { Authorization: "Bearer private-token" },
            },
            other: { command: "unsafe" },
          },
        },
      }),
    });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(input));
    const opened = yield* fake.request("thread/start");
    expect(opened.params).toMatchObject({
      model: input.model,
      ephemeral: true,
      sandbox: "read-only",
      approvalPolicy: "never",
      dynamicTools: [],
    });
    expect(opened.params.config).toMatchObject({
      mcp_servers: { matter: { enabled: false }, other: { enabled: false } },
      "features.shell_tool": false,
      "features.plugins": false,
      "skills.include_instructions": false,
    });
    const turn = yield* fake.request("turn/start");
    expect(turn.params).toMatchObject({
      outputSchema: input.schema,
      model: input.model,
      effort: "low",
    });
    expect(JSON.stringify(fake.written)).not.toContain("Bearer");
    expect(JSON.stringify(fake.written)).not.toContain("private-endpoint");
    yield* fake.say({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "t",
        item: { type: "agentMessage", id: "a", phase: "final_answer", text: '{"ok":true}' },
      },
    });
    yield* fake.say({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "t", status: "completed", error: null } },
    });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "json", value: { ok: true } });
    yield* Deferred.await(fake.released);
  }),
);
it.effect("Codex preserves invalid JSON as text", () =>
  Effect.gen(function* () {
    const fake = yield* server({ "turn/start": () => ({ turn: { id: "t" } }) });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(input));
    yield* fake.request("turn/start");
    yield* fake.say({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "t",
        item: { type: "agentMessage", id: "a", text: "raw answer" },
      },
    });
    yield* fake.say({
      method: "turn/completed",
      params: { threadId: "thread", turn: { id: "t", status: "completed", error: null } },
    });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "text", text: "raw answer" });
  }),
);
it.effect("Codex reports usage limits and interruption releases its process", () =>
  Effect.gen(function* () {
    const fake = yield* server({ "turn/start": () => ({ turn: { id: "t" } }) });
    const fiber = yield* Effect.forkScoped(fake.driver.generate(input));
    yield* fake.request("turn/start");
    yield* fake.say({
      method: "turn/completed",
      params: {
        threadId: "thread",
        turn: {
          id: "t",
          status: "failed",
          error: { codexErrorInfo: "usageLimitExceeded", message: "limit" },
        },
      },
    });
    expect(yield* Fiber.join(fiber)).toEqual({ kind: "limit" });
    const another = yield* server();
    const running = yield* Effect.forkScoped(another.driver.generate(input));
    yield* another.request("thread/start");
    yield* Fiber.interrupt(running);
    yield* Deferred.await(another.released);
  }),
);

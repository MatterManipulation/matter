import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { EngineLauncher, type Launch } from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import { OpenCodeServer, serverLayer } from "../src/agent/drivers/opencode-server.ts";

const input = {
  folder: "/empty",
  prompt: "Choose",
  model: "provider/catalogue-model",
  schema: { type: "object" },
};
/** OpenCode's model list and its default model, as its server answers them. */
const model = (id: string, variants: string[]) => ({
  id,
  providerID: "provider",
  name: id,
  capabilities: { input: ["text"] },
  variants: variants.map((variant) => ({ id: variant })),
  limit: { context: 1000 },
});
const catalogue = (path: string) =>
  path.startsWith("/api/model/default")
    ? { data: { id: "default-model", providerID: "provider" } }
    : {
        data: [
          model("catalogue-model", ["low", "high", "max"]),
          model("default-model", ["minimal", "low"]),
          model("plain-model", []),
        ],
      };

it.effect(
  "a quick answer on OpenCode names the model's lowest variant: the default model's on Automatic, none where it has none",
  () =>
    Effect.gen(function* () {
      for (const [chosen, sent] of [
        [undefined, { providerID: "provider", id: "default-model", variant: "minimal" }],
        ["provider/plain-model", { providerID: "provider", id: "plain-model" }],
      ] as const) {
        const requests = yield* Queue.unbounded<{ path: string; body: unknown }>();
        const driver = yield* driverFromServer.pipe(
          Effect.provideService(OpenCodeServer, {
            start: () =>
              Effect.succeed({
                events: Stream.never,
                exited: Effect.never,
                track: Effect.void,
                request: (method, path, body) =>
                  Effect.gen(function* () {
                    if (method === "GET") return { status: 200, body: catalogue(path) };
                    yield* Queue.offer(requests, { path, body });
                    return { status: 200, body: { data: { id: "s" } } };
                  }),
              }),
          }),
        );
        const { model: _model, ...automatic } = input;
        yield* Effect.forkScoped(
          driver.generate(chosen === undefined ? automatic : { ...input, model: chosen }),
        );
        const create = yield* Queue.take(requests);
        expect([chosen, (create.body as { model?: unknown }).model]).toEqual([chosen, sent]);
      }
    }),
);

for (const mode of ["answer", "limit", "interrupt"] as const)
  it.effect(`OpenCode generation: ${mode}`, () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<unknown>();
      const requests = yield* Queue.unbounded<{ path: string; body: unknown }>();
      const released = yield* Deferred.make<void>();
      const driver = yield* driverFromServer.pipe(
        Effect.provideService(OpenCodeServer, {
          start: (folder, options) =>
            Effect.gen(function* () {
              expect(folder).toBe(input.folder);
              // Generation has none of the person's skills or the quarks'.
              expect(options).toEqual({ isolated: true });
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              return {
                events: Stream.fromQueue(events),
                exited: Effect.never,
                track: Effect.void,
                request: (method, path, body) =>
                  Effect.gen(function* () {
                    if (method === "GET") return { status: 200, body: catalogue(path) };
                    yield* Queue.offer(requests, { path, body });
                    return {
                      status: 200,
                      body: path === "/api/session" ? { data: { id: "s" } } : { data: [] },
                    };
                  }),
              };
            }),
        }),
      );
      const fiber = yield* Effect.forkScoped(driver.generate(input));
      const create = yield* Queue.take(requests);
      expect(create).toMatchObject({
        path: "/api/session",
        body: {
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
          // Its lowest effort: the first variant OpenCode lists for the model.
          model: { providerID: "provider", id: "catalogue-model", variant: "low" },
        },
      });
      yield* Queue.offer(events, { type: "server.connected", data: {} });
      const prompt = yield* Queue.take(requests);
      expect(prompt.path).toBe("/api/session/s/prompt");
      expect(prompt.body).toMatchObject({ id: expect.stringMatching(/^msg_/) });
      expect(JSON.stringify(prompt.body)).toContain(
        JSON.stringify(input.schema).replaceAll('"', '\\"'),
      );
      expect(JSON.stringify(create.body)).not.toContain("endpoint");
      if (mode === "interrupt") yield* Fiber.interrupt(fiber);
      else {
        yield* Queue.offer(events, {
          type: "session.text.ended",
          data: { sessionID: "s", assistantMessageID: "a", ordinal: 0, text: "raw answer" },
        });
        yield* Queue.offer(
          events,
          mode === "limit"
            ? {
                type: "session.execution.failed",
                data: { sessionID: "s", error: { type: "provider.quota", message: "limit" } },
              }
            : { type: "session.execution.succeeded", data: { sessionID: "s" } },
        );
        expect(yield* Fiber.join(fiber)).toEqual(
          mode === "limit" ? { kind: "limit" } : { kind: "text", text: "raw answer" },
        );
      }
      yield* Deferred.await(released);
    }),
  );

it.effect("OpenCode generation disables MCP and skill loading in the process configuration", () =>
  Effect.gen(function* () {
    let launch: Launch | undefined;
    const released = yield* Deferred.make<void>();
    const layer = serverLayer(
      { command: "/opencode", args: [], version: "2.2.6" },
      {
        OPENCODE_CONFIG: "/person/config.json",
        OPENCODE_CONFIG_CONTENT: "unsafe",
      },
    ).pipe(
      Layer.provide(
        Layer.succeed(EngineLauncher, {
          launch: (spec) =>
            Effect.gen(function* () {
              launch = spec;
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              return {
                output: Stream.make(
                  Buffer.from(
                    "server listening on http://127.0.0.1:12345\nserver password secret\n",
                  ),
                ),
                write: () => Effect.void,
                exited: Effect.never,
                track: Effect.void,
              };
            }),
        }),
      ),
    );
    yield* Effect.scoped(
      OpenCodeServer.use((server) => server.start(input.folder, { isolated: true })),
    ).pipe(Effect.provide(layer));
    expect(launch?.env).toMatchObject({
      OPENCODE_CONFIG_DIR: input.folder,
      OPENCODE_CONFIG: "",
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
    });
    expect(JSON.parse(launch?.env.OPENCODE_CONFIG_CONTENT ?? "null")).toMatchObject({
      plugins: ["-opencode.config.mcp", "-opencode.config.skill", "-opencode.config.instruction"],
      agents: { build: { permissions: [{ action: "*", resource: "*", effect: "deny" }] } },
    });
    yield* Deferred.await(released);
  }),
);

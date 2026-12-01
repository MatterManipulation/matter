import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { codexDriver } from "../src/agent/drivers/codex.ts";
import { EngineLauncher, type QuestionRequest } from "../src/agent/drivers/engine.ts";
import { engineLauncherLayer } from "../src/agent/engine-process.ts";
import { fakeHost } from "./fake-engine.ts";
import call from "./fixtures/codex-driver/async-question.json" with { type: "json" };
import { tempFolder } from "./temp-folder.ts";

// The native function call was recorded in Codex 0.167.0's session file.
// Its question, options and identifiers are scrubbed. Replay at the model
// boundary proves the pinned Codex offers both question tools as the person's
// setup has them, and that its asynchronous question reaches Matter as a card.
it.live(
  "the pinned Codex offers its question tools and its asynchronous question becomes a card",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() => tempFolder("codex-async-replay"));
      const bodies = yield* Queue.unbounded<Record<string, unknown>>();
      let count = 0;
      const api = createServer((request, response) => {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk) => {
          body += chunk;
        });
        request.on("end", () => {
          if (!request.url?.endsWith("/responses")) {
            response.writeHead(404).end();
            return;
          }
          Queue.offerUnsafe(bodies, JSON.parse(body));
          const id = `response-${++count}`;
          const item =
            count === 1
              ? call
              : {
                  type: "message",
                  role: "assistant",
                  phase: "final_answer",
                  content: [{ type: "output_text", text: "Which colour should I use?" }],
                };
          response.writeHead(200, { "content-type": "text/event-stream" });
          for (const event of [
            { type: "response.created", response: { id } },
            { type: "response.output_item.done", item },
            {
              type: "response.completed",
              response: {
                id,
                usage: {
                  input_tokens: 0,
                  input_tokens_details: null,
                  output_tokens: 0,
                  output_tokens_details: null,
                  total_tokens: 0,
                },
              },
            },
          ])
            response.write(`data: ${JSON.stringify(event)}\n\n`);
          response.end();
        });
      });
      yield* Effect.acquireRelease(
        Effect.promise(() => new Promise<void>((done) => api.listen(0, "127.0.0.1", done))),
        () =>
          Effect.promise(
            () =>
              new Promise<void>((done, reject) => {
                api.closeAllConnections();
                api.close((error) => (error ? reject(error) : done()));
              }),
          ),
      );
      const address = api.address();
      if (!address || typeof address === "string") throw new Error("No replay API address");
      yield* Effect.promise(() =>
        writeFile(
          join(folder, "config.toml"),
          `
model = "gpt-6.1-sol"
model_provider = "replay"
developer_instructions = "Preserve this instruction."
[model_providers.replay]
name = "Replay"
base_url = "http://127.0.0.1:${address.port}"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
`,
        ),
      );
      const launcher = yield* EngineLauncher;
      const asked = yield* Queue.unbounded<QuestionRequest>();
      const driver = yield* codexDriver({
        binary: "codex",
        version: "0.167.0",
        env: { CODEX_HOME: folder, PATH: process.env.PATH ?? "" },
      }).pipe(
        Effect.provideService(EngineLauncher, {
          launch: (launch) =>
            launcher.launch({
              ...launch,
              command: process.execPath,
              args: [resolve("node_modules/@openai/codex/bin/codex.js"), ...launch.args],
            }),
        }),
      );
      const session = yield* driver.open(
        {
          folder,
          mode: "agent",
          choices: {},
        },
        fakeHost({ askAsync: (question) => Queue.offer(asked, question).pipe(Effect.asVoid) }),
      );
      yield* session.prompt({
        input: [{ kind: "text", text: "Ask one question, then end your turn." }],
        turn: "question",
        speaker: "person",
      });
      const first = yield* Queue.take(bodies);
      // The person's own instructions reach the model, with nothing of Matter's added.
      const instructions = JSON.stringify(first.input);
      expect(instructions.includes("Preserve this instruction.")).toBe(true);
      expect(instructions.includes("Question tools are disabled")).toBe(false);
      // Codex lists its tools in an `additional_tools` input item, by namespace.
      const listed = (Array.isArray(first.input) ? first.input : []).flatMap((item) =>
        item.type === "additional_tools" && Array.isArray(item.tools) ? item.tools : [],
      );
      const names = listed.flatMap((tool) =>
        Array.isArray(tool.tools)
          ? tool.tools.map((inner: { name?: string }) => inner.name)
          : [tool.name],
      );
      expect(names).toEqual(
        expect.arrayContaining(["request_user_input", "request_user_input_async"]),
      );
      expect(yield* Queue.take(asked)).toMatchObject({
        kind: "agent",
        fields: [
          {
            title: "Which colour should I use?",
            kind: "choice",
            options: [
              { value: "Blue", title: "Blue" },
              { value: "Green", title: "Green" },
            ],
            own: true,
          },
        ],
      });
      // Codex took the call: its output is its own acknowledgement, not a refusal.
      const next = yield* Queue.take(bodies);
      const outputs = (Array.isArray(next.input) ? next.input : []).filter(
        (item) => item.type === "function_call_output" && item.call_id === call.call_id,
      );
      expect(outputs).toHaveLength(1);
      expect(String(outputs[0]?.output)).not.toMatch(/unrecognized|unknown|unsupported/i);
    }).pipe(Effect.provide(engineLauncherLayer({ owned: () => {}, released: () => {} }))),
);

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { CodexConfig } from "./codex.ts";
import {
  EngineEnded,
  type EngineLauncher,
  EngineRefused,
  type GeneratedAnswer,
  type GenerateRun,
} from "./engine.ts";
import { jsonRpcPeer } from "./json-rpc.ts";

const item = Schema.Struct({
  threadId: Schema.String,
  item: Schema.Struct({
    type: Schema.String,
    text: Schema.optional(Schema.String),
    phase: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});
const completed = Schema.Struct({
  threadId: Schema.String,
  turn: Schema.Struct({
    status: Schema.String,
    error: Schema.optional(
      Schema.NullOr(Schema.Struct({ codexErrorInfo: Schema.optional(Schema.Unknown) })),
    ),
  }),
});
const opened = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });
const configRead = Schema.Struct({
  config: Schema.Struct({
    mcp_servers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});

export const codexGenerate = (config: CodexConfig, launcher: EngineLauncher["Service"]) =>
  Effect.fn("Codex.generate")((input: GenerateRun) =>
    Effect.scoped(
      Effect.gen(function* () {
        const child = yield* launcher.launch({
          command: config.binary,
          args: ["app-server"],
          cwd: input.folder,
          env: config.env,
        });
        const answer = yield* Deferred.make<GeneratedAnswer, EngineRefused>();
        let thread = "";
        let text = "";
        const peer = yield* jsonRpcPeer(child, {
          request: () => Effect.fail(new EngineRefused({ message: "This run has no tools" })),
          notification: Effect.fn("Codex.generate.notification")(function* (method, params) {
            if (method === "item/completed") {
              const read = Schema.decodeUnknownOption(item)(params);
              if (
                read._tag === "Some" &&
                read.value.threadId === thread &&
                read.value.item.type === "agentMessage" &&
                read.value.item.phase !== "commentary"
              )
                text = read.value.item.text ?? "";
            }
            if (method !== "turn/completed") return;
            const read = Schema.decodeUnknownOption(completed)(params);
            if (read._tag === "None" || read.value.threadId !== thread) return;
            const turn = read.value.turn;
            if (turn.error?.codexErrorInfo === "usageLimitExceeded")
              return yield* Deferred.succeed(answer, { kind: "limit" });
            if (turn.status !== "completed")
              return yield* Deferred.fail(
                answer,
                new EngineRefused({ message: "Codex couldn't generate an answer" }),
              );
            let result: GeneratedAnswer;
            try {
              // A failed parse is the text answer below, as the engine gave it.
              // @effect-diagnostics-next-line globalJsonInEffect:off
              result = { kind: "json", value: JSON.parse(text) };
            } catch {
              result = { kind: "text", text };
            }
            yield* Deferred.succeed(answer, result);
          }),
        });
        return yield* Effect.gen(function* () {
          yield* peer.request(
            "initialize",
            {
              clientInfo: { name: "matter", version: "1" },
              capabilities: { experimentalApi: true },
            },
            Schema.Unknown,
          );
          yield* peer.notify("initialized", undefined);
          // Config maps merge: explicitly turn off every configured server, including
          // a Matter endpoint a person added for outside agents.
          const setup = yield* peer.request(
            "config/read",
            { cwd: input.folder, includeLayers: false },
            configRead,
          );
          const disabled = Object.fromEntries(
            Object.keys(setup.config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
          );
          const start = yield* peer.request(
            "thread/start",
            {
              cwd: input.folder,
              model: input.model,
              ephemeral: true,
              approvalPolicy: "never",
              sandbox: "read-only",
              dynamicTools: [],
              environments: [],
              config: {
                mcp_servers: disabled,
                web_search: "disabled",
                "skills.include_instructions": false,
                "features.skip_host_skill_discovery": true,
                "features.shell_tool": false,
                "features.plugins": false,
                "features.apps": false,
                "features.multi_agent": false,
                "features.multi_agent_v2": false,
                "features.request_permissions_tool": false,
                "features.search_tool": false,
                "features.skill_search": false,
                "features.tool_suggest": false,
                "features.tool_search": false,
                "features.image_generation": false,
                "features.view_image": false,
                "features.js_repl": false,
                "features.memory_tool": false,
                "features.sleep_tool": false,
                "features.current_time_reminder": false,
                "features.token_budget": false,
                "features.deferred_executor": false,
                "features.send_message_to_user_async": false,
                "tools.update_plan": { enabled: false },
                "tools.experimental_request_user_input": { enabled: false },
              },
            },
            opened,
          );
          thread = start.thread.id;
          yield* peer.request(
            "turn/start",
            {
              threadId: thread,
              model: input.model,
              effort: "low",
              outputSchema: input.schema,
              input: [{ type: "text", text: input.prompt, text_elements: [] }],
            },
            Schema.Unknown,
          );
          return yield* Deferred.await(answer);
        }).pipe(
          Effect.raceFirst(peer.ended),
          Effect.raceFirst(
            child.exited.pipe(
              Effect.flatMap(() =>
                Effect.fail(new EngineEnded({ message: "Codex ended without an answer" })),
              ),
            ),
          ),
        );
      }),
    ),
  );

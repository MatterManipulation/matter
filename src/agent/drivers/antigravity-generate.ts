import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import {
  configured,
  notification,
  permissionRequest,
  promptEnded,
  sessionOpened,
  sessionUpdate,
} from "./acp-schemas.ts";
import { type AgyRuntime, launchAgy } from "./antigravity-launch.ts";
import { modelChoices, thinkingOption } from "./antigravity-protocol.ts";
import { parse } from "./codex-decode.ts";
import { EngineRefused, type GeneratedAnswer, type GenerateRun, MODEL_OPTION } from "./engine.ts";
import type { PeerHandlers } from "./json-rpc.ts";

/**
 * One answer from an `agy` of its own, in the empty folder Matter made, with
 * no MCP servers, at the lowest thinking level its model offers. `agy` can't
 * start without its tools, so every one that asks is declined: what it reads
 * without asking, it reads.
 */
export const agyGenerate = (deps: AgyRuntime) =>
  Effect.fn("Antigravity.generate")((run: GenerateRun) =>
    Effect.scoped(
      Effect.gen(function* () {
        const words: string[] = [];
        const handlers = yield* Ref.make<PeerHandlers>({
          notification: (method, params) =>
            Effect.sync(() => {
              const note = parse(notification, params);
              if (method !== "session/update" || !note.success) return;
              const update = parse(sessionUpdate, params && (params as { update: unknown }).update);
              if (
                update.success &&
                update.data.sessionUpdate === "agent_message_chunk" &&
                update.data.content.text
              )
                words.push(update.data.content.text);
            }),
          request: (method, params) => {
            if (method === "elicitation/create") return Effect.succeed({ action: "cancel" });
            const asked = parse(permissionRequest, params);
            if (method !== "session/request_permission" || !asked.success)
              return Effect.fail(new EngineRefused({ message: `Matter doesn't take ${method}` }));
            const no = asked.data.options.find((option) => option.kind === "reject_once");
            return Effect.succeed({
              outcome: no
                ? { outcome: "selected", optionId: no.optionId }
                : { outcome: "cancelled" },
            });
          },
        });
        const { peer } = yield* launchAgy(deps, { folder: run.folder, quiet: true }, handlers);
        const opened = yield* peer.request(
          "session/new",
          { cwd: run.folder, mcpServers: [] },
          sessionOpened,
        );
        const sessionId = opened.sessionId ?? "";
        const set = (configId: string, value: string) =>
          peer
            .request("session/set_config_option", { sessionId, configId, value }, configured)
            .pipe(Effect.map((answer) => answer.configOptions));
        const options =
          run.model === undefined
            ? (opened.configOptions ?? [])
            : yield* set(MODEL_OPTION, run.model);
        const thinking = thinkingOption(options);
        const lowest = modelChoices(thinking)[0]?.value;
        if (thinking && lowest && lowest !== thinking.currentValue) yield* set(thinking.id, lowest);
        const answer = yield* peer.request(
          "session/prompt",
          {
            sessionId,
            prompt: [
              {
                type: "text",
                // The request schema is JSON, as the boundary decoded it: it stringifies.
                // @effect-diagnostics-next-line globalJsonInEffect:off
                text: `${run.prompt}\n\nAnswer only JSON matching this JSON Schema, with no Markdown or explanation:\n${JSON.stringify(run.schema)}`,
              },
            ],
          },
          promptEnded,
        );
        if (answer.stopReason === "cancelled")
          return yield* new EngineRefused({ message: "Antigravity stopped before it answered" });
        if (answer.stopReason === "refusal") return { kind: "limit" } satisfies GeneratedAnswer;
        return { kind: "text", text: words.join("") } satisfies GeneratedAnswer;
      }),
    ),
  );

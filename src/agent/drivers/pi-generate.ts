import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import {
  type EngineLauncher,
  EngineRefused,
  type GeneratedAnswer,
  type GenerateRun,
} from "./engine.ts";
import { launchPi, type PiDriverDeps } from "./pi-launch.ts";
import type { PiRecord } from "./pi-rpc.ts";

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as PiRecord)[key] : undefined;

export const piGenerate = (config: PiDriverDeps, launcher: EngineLauncher["Service"]) =>
  Effect.fn("Pi.generate")((input: GenerateRun) =>
    Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* launchPi(
          { ...config, launcher },
          {
            folder: input.folder,
            args: [
              "--mode",
              "rpc",
              "--no-session",
              "--offline",
              "--no-mcp",
              "--no-tools",
              "--no-extensions",
              "--no-skills",
              ...(input.model === undefined ? [] : ["--model", input.model]),
              "--thinking",
              "off",
            ],
          },
        );
        yield* connection
          .request({
            type: "prompt",
            // The request schema is JSON, as the boundary decoded it: it stringifies.
            // @effect-diagnostics-next-line globalJsonInEffect:off
            message: `${input.prompt}\n\nAnswer only JSON matching this JSON Schema, with no Markdown or explanation:\n${JSON.stringify(input.schema)}`,
          })
          .pipe(
            Effect.catchTag("PiCommandFailed", (cause) =>
              Effect.fail(
                new EngineRefused({ message: "Pi didn't take the generation prompt", cause }),
              ),
            ),
          );
        let text = "";
        let failed: string | undefined;
        for (;;) {
          const record = yield* Queue.take(connection.records);
          if (record.type === "message_end" && field(record.message, "role") === "assistant") {
            const content = field(record.message, "content");
            text = Array.isArray(content)
              ? content
                  .flatMap((part) =>
                    field(part, "type") === "text" && typeof field(part, "text") === "string"
                      ? [field(part, "text")]
                      : [],
                  )
                  .join("")
              : "";
            failed = undefined;
            if (field(record.message, "stopReason") === "error")
              failed = String(
                field(record.message, "errorMessage") ?? "Pi couldn't generate an answer",
              );
          }
          if (record.type !== "agent_end") continue;
          if (failed) {
            // Pi says why only in its provider's words, so a usage limit is
            // never told apart from any other failure: it stays a failure,
            // its words in the log, and no fallback runs on a guess.
            return yield* new EngineRefused({
              message: "Pi couldn't generate an answer",
              detail: { report: failed },
            });
          }
          return { kind: "text", text } satisfies GeneratedAnswer;
        }
      }),
    ),
  );

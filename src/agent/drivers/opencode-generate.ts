import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { EngineEnded, EngineRefused, type GeneratedAnswer, type GenerateRun } from "./engine.ts";
import { call, listedModels, located, modelRef, modelValue, refusing } from "./opencode-calls.ts";
import { noCredit, providerUnreachable } from "./opencode-events.ts";
import type { OpenCodeServer } from "./opencode-server.ts";
import * as Wire from "./opencode-wire.ts";

const unanswered = (failure: Wire.Failure) =>
  new EngineRefused({
    message: "OpenCode couldn't generate an answer",
    detail: { report: failure.message },
  });

export const opencodeGenerate = (server: OpenCodeServer["Service"]) =>
  Effect.fn("OpenCode.generate")((input: GenerateRun) =>
    Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* server.start(input.folder, { isolated: true });
        const refused = refusing(
          (cause) => new EngineRefused({ message: "OpenCode couldn't generate an answer", cause }),
        );
        const request = <A>(
          method: "POST" | "GET",
          path: string,
          body: unknown,
          schema: Schema.Decoder<A>,
        ) => call(connection, method, path, body, schema).pipe(refused);
        // A quick answer runs at its model's lowest effort: the first variant
        // the model lists, which OpenCode lists from the lowest. With no
        // model chosen, that is OpenCode's default model, named here so its
        // variant can be.
        const { data: models } = yield* listedModels(connection, input.folder).pipe(refused);
        const chosen =
          input.model === undefined
            ? (yield* request(
                "GET",
                `/api/model/default?${located(input.folder)}`,
                undefined,
                Wire.DefaultModel,
              )).data
            : modelRef(input.model);
        if (chosen === null)
          return yield* new EngineRefused({ message: "OpenCode has no default model" });
        const model = chosen && modelValue(chosen);
        const lowest = models.find((each) => modelValue(each) === model)?.variants[0]?.id;
        const created = yield* request(
          "POST",
          "/api/session",
          {
            location: { directory: input.folder },
            agent: "build",
            ...(model === undefined ? {} : { model: modelRef(model, lowest) }),
            permissions: [{ action: "*", resource: "*", effect: "deny" }],
          },
          Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }),
        );
        const id = created.data.id;
        yield* Effect.addFinalizer(() =>
          connection
            .request("DELETE", `/api/session/${id}`)
            .pipe(Effect.timeoutOption("5 seconds"), Effect.ignore),
        );
        const answer = yield* Deferred.make<GeneratedAnswer, EngineRefused | EngineEnded>();
        const texts = new Map<string, string>();
        const connected = yield* Deferred.make<void, EngineEnded>();
        yield* connection.events.pipe(
          Stream.runForEach((event) =>
            Effect.gen(function* () {
              if (Schema.is(Wire.Envelope)(event) && event.type === "server.connected")
                return yield* Deferred.succeed(connected, undefined);
              const read = Schema.decodeUnknownOption(Wire.Event)(event);
              if (read._tag === "None") return;
              const record = read.value;
              if (!("sessionID" in record.data) || record.data.sessionID !== id) return;
              if (record.type === "session.text.ended")
                texts.set(
                  `${record.data.assistantMessageID}/${record.data.ordinal}`,
                  record.data.text,
                );
              if (record.type === "session.execution.succeeded")
                yield* Deferred.succeed(answer, {
                  kind: "text",
                  text: [...texts.values()].join(""),
                });
              // OpenCode retries a provider that refuses its connection; the
              // fallback answers sooner.
              if (
                record.type === "session.retry.scheduled" &&
                record.data.error &&
                providerUnreachable(record.data.error)
              )
                yield* Deferred.fail(answer, unanswered(record.data.error));
              if (record.type === "session.execution.failed") {
                const failure = record.data.error;
                if (
                  !noCredit(failure) &&
                  [
                    "provider.rate-limit",
                    "provider.quota",
                    "provider.free-limit",
                    "provider.go-limit",
                    "provider.budget-limit",
                    "provider.model-budget-limit",
                    "provider.chatgpt-limit",
                  ].includes(failure.type)
                )
                  yield* Deferred.succeed(answer, { kind: "limit" });
                else yield* Deferred.fail(answer, unanswered(failure));
              }
            }),
          ),
          Effect.ensuring(
            Effect.gen(function* () {
              const failure = new EngineEnded({ message: "OpenCode's event stream closed" });
              yield* Deferred.fail(connected, failure);
              yield* Deferred.fail(answer, failure);
            }),
          ),
          Effect.forkScoped,
        );
        // The SSE handshake precedes the prompt: otherwise a fast answer can
        // finish before the stream opens and be lost forever.
        yield* Deferred.await(connected).pipe(
          Effect.raceFirst(
            connection.exited.pipe(
              Effect.flatMap(() =>
                Effect.fail(
                  new EngineEnded({ message: "OpenCode stopped before its event stream opened" }),
                ),
              ),
            ),
          ),
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () =>
              Effect.fail(new EngineEnded({ message: "OpenCode's event stream didn't open" })),
          }),
        );
        yield* request(
          "POST",
          `/api/session/${id}/prompt`,
          {
            // OpenCode validates the message identity prefix before accepting a prompt.
            id: `msg_${crypto.randomUUID()}`,
            // The request schema is JSON, as the boundary decoded it: it stringifies.
            // @effect-diagnostics-next-line globalJsonInEffect:off
            text: `${input.prompt}\n\nAnswer only JSON matching this JSON Schema, with no Markdown or explanation:\n${JSON.stringify(input.schema)}`,
            delivery: "queue",
          },
          Schema.Unknown,
        );
        return yield* Deferred.await(answer).pipe(
          Effect.raceFirst(
            connection.exited.pipe(
              Effect.flatMap(() =>
                Effect.fail(new EngineEnded({ message: "OpenCode ended without an answer" })),
              ),
            ),
          ),
        );
      }),
    ),
  );

import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { identityOf } from "../contract/quark-identity.ts";
import { describedLine } from "../sdk/described-call.ts";
import { isJsonValue, type JsonValue } from "../sdk/json.ts";
import { HOST_LIMITS } from "../sdk/limits.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { operationTool } from "../sdk/tool-names.ts";
import { type Caller, callerViewer, MATTER_AGENT, quarkCaller } from "./callers.ts";
import type { EndpointAccess } from "./endpoint-access.ts";
import type { OwnAgents } from "./ports.ts";
import type { QuarkLogs } from "./quark-log.ts";
import type { QuarkStates } from "./quark-states.ts";
import { operationVisibleTo } from "./quark-tools.ts";
import type { Router } from "./router.ts";

const quarkCall = Schema.Struct({
  quark: Schema.String,
  operation: Schema.String,
  input: Schema.optional(Schema.Json),
  on: Schema.optional(Schema.Unknown),
});

const parsed = (input: string | undefined): JsonValue | undefined => {
  if (input === undefined) return {};
  try {
    const value: unknown = JSON.parse(input);
    return isJsonValue(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

/** The tool a call of Matter's endpoint is, by the name Matter serves it
 * under, and the input it takes: Matter's quark call as the operation it
 * names, with that operation's input, only when it stays on this computer
 * (`on` absent). None for input that isn't whole JSON or calls sent to
 * another computer. */
function calledTool(tool: string, input: string | undefined) {
  const value = parsed(input);
  if (value === undefined) return undefined;
  if (tool !== MATTER_TOOLS.quarkCall) return { name: tool, input: value };
  const named = Option.getOrUndefined(Schema.decodeUnknownOption(quarkCall)(value));
  if (!named || named.on !== undefined) return undefined;
  return { name: operationTool(named.quark, named.operation), input: named.input ?? {} };
}

/**
 * A quark tool's line for a call an agent asks to make, as its approval
 * shows it (`describe`): asked only of the running quark that serves `tool`,
 * only for a tool that describes its calls, only when the call would be let
 * through now, its allowed action on (`Router.describe`). Caller lookup
 * and the quark share `HOST_LIMITS.describeMs`. None if the caller cannot
 * be read, the tool has no line, the call would be refused, or its quark is
 * slow, fails, stops or
 * changes meanwhile. The approval then reads as without one. It never fails.
 */
export const describeCall =
  (
    states: Pick<QuarkStates["Service"], "raw">,
    router: Pick<Router["Service"], "describe">,
    logs: Pick<QuarkLogs["Service"], "known">,
  ) =>
  (
    tool: string,
    input: string | undefined,
    // None means an unknown/revoked caller; Some(undefined), no own caller.
    caller: Effect.Effect<Option.Option<Caller | undefined>, Error> = Effect.succeed(
      Option.some(undefined),
    ),
  ): Effect.Effect<string | undefined> =>
    Effect.suspend(() => {
      let describing: { quark: string; title: string } | undefined;
      return Effect.gen(function* () {
        const by = yield* caller;
        if (Option.isNone(by)) return undefined;
        const call = calledTool(tool, input);
        if (!call) return undefined;
        const viewer = callerViewer(by.value);
        const quark = (yield* states.raw).quarks.find(
          (each) =>
            each.status === "ready" &&
            each.manifest.operations.some(
              (operation) =>
                operation.name === call.name && operationVisibleTo(operation, each, viewer),
            ),
        );
        const operation = quark?.manifest.operations.find(
          (entry) => entry.name === call.name && operationVisibleTo(entry, quark, viewer),
        );
        if (!quark || !operation?.describes) return undefined;
        describing = { quark: quark.manifest.id, title: operation.title };
        return yield* router.describe(
          identityOf(quark),
          {
            service: operation.service,
            member: operation.member,
            input: call.input,
          },
          by.value,
        );
      }).pipe(
        Effect.timeoutOption(Duration.millis(HOST_LIMITS.describeMs)),
        // Its own coded failure says it has no line; a bug's is in its log already.
        Effect.orElseSucceed(() => Option.some(undefined)),
        Effect.flatMap((answer) => {
          if (Option.isSome(answer)) return Effect.succeed(describedLine(answer.value));
          return describing
            ? Effect.as(
                logs.known(
                  describing.quark,
                  `${describing.title} took longer than ${HOST_LIMITS.describeMs / 1000} s to describe a call, so its approval showed the tool's title`,
                ),
                undefined,
              )
            : Effect.succeed(undefined);
        }),
      );
    });

/** A session's approval uses the token that its call would use. Resolve it
 * in main as the endpoint does, reading the life of a quark's agent now.
 * A revoked token or unreadable life gives no line. The lookup runs inside
 * the same bound as the quark's answer. */
export const describeFromSession =
  (
    describe: ReturnType<typeof describeCall>,
    access: Pick<EndpointAccess["Service"], "bearerOf">,
    agents: Pick<OwnAgents["Service"], "describe">,
  ) =>
  (token: string, tool: string, input: string | undefined): Effect.Effect<string | undefined> =>
    describe(
      tool,
      input,
      Effect.gen(function* () {
        const bearer = yield* access.bearerOf(`Bearer ${token}`);
        if (bearer === undefined) return Option.none();
        const caller: Caller | undefined =
          bearer === "matter"
            ? MATTER_AGENT
            : bearer === "outside"
              ? undefined
              : "helper" in bearer
                ? { kind: "agent", conversation: bearer.helper }
                : quarkCaller(bearer, (yield* agents.describe(bearer)).record);
        return Option.some(caller);
      }),
    );

// One MCP request's answer, from a server of its own: who the call is, its
// bound on the Clock, and each handler run through the endpoint's edge.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import { type EngineCall, engineCallOf } from "../agent/protocol.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { MATTER_INSTRUCTIONS } from "../sdk/matter-instructions.ts";
import { cardOfResource, cardResource, MCP_APPS } from "../sdk/mcp-apps.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import {
  ECHO_HEADER,
  OWN_TOOLS_HEADER,
  SMALL_TOOLS_HEADER,
  TOOL_NAME_HEADER,
  TOOLS_FOLLOW_HEADER,
} from "../sdk/tool-names.ts";
import type { AgentTools } from "./agent-tools.ts";
import { jsonBytes } from "./answer-size.ts";
import {
  type Caller,
  callerViewer,
  installationViewer,
  type QuarkAgentCaller,
  quarkCaller,
  requestCallerFor,
  type ToolViewer,
} from "./callers.ts";
import type { Arrived } from "./endpoint-access.ts";
import { readText } from "./matter-tools/table.ts";
import type { MatterTools } from "./matter-tools.ts";
import type { MainRequests, OwnAgents } from "./ports.ts";
import type { QuarkLogs } from "./quark-log.ts";
import type { QuarkStates } from "./quark-states.ts";
import {
  callQuarkTool,
  cardVisibleTo,
  listedTools,
  QUARK_TOOLS_SMALL,
  type QuarksStarting,
} from "./quark-tools.ts";
import { quarkToolsOf } from "./quark-tools-of.ts";
import type { Tasks } from "./tasks.ts";

/** How long past a tool's own deadline its answer may take to arrive. */
const ANSWER_MS = 5_000;

/** A request MCP's transport couldn't take. */
export class RequestRefused extends Data.TaggedError("RequestRefused")<{
  readonly cause: unknown;
}> {}

/** The services a request's handlers run over. */
export type Served = Tasks | AgentTools | QuarkStates | QuarkLogs | OwnAgents | MainRequests;

/** Who a request is, once its message is read: an outside client's session,
 * Matter's agent, or a quark's agent, whose life is read as each call arrives. */
export type Who = { readonly caller: Caller } | { readonly agent: QuarkAgentCaller };

/** What the endpoint's requests are answered with, made once with its routes. */
export interface Answering {
  readonly matter: Option.Option<MatterTools["Service"]>;
  readonly tools: AgentTools["Service"];
  readonly agents: OwnAgents["Service"];
  readonly main: MainRequests["Service"];
  /** The routes' scope, where what a call shows is sent from. */
  readonly scope: Scope.Scope;
  /** The edge: an Effect run as the MCP SDK's handler's promise. */
  readonly serve: <A, E>(
    effect: Effect.Effect<A, E, Served>,
    options: { readonly signal: AbortSignal },
  ) => Promise<A>;
  /** The host's quarks, when they are ready to serve: otherwise why not. */
  readonly running: Effect.Effect<void, import("./quark-tools.ts").QuarksFailed | QuarksStarting>;
  /** The quarks whose tools a session lists. */
  readonly listed: Effect.Effect<readonly QuarkDescriptor[]>;
  /** `effect` as the call `key`, which a cancellation of it interrupts. */
  readonly cancellable: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly context: import("effect/Context").Context<Served>;
}

/** MCP's answer to one message, from a server of the request's own. */
export const mcpAnswer = ({
  matter,
  tools,
  agents,
  main,
  scope,
  serve,
  running,
  listed,
  cancellable,
  context,
}: Answering) => {
  /** A running quark's card's document, as an MCP App reads it; MCP's
   * own refusal for a card no running quark has or the viewer cannot see. */
  const cardText = (uri: string, viewer: ToolViewer) =>
    Effect.gen(function* () {
      const card = cardOfResource(uri);
      const ready = Exit.isSuccess(yield* Effect.exit(running));
      const document =
        card && ready ? yield* tools.cardDocument(card.quark, card.view, viewer) : undefined;
      if (!document)
        return yield* Effect.fail(
          new McpError(ErrorCode.InvalidParams, `No running quark's card is ${uri}`),
        );
      const text = yield* readText(document);
      return { contents: [{ uri, mimeType: MCP_APPS.mimeType, text }] };
    });

  return (
    request: IncomingMessage,
    response: ServerResponse,
    bearer: Arrived["bearer"],
    who: Who,
    callKey: (id: string | number) => string,
    body: unknown,
  ) =>
    Effect.gen(function* () {
      // A representation requested on this authenticated HTTP request, never a grant.
      const identity = request.headers[TOOL_NAME_HEADER.name] === TOOL_NAME_HEADER.value;
      const follows = request.headers[TOOLS_FOLLOW_HEADER.name] === TOOLS_FOLLOW_HEADER.value;
      const ownOnly = request.headers[OWN_TOOLS_HEADER.name] === OWN_TOOLS_HEADER.value;
      const whileSmall = request.headers[SMALL_TOOLS_HEADER.name] === SMALL_TOOLS_HEADER.value;
      // Until the tool is known, the deadline a quark's call has by default.
      const bound = yield* Ref.make<Fiber.Fiber<unknown> | undefined>(undefined);
      const requestScope = yield* Effect.scope;
      /** The request is answered within `ms`, or its connection ends: no
       * bound past the time once the host's own deadline takes over. */
      const answerWithin = (ms: number | undefined) =>
        Effect.gen(function* () {
          const before = yield* Ref.get(bound);
          if (before) yield* Fiber.interrupt(before);
          const next =
            ms === undefined
              ? undefined
              : yield* Effect.forkIn(
                  Effect.andThen(
                    Effect.sleep(ms + ANSWER_MS),
                    Effect.sync(() => response.destroy(new Error("MCP request timed out"))),
                  ),
                  requestScope,
                );
          yield* Ref.set(bound, next);
        });
      yield* answerWithin(QUARK_LIMITS.callMs);
      const callerOf = (call: { agent: QuarkAgentCaller } | { caller: Caller }) =>
        "caller" in call
          ? Effect.succeed(call.caller)
          : Effect.map(agents.describe(call.agent), ({ record }) =>
              quarkCaller(call.agent, record),
            );
      // A quark's call: the host's call answers by the tool's own deadline,
      // so the request's own ends once the tool is found.
      const quarkCall = (caller: Caller, engineCall: EngineCall | undefined) =>
        ({ caller, engineCall, scope }) as const;
      const quarkTools = (caller: Caller, engineCall: EngineCall | undefined) =>
        quarkToolsOf({
          tools,
          running,
          identity,
          call: quarkCall(caller, engineCall),
          context,
          found: answerWithin(undefined),
        });
      // Matter's own instructions go with Matter's own tools. An outside
      // agent's add who the person is, which Matter's own agents get in their
      // sessions, once; a quark's skill is read on demand (matter_skill).
      const told = bearer === "outside" ? yield* main.outsideTold : "";
      const sent = request.headers[ECHO_HEADER.name];
      const echo = typeof sent === "string" && ECHO_HEADER.word.test(sent) ? sent : "";
      const instructions = [MATTER_INSTRUCTIONS, told, echo].filter(Boolean).join("\n\n");
      const mcp = new Server(
        { name: "matter", version: main.version },
        {
          // Quarks' cards are MCP Apps, served as resources. A session's
          // stream says when its tools moved (`makeToolStreams`).
          capabilities: {
            tools: { listChanged: true },
            resources: {},
            extensions: { [MCP_APPS.extension]: {} },
          },
          ...(Option.isSome(matter) ? { instructions } : {}),
        },
      );
      // Closing the server ends what its handlers still run: each hears its signal.
      yield* Effect.addFinalizer(() => Effect.promise(() => mcp.close()));
      /** A handler's Effect, run at the edge in a fiber its signal interrupts. */
      const edge = <A, E>(effect: Effect.Effect<A, E, Served>, signal: AbortSignal) =>
        serve(effect, { signal });
      const viewer =
        "agent" in who ? installationViewer(who.agent.installation) : callerViewer(who.caller);
      mcp.setRequestHandler(ListToolsRequestSchema, (_request, { signal }) =>
        edge(
          Effect.map(listed, (quarks) => {
            const large = () =>
              jsonBytes(listedTools(quarks, false, identity, viewer)) > QUARK_TOOLS_SMALL;
            const none = ownOnly || (whileSmall && large());
            return {
              tools: listedTools(none ? [] : quarks, Option.isSome(matter), identity, viewer),
            };
          }),
          signal,
        ),
      );
      mcp.setRequestHandler(ListResourcesRequestSchema, (_request, { signal }) =>
        edge(
          Effect.map(listed, (quarks) => ({
            resources: quarks.flatMap((quark) =>
              Object.entries(quark.manifest.cards ?? {})
                .filter(([view]) => cardVisibleTo(quark, view, viewer))
                .map(([view, { title }]) => ({
                  uri: cardResource(quark.manifest.id, view),
                  name: `${quark.manifest.id}-${view}`,
                  title: `${quark.manifest.title}: ${title}`,
                  mimeType: MCP_APPS.mimeType,
                })),
            ),
          })),
          signal,
        ),
      );
      mcp.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }, { signal }) =>
        edge(cardText(uri, viewer), signal),
      );
      mcp.setRequestHandler(CallToolRequestSchema, (call, { signal, requestId: id }) => {
        const { name } = call.params;
        const engineCall = engineCallOf(call.params._meta);
        const input = call.params.arguments ?? {};
        return edge(
          cancellable(
            callKey(id),
            Effect.gen(function* () {
              const caller = yield* callerOf(who);
              // The agent behind this request, as a card one of Matter's
              // tools puts to the person names it.
              const asker = requestCallerFor(caller, agents.describe);
              if (Option.isSome(matter) && matter.value.handles(name)) {
                const longer = matter.value.deadlineOf(name);
                if (longer) yield* answerWithin(longer);
                return yield* matter.value.call(name, input, {
                  quarks: quarkTools(caller, engineCall),
                  caller,
                  asker,
                  ...(follows ? { follows: true as const } : {}),
                  ...(whileSmall ? { whileSmall: true as const } : {}),
                  ...(engineCall ? { engineCall } : {}),
                });
              }
              return yield* callQuarkTool(
                quarkCall(caller, engineCall),
                Effect.andThen(running, tools.tool(name, callerViewer(caller))).pipe(
                  Effect.tap(() => answerWithin(undefined)),
                ),
                input,
              );
            }).pipe(Effect.catch((failure) => Effect.succeed(failureContent(failure)))),
          ).pipe(Effect.catchCause(answerDefect)),
          signal,
        );
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      yield* Effect.tryPromise({
        try: () => mcp.connect(transport),
        catch: (cause) => new RequestRefused({ cause }),
      });
      yield* Effect.tryPromise({
        try: () => transport.handleRequest(request, response, body),
        catch: (cause) => new RequestRefused({ cause }),
      });
    }).pipe(Effect.scoped);
};

/** What a handler died of, as the agent reads an unexpected failure:
 * interruption stays what it is. */
const answerDefect = (cause: Cause.Cause<never>): Effect.Effect<CallToolResult> =>
  Cause.hasInterruptsOnly(cause)
    ? Effect.failCause(cause)
    : Effect.succeed(failureContent(Cause.squash(cause)));

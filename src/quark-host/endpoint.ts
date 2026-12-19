import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import { sessionQuarks } from "../sdk/session-quarks.ts";
import { AgentTools } from "./agent-tools.ts";
import { CallAgents } from "./call-agents.ts";
import { MATTER_AGENT, outsideCaller } from "./callers.ts";
import {
  type Arrived,
  answerUnserved,
  EndpointAccess,
  messageOf,
  readBody,
} from "./endpoint-access.ts";
import { mcpAnswer, RequestRefused, type Served, type Who } from "./endpoint-answer.ts";
import { makeToolStreams } from "./endpoint-streams.ts";
import { MatterTools } from "./matter-tools.ts";
import { MainRequests, OwnAgents } from "./ports.ts";
import type { QuarkLogs } from "./quark-log.ts";
import { QuarkStates } from "./quark-states.ts";

import { quarksRunning } from "./quark-tools-of.ts";
import { Tasks } from "./tasks.ts";

/** At most this many MCP requests run at once; more are answered busy, so
 * agents can't crowd out the window's work in main. */
const MCP_REQUESTS_AT_ONCE = 16;
/** The header an MCP client's session travels in, as MCP's HTTP transport names it. */
const SESSION_HEADER = "mcp-session-id";

/** Past the requests that run at once: nothing ran. */
class MatterBusy extends matterFailure<MatterBusy>()("MATTER_BUSY", {
  message: "Matter is busy with other calls; nothing ran.",
  guidance: "Call again in a moment.",
}) {}
/** What a client that keeps no session hears: one connected through a
 * bridge started before Matter's update, which sends none. */
class MatterUpdated extends matterFailure<MatterUpdated>()("MATTER_UPDATED", {
  message: "Matter was updated: restart this agent's connection to Matter (start the agent again).",
}) {}
const requestId = Schema.Union([Schema.String, Schema.Number]);
/** A client taking back a request it made (MCP's `notifications/cancelled`). */
const readCancelled = Schema.decodeUnknownOption(
  Schema.Struct({
    method: Schema.Literal("notifications/cancelled"),
    params: Schema.Struct({ requestId }),
  }),
);
const isInitialize = (body: unknown) =>
  typeof body === "object" &&
  body !== null &&
  (body as { method?: unknown }).method === "initialize";

/** Whose a stream is: its token, and the session its client was given. */
const streamKey = (authorization: string, session: string | undefined) =>
  JSON.stringify([authorization, session ?? null]);

/** What an outside client called itself as it connected, cut to one short
 * line: its own word, shown as who asked. */
function clientName(body: unknown): string | undefined {
  const name = (body as { params?: { clientInfo?: { name?: unknown } } }).params?.clientInfo?.name;
  if (typeof name !== "string") return undefined;
  const line = name.replace(/\s+/g, " ").trim().slice(0, 60);
  return line || undefined;
}

/** Refuses a request without a session, running nothing, in words the
 * client hears: a relay from before the update passes a 200 answer on as it
 * is, and turns any other status into "Matter answered …". A tool call reads
 * it as a coded failure, any other request as its JSON-RPC error, and a
 * notification needs no answer. */
function answerSessionless(response: ServerResponse, body: unknown) {
  const { id, method } = (body ?? {}) as { id?: string | number | null; method?: unknown };
  if (id === undefined) {
    response.writeHead(202).end();
    return;
  }
  const refused = new MatterUpdated();
  const answer =
    method === "tools/call"
      ? { jsonrpc: "2.0", id, result: failureContent(refused) }
      : { jsonrpc: "2.0", id, error: { code: -32000, message: refused.message } };
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
}

/**
 * Matter's MCP endpoint's routes, attached to `EndpointAccess` for the
 * layer's scope: one endpoint for every agent, every running quark's tools
 * and Matter's own (where `MatterTools` is given). Each request is a fiber
 * with a scope of its own, at most 16 at once; each MCP handler runs through
 * `serve`, the edge, which its client leaving or cancelling interrupts.
 * Matter's own tools still answer while the quarks start; a quark's says why
 * it can't.
 */
export const endpointLayer: Layer.Layer<
  never,
  never,
  | EndpointAccess
  | Tasks
  | AgentTools
  | QuarkStates
  | QuarkLogs
  | OwnAgents
  | CallAgents
  | MainRequests
> = Layer.effectDiscard(
  Effect.gen(function* () {
    const access = yield* EndpointAccess;
    const tasks = yield* Tasks;
    const matter = yield* Effect.serviceOption(MatterTools);
    const states = yield* QuarkStates;
    const tools = yield* AgentTools;
    const agents = yield* OwnAgents;
    const callAgents = yield* CallAgents;
    const main = yield* MainRequests;
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<Served>();
    // The MCP SDK's handlers are this endpoint's edge: each runs its Effect
    // in a fiber of the routes' own, which the handler's signal interrupts,
    // and which the routes' close interrupts and waits for.
    const serve = yield* FiberSet.makeRuntimePromise<Served>();
    const permits = yield* Semaphore.make(MCP_REQUESTS_AT_ONCE);
    /** Each tool call still running, by who made it and its request's ID. A
     * client cancels one with a request of its own, and every request here
     * has a connection and a server of its own, so nothing else ties the two. */
    const calls = yield* Ref.make<ReadonlyMap<string, Fiber.Fiber<unknown, unknown>>>(new Map());
    const streams = yield* makeToolStreams(states.state, scope);

    /** An outside agent's client left: its stream ends, the quarks it
     * called hear so, and what it put to the person and still waits on them
     * ends, as cancelling its task does, writing and running nothing. */
    const outsideEnded = (session: string) =>
      Effect.all(
        [
          streams.ended(session),
          callAgents.gone((agent) => agent.kind === "outside" && agent.session === session),
          tasks.cancelWaiting((agent) => agent.kind === "outside" && agent.session === session),
        ],
        { discard: true },
      );

    /** The host's quarks, when they are ready to serve: otherwise why not. */
    const running = quarksRunning(states);
    /** What a client lists, which it keeps for its session: the quarks that
     * run or are on their way; a call to one that isn't ready yet says so. */
    const listed = Effect.map(SubscriptionRef.get(states.state), ({ quarks }) =>
      sessionQuarks(quarks),
    );

    /** `effect` as the call `key`, which a cancellation of it interrupts. */
    const cancellable = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(Effect.fiber, (fiber) =>
        Effect.acquireUseRelease(
          Ref.update(calls, (now) => new Map(now).set(key, fiber)),
          () => effect,
          () =>
            Ref.update(calls, (now) => {
              if (now.get(key) !== fiber) return now;
              const left = new Map(now);
              left.delete(key);
              return left;
            }),
        ),
      );

    /** One request let in, from its message to its answer. */
    const routed = ({ request, response, bearer, authorization }: Arrived) =>
      Effect.gen(function* () {
        const header = request.headers[SESSION_HEADER];
        const sessionKey = typeof header === "string" ? header : undefined;
        /** One call of this request's caller, in `calls`: its token and session
         * say whose it is, and the client's own ID which of theirs. */
        const callKey = (id: string | number) =>
          JSON.stringify([authorization, sessionKey ?? null, id]);
        /** Answers a message that starts nothing, and says whether it did: one
         * whose token was revoked while its body arrived, which opens nothing,
         * and a cancellation, which ends the call it names, of this caller's,
         * if that still runs. */
        const settled = (message: unknown) =>
          Effect.gen(function* () {
            if ((yield* access.bearerOf(authorization)) !== bearer) {
              response.writeHead(403).end("Forbidden");
              return true;
            }
            const taken = readCancelled(message);
            if (Option.isNone(taken)) return false;
            const call = (yield* Ref.get(calls)).get(callKey(taken.value.params.requestId));
            // It ends where it is; the client doesn't wait for that.
            if (call) yield* Effect.forkIn(Fiber.interrupt(call), scope);
            response.writeHead(202).end();
            return true;
          });
        // An outside client leaving ends its session, as MCP has it.
        if (request.url === "/mcp" && request.method === "DELETE" && bearer === "outside") {
          const ended = sessionKey === undefined ? undefined : yield* access.endSession(sessionKey);
          if (ended !== undefined) yield* outsideEnded(ended);
          response.writeHead(ended !== undefined ? 200 : 404).end();
          return;
        }
        // A session's one stream, which tells it when the tools it lists moved.
        if (request.url === "/mcp" && request.method === "GET") {
          yield* stream(response, bearer, authorization, sessionKey, request.headers.accept);
          return;
        }
        // One endpoint for every agent: every running quark's tools and Matter's own.
        if (request.url !== "/mcp" || request.method !== "POST") {
          response.writeHead(404).end();
          return;
        }
        const served = yield* Semaphore.withPermitsIfAvailable(
          permits,
          1,
        )(answered(request, response, bearer, sessionKey, callKey, settled));
        if (Option.isSome(served)) return;
        // Nothing new starts past the cap. A cancellation starts nothing, so a
        // busy Matter still hears it: stopping a call is how it gets less busy.
        const message = yield* messageOf(request);
        if (!(yield* settled(message)))
          answerUnserved(response, message, new MatterBusy(), "Matter is busy; try again shortly");
      });

    /** A session's stream, held open until its client leaves: no permit, as
     * it runs nothing, and one a session. An outside client's needs the
     * session Matter knows; a token revoked ends it before it tells anything. */
    const stream = (
      response: ServerResponse,
      bearer: Arrived["bearer"],
      authorization: string,
      sessionKey: string | undefined,
      accept: string | undefined,
    ) =>
      Effect.gen(function* () {
        if (!accept?.includes("text/event-stream")) {
          response.writeHead(406).end("Accept text/event-stream");
          return;
        }
        const outside =
          bearer === "outside" && sessionKey !== undefined
            ? yield* access.sessionOf(sessionKey)
            : undefined;
        if (bearer === "outside" && !outside) {
          response.writeHead(404).end("Unknown session: initialize again");
          return;
        }
        const holds = Effect.map(access.bearerOf(authorization), (now) => now === bearer);
        yield* streams.serve(response, streamKey(authorization, sessionKey), outside?.id, holds);
      });

    /** A request within the cap: who it is, then MCP's answer to its message. */
    const answered = (
      request: IncomingMessage,
      response: ServerResponse,
      bearer: Arrived["bearer"],
      sessionKey: string | undefined,
      callKey: (id: string | number) => string,
      settled: (message: unknown) => Effect.Effect<boolean>,
    ) =>
      Effect.gen(function* () {
        const read = yield* readBody(request);
        if (read === undefined) {
          response.writeHead(413).end();
          return;
        }
        const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
          read,
        ).pipe(Effect.mapError((cause) => new RequestRefused({ cause })));
        // One request per POST keeps the cap exact.
        if (Array.isArray(body)) {
          response.writeHead(400).end("Send one JSON-RPC message per request");
          return;
        }
        const who = yield* whoIs(response, bearer, sessionKey, body);
        if (!who || (yield* settled(body))) return;
        yield* answerMcp(request, response, bearer, who, callKey, body);
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            if (!response.headersSent) response.writeHead(400).end("Invalid MCP request");
          }),
        ),
      );

    /** Who the request's agent is, before anything of it runs: none when
     * it was answered here (no session, or one Matter doesn't have). */
    const whoIs = (
      response: ServerResponse,
      bearer: Arrived["bearer"],
      sessionKey: string | undefined,
      body: unknown,
    ): Effect.Effect<Who | undefined> =>
      Effect.gen(function* () {
        if (bearer === "outside") {
          if (isInitialize(body)) {
            // Each client that connects is an agent of its own from now on.
            const name = clientName(body);
            const minted = yield* access.startSession(name);
            if (minted.ended !== undefined) yield* outsideEnded(minted.ended);
            response.setHeader(SESSION_HEADER, minted.key);
            return { caller: outsideCaller(minted.id, name) };
          }
          // Every outside client is an agent of its own: none goes without a session.
          if (sessionKey === undefined) {
            answerSessionless(response, body);
            return undefined;
          }
          const known = yield* access.sessionOf(sessionKey);
          if (!known) {
            // Matter started again, or forgot it: MCP has the client connect again.
            response.writeHead(404).end("Unknown session: initialize again");
            return undefined;
          }
          return { caller: outsideCaller(known.id, known.name) };
        }
        // One of Matter's own agents may connect more than once (a client per
        // subagent, say), each numbering its calls from zero. A session of its
        // own, which Matter keeps nowhere, is how MCP tells them apart: every
        // request of that client carries it, and so does its call's key.
        if (isInitialize(body)) response.setHeader(SESSION_HEADER, randomUUID());
        if (bearer === "matter") return { caller: MATTER_AGENT };
        // A helper calls in its own conversation.
        if ("helper" in bearer)
          return {
            caller: {
              kind: "agent",
              conversation: bearer.helper,
              ...(bearer.from === undefined ? {} : { from: bearer.from }),
              ...(bearer.life === undefined ? {} : { life: bearer.life }),
            } as const,
          };
        return { agent: bearer };
      });

    const answerMcp = mcpAnswer({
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
    });

    yield* access.attach(routed);
  }),
);

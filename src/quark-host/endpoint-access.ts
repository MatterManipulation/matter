import { randomBytes, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { Home } from "../home/home.ts";
import { HomeFiles } from "../home/home-files.ts";
import { endpointPort, endpointToken, saveEndpoint } from "../home/mcp.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { HelperConversation } from "../sdk/conversations.ts";
import { failureContent } from "../sdk/mcp-results.ts";
import type { QuarkAgentCaller } from "./callers.ts";
import { MatterQuitting } from "./tasks.ts";

/** Who a token Matter issued says calls. An outside client's says only that
 * it is one: who it is comes from its session, once its message is read. A
 * quark's agent's names its key: which life of it calls is read as each call
 * arrives. Whoever holds Matter's agent's token is Matter's agent, on
 * whichever engine it runs. */
export type Bearer = "outside" | "matter" | QuarkAgentCaller | HelperBearer;
/** A helper's own token: its calls, cards, pages and tasks are its own. */
interface HelperBearer {
  readonly helper: HelperConversation;
  /** A helper of a tree another computer started here: that computer's
   * device's name, which its cards name it by. */
  readonly from?: string;
  /** Public life ID minted per open token of a linked helper: closing its tree
   * revokes the token and tells quarks it is gone, and reopening mints a fresh
   * life so quarks grant it a clean task lifetime. */
  readonly life?: string;
}

/** The name a token is issued under, which `revoke` ends by its prefix: a
 * quark's installation, Matter's, or a tree another computer started here
 * (`computer/<device>/<tree>`, under `treeTokens`). */
const helperTokenName = (helper: HelperConversation) => {
  const { parent } = helper;
  const owner =
    parent.kind === "quark"
      ? parent.installation
      : parent.kind === "computer"
        ? treeTokens(parent.device, parent.tree)
        : "matter";
  return `${owner}/helper:${helper.helper}`;
};

/** What `revoke` takes to end the tokens of the helpers a computer's tree
 * holds here, or every tree of that computer's device without `tree`. */
export const treeTokens = (device: string, tree?: string) =>
  tree === undefined ? `computer/${device}` : `computer/${device}/${tree}`;

/** A request let in: its token's bearer, and the token it came with. */
export interface Arrived {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly bearer: Bearer;
  readonly authorization: string;
}
/** What serves a request let in, in the request's own fiber, which ends
 * when its client leaves. */
export type Routes = (arrived: Arrived) => Effect.Effect<void>;

/** Where agents reach Matter, and with what. */
export interface EndpointAddress {
  readonly url: string;
  /** The home's token (`mcp-token`), which outside agents hold. */
  readonly token: string;
  /** Matter's agent's own token, which lives only in memory, its start
   * message and its engine's environment. */
  readonly agentToken: string;
}

/** An outside client's session as a request names it: its public ID, and
 * what its client called itself as it connected, if it said. */
export interface OutsideSession {
  readonly id: string;
  readonly name?: string;
}

/** The endpoint couldn't listen, or say where it listens: what stopped it. */
export class EndpointUnavailable extends Data.TaggedError("EndpointUnavailable")<{
  readonly cause: unknown;
}> {}
/** What kept the endpoint from starting, as its owner said it: a home file
 * that can't be read keeps its own code and words. */
export const unavailableCause = ({ cause }: EndpointUnavailable): unknown => cause;

/** A request's body couldn't be read. */
class BodyUnreadable extends Data.TaggedError("BodyUnreadable")<{
  readonly cause: unknown;
}> {}

/** At most this many bytes in one request. */
const MCP_REQUEST_BYTES = 1_048_576;
/** Sessions kept at most: past it, the one used longest ago is forgotten, and
 * its client connects again (MCP's answer to an unknown session). */
const SESSIONS_AT_MOST = 256;

/** What of a body has been read. */
interface Read {
  readonly size: number;
  readonly chunks: readonly Buffer[];
}
/** A request's body as text; none past what a request may hold, whose
 * reading stops there. */
export const readBody = (request: IncomingMessage) =>
  Stream.fromAsyncIterable(
    request as AsyncIterable<Buffer>,
    (cause) => new BodyUnreadable({ cause }),
  ).pipe(
    Stream.scan(
      (): Read => ({ size: 0, chunks: [] }),
      (read, chunk): Read => ({
        size: read.size + chunk.length,
        chunks: [...read.chunks, chunk],
      }),
    ),
    Stream.takeUntil((read) => read.size > MCP_REQUEST_BYTES),
    Stream.runLast,
    Effect.map((last) => {
      const read = Option.getOrElse(last, (): Read => ({ size: 0, chunks: [] }));
      return read.size > MCP_REQUEST_BYTES
        ? undefined
        : Buffer.concat(read.chunks).toString("utf8");
    }),
  );

/** A request's body as JSON, when it is: nothing for one that isn't. */
export const messageOf = (request: IncomingMessage) =>
  readBody(request).pipe(
    Effect.map((read) => {
      const parsed = read === undefined ? undefined : Result.try(() => JSON.parse(read));
      return parsed && Result.isSuccess(parsed) ? (parsed.success as unknown) : undefined;
    }),
    Effect.orElseSucceed((): unknown => undefined),
  );

const requestId = Schema.Union([Schema.String, Schema.Number]);
const readToolCall = Schema.decodeUnknownOption(
  Schema.Struct({ id: requestId, method: Schema.Literal("tools/call") }),
);
/** A request nothing runs for: a tool's call fails as any call does, saying
 * nothing ran, where an agent reads it rather than a transport's error;
 * anything else hears the transport's own refusal with `words`. */
export const answerUnserved = (
  response: ServerResponse,
  message: unknown,
  failure: Error,
  words: string,
) => {
  const call = readToolCall(message);
  if (call._tag === "None") {
    response.writeHead(503, { "retry-after": "1" }).end(words);
    return;
  }
  response
    .writeHead(200, { "content-type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id: call.value.id, result: failureContent(failure) }));
};

/** Matter is starting: no routes serve requests yet. */
class MatterStarting extends matterFailure<MatterStarting>()("MATTER_STARTING", {
  message: "Matter is starting; nothing ran.",
  guidance: "Call again in a moment.",
}) {}

/** Who each token Matter issued says calls, and each quark agent's token
 * by installation and key: one per agent. */
interface Tokens {
  readonly callers: ReadonlyMap<string, Bearer>;
  readonly agents: ReadonlyMap<string, string>;
}

/** What a request let in hears once the routes have closed, as Matter quits. */
const quitting: Routes = ({ request, response }) =>
  Effect.flatMap(messageOf(request), (message) =>
    Effect.sync(() =>
      answerUnserved(response, message, new MatterQuitting(), "Matter is quitting"),
    ),
  );

/** The outside sessions, by key in the order last used, and their clients' names by ID. */
interface Sessions {
  readonly byKey: ReadonlyMap<string, string>;
  readonly names: ReadonlyMap<string, string>;
}

/**
 * Matter's endpoint as agents reach it: the listening socket and its
 * address, Matter's agent's token, the home's token, quark agents' tokens and
 * outside agents' sessions. It listens from its start, keeping the port
 * `<home>/mcp.json` names when it can, so an agent session started before
 * Matter last quit finds it again; it lets in only a request from this
 * address with a token it issued, and answers each "starting" until routes
 * are attached. The agent, the scheduler and a run's agents need this and
 * nothing of the host.
 */
export class EndpointAccess extends Context.Service<
  EndpointAccess,
  {
    /** Where the endpoint listens, and its tokens; why not, if it couldn't. */
    readonly address: Effect.Effect<EndpointAddress, EndpointUnavailable>;
    /** A token for one of a quark's agents, the same each time it opens:
     * every call it makes says which agent made it. */
    readonly issue: (agent: QuarkAgentCaller) => Effect.Effect<string>;
    /** A token for a helper, the same each time it opens. Its parent's
     * installation stopping revokes it with its parent's (`revoke`); a
     * helper of another computer's tree is revoked with its tree
     * (`treeTokens`), and `from` names that computer. */
    readonly issueHelper: (helper: HelperConversation, from?: string) => Effect.Effect<string>;
    /** The installation stopped: its agents' tokens open nothing any more. */
    readonly revoke: (installation: string) => Effect.Effect<void>;
    /** Who a request's `authorization` says calls now; nothing once revoked. */
    readonly bearerOf: (authorization: string) => Effect.Effect<Bearer | undefined>;
    /** Serves requests let in with `routes`, for the scope it is asked in. */
    readonly attach: (routes: Routes) => Effect.Effect<void, never, Scope.Scope>;
    /** A session for an outside client that called itself `name` as it
     * connected; the one used longest ago, when the sessions were full, ends. */
    readonly startSession: (
      name: string | undefined,
    ) => Effect.Effect<{ key: string; id: string; ended?: string }>;
    /** The session a request's key names, used now; none Matter doesn't have. */
    readonly sessionOf: (key: string) => Effect.Effect<OutsideSession | undefined>;
    /** The client left: its key opens nothing any more. Its public ID, if it had one. */
    readonly endSession: (key: string) => Effect.Effect<string | undefined>;
  }
>()("@matter/EndpointAccess") {
  static readonly layer: Layer.Layer<EndpointAccess, never, Home> = Layer.effect(
    EndpointAccess,
    Effect.gen(function* () {
      const { path: home } = yield* Home;
      const homeFiles = Option.getOrUndefined(yield* Effect.serviceOption(HomeFiles));
      const agentToken = randomBytes(32).toString("hex");
      // Who each token says calls, and each quark agent's token, changed
      // together: a token is a caller exactly while its agent holds it.
      const tokens = yield* Ref.make<Tokens>({
        callers: new Map([[`Bearer ${agentToken}`, "matter"]]),
        agents: new Map(),
      });
      const sessions = yield* Ref.make<Sessions>({ byKey: new Map(), names: new Map() });
      const routes = yield* Ref.make<Routes | undefined>(undefined);
      const serve = yield* FiberSet.makeRuntime<never>();

      /** One request, from its token to its answer. */
      const handle = (server: Server, request: IncomingMessage, response: ServerResponse) =>
        Effect.gen(function* () {
          const address = server.address();
          const expectedHost =
            typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
          const authorization = request.headers.authorization ?? "";
          const bearer = (yield* Ref.get(tokens)).callers.get(authorization);
          if (
            request.headers.host !== expectedHost ||
            request.headers.origin ||
            bearer === undefined
          ) {
            response.writeHead(403).end("Forbidden");
            return;
          }
          const attached = yield* Ref.get(routes);
          if (attached) return yield* attached({ request, response, bearer, authorization });
          const message = yield* messageOf(request);
          answerUnserved(
            response,
            message,
            new MatterStarting(),
            "Matter is starting; try again shortly",
          );
        });

      // Node's callback is this endpoint's edge: each request a fiber of its
      // own, ended when its client leaves.
      const server = createServer((request, response) => {
        const fiber = serve(handle(server, request, response));
        response.once("close", () => void serve(Fiber.interrupt(fiber)));
      });
      server.requestTimeout = 35_000;
      server.headersTimeout = 10_000;

      const listening = Effect.gen(function* () {
        yield* Effect.tryPromise({
          try: () => mkdir(home, { recursive: true, mode: 0o700 }),
          catch: (cause) => new EndpointUnavailable({ cause }),
        });
        const token = yield* endpointToken(home);
        yield* Ref.update(tokens, (now) => ({
          ...now,
          callers: new Map(now.callers).set(`Bearer ${token}`, "outside"),
        }));
        const port = yield* endpointPort(home);
        // Outside agents reach the address through `matter mcp`, which
        // reads it afresh, so a port another program took meanwhile is simply replaced.
        yield* Effect.acquireRelease(
          listen(server, port).pipe(
            Effect.catchIf(
              (error) => port !== 0 && error.code === "EADDRINUSE",
              () => listen(server, 0),
            ),
          ),
          () => close(server),
        );
        const address = server.address();
        if (!address || typeof address === "string")
          return yield* Effect.die(new Error("MCP listener has no address"));
        const url = `http://127.0.0.1:${address.port}/mcp`;
        // Written whole, for what reads it while Matter starts: `matter-quark dev`.
        // Nothing finds a listener no file names: it serves no one, and closes.
        yield* saveEndpoint(home, { url }, homeFiles).pipe(Effect.onError(() => close(server)));
        return { url, token, agentToken };
      });
      // A listener that couldn't start is what every caller hears.
      const listened = yield* Effect.exit(
        listening.pipe(
          Effect.mapError((cause) =>
            cause instanceof EndpointUnavailable ? cause : new EndpointUnavailable({ cause }),
          ),
        ),
      );
      const address = Exit.isSuccess(listened)
        ? Effect.succeed<EndpointAddress>(listened.value)
        : Effect.failCause(listened.cause);

      return EndpointAccess.of({
        address,
        issue: (agent) => {
          const name = `${agent.installation}/${agent.key}`;
          const fresh = randomBytes(32).toString("hex");
          return Ref.modify(tokens, (now): [string, Tokens] => {
            const found = now.agents.get(name);
            if (found) return [found, now];
            const bearer = { installation: agent.installation, key: agent.key };
            return [
              fresh,
              {
                callers: new Map(now.callers).set(`Bearer ${fresh}`, bearer),
                agents: new Map(now.agents).set(name, fresh),
              },
            ];
          });
        },
        issueHelper: (helper, from) => {
          // Named under its parent's installation, so revoking that ends it too.
          const name = helperTokenName(helper);
          const fresh = randomBytes(32).toString("hex");
          const life =
            helper.parent.kind === "computer" ? randomBytes(8).toString("hex") : undefined;
          return Ref.modify(tokens, (now): [string, Tokens] => {
            const found = now.agents.get(name);
            if (found) return [found, now];
            const bearer: HelperBearer = {
              helper,
              ...(from === undefined ? {} : { from }),
              ...(life === undefined ? {} : { life }),
            };
            return [
              fresh,
              {
                callers: new Map(now.callers).set(`Bearer ${fresh}`, bearer),
                agents: new Map(now.agents).set(name, fresh),
              },
            ];
          });
        },
        revoke: (installation) =>
          Ref.update(tokens, (now) => {
            const gone = [...now.agents].filter(([name]) => name.startsWith(`${installation}/`));
            if (!gone.length) return now;
            const callers = new Map(now.callers);
            const agents = new Map(now.agents);
            for (const [name, issued] of gone) {
              agents.delete(name);
              callers.delete(`Bearer ${issued}`);
            }
            return { callers, agents };
          }),
        bearerOf: (authorization) =>
          Effect.map(Ref.get(tokens), (now) => now.callers.get(authorization)),
        // Once they close, as Matter quits, a request hears it is quitting.
        attach: (served) =>
          Effect.acquireRelease(Ref.set(routes, served), () => Ref.set(routes, quitting)),
        startSession: (name) =>
          Ref.modify(sessions, ({ byKey, names }) => {
            const key = randomBytes(32).toString("hex");
            const id = randomUUID();
            const keys = new Map(byKey).set(key, id);
            const named = name === undefined ? new Map(names) : new Map(names).set(id, name);
            const oldest = keys.size > SESSIONS_AT_MOST ? keys.keys().next().value : undefined;
            const ended = oldest === undefined ? undefined : keys.get(oldest);
            if (oldest !== undefined) keys.delete(oldest);
            if (ended !== undefined) named.delete(ended);
            return [
              { key, id, ...(ended === undefined ? {} : { ended }) },
              { byKey: keys, names: named },
            ];
          }),
        sessionOf: (key) =>
          Ref.modify(sessions, (now): [OutsideSession | undefined, Sessions] => {
            const id = now.byKey.get(key);
            if (id === undefined) return [undefined, now];
            // Used now: the last to be forgotten.
            const keys = new Map(now.byKey);
            keys.delete(key);
            keys.set(key, id);
            const name = now.names.get(id);
            return [
              { id, ...(name === undefined ? {} : { name }) },
              { ...now, byKey: keys },
            ];
          }),
        endSession: (key) =>
          Ref.modify(sessions, (now): [string | undefined, Sessions] => {
            const id = now.byKey.get(key);
            if (id === undefined) return [undefined, now];
            const keys = new Map(now.byKey);
            keys.delete(key);
            const names = new Map(now.names);
            names.delete(id);
            return [id, { byKey: keys, names }];
          }),
      });
    }),
  );
}

/** The server listening on `port` of this machine's own address. */
const listen = (server: Server, port: number) =>
  Effect.callback<void, NodeJS.ErrnoException>((resume) => {
    const failed = (error: NodeJS.ErrnoException) => resume(Effect.fail(error));
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed);
      resume(Effect.void);
    });
  });

/** Ends every request still served, then the listener. */
const close = (server: Server) =>
  Effect.callback<void>((resume) => {
    server.closeAllConnections();
    server.close(() => resume(Effect.void));
  });

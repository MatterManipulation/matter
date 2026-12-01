import { request } from "node:http";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Stream from "effect/Stream";
import { endpointCredentials } from "../../home/mcp.ts";
import { problemText } from "../errors.ts";
import { QUARK_INSTALL_MS } from "../quark-installs.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { errorOf, ReadFailed, recover } from "./effects.ts";

/** One POST of a JSON-RPC message to Matter's endpoint, answered when Matter
 * answers: node:http, because fetch gives up on headers after 300 s and an
 * install may take longer. Matter answers every request by its own deadline.
 * `signal` closes the request, which Matter takes as the call cancelled. */
export const postToMatter = (
  endpoint: { url: string; token: string },
  message: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) =>
  Effect.callback<{ status: number; text: string; session?: string }, ReadFailed>(
    (resume, interrupted) => {
      if (signal?.aborted) return resume(Effect.fail(new ReadFailed({ cause: signal.reason })));
      const fail = (cause: unknown) => resume(Effect.fail(new ReadFailed({ cause })));
      const outgoing = request(
        endpoint.url,
        {
          method: "POST",
          timeout: QUARK_INSTALL_MS + 10_000,
          headers: {
            ...headers,
            authorization: `Bearer ${endpoint.token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          const session = response.headers["mcp-session-id"];
          response.on("end", () =>
            resume(
              Effect.succeed({
                status: response.statusCode ?? 0,
                text: Buffer.concat(chunks).toString("utf8"),
                ...(typeof session === "string" ? { session } : {}),
              }),
            ),
          );
          response.on("error", fail);
        },
      );
      outgoing.on("timeout", () => outgoing.destroy(new Error("Matter took too long to answer")));
      outgoing.on("error", fail);
      const abort = () => outgoing.destroy(signal?.reason);
      const interrupt = () => outgoing.destroy(interrupted.reason);
      signal?.addEventListener("abort", abort, { once: true });
      interrupted.addEventListener("abort", interrupt, { once: true });

      outgoing.end(jsonText(message));
      return Effect.sync(() => {
        signal?.removeEventListener("abort", abort);
        interrupted.removeEventListener("abort", interrupt);
      });
    },
  );

/** The stream Matter tells a session on unasked (MCP's `GET`), open once
 * Matter answers it: each message's JSON goes to `heard` as it comes, until
 * Matter or `signal` ends it. False when Matter keeps no stream for it. */
const openStream = (
  endpoint: { url: string; token: string },
  headers: Record<string, string>,
  signal: AbortSignal,
  heard: (data: string) => void,
) =>
  Effect.callback<boolean, ReadFailed>((resume) => {
    const outgoing = request(
      endpoint.url,
      {
        method: "GET",
        headers: {
          ...headers,
          authorization: `Bearer ${endpoint.token}`,
          accept: "text/event-stream",
        },
      },
      (response) => {
        response.on("error", () => {});
        if (response.statusCode !== 200) {
          response.resume();
          resume(Effect.succeed(false));
          return;
        }
        resume(Effect.succeed(true));
        // Server-sent events: one per blank line, its data on `data:` lines.
        let unread = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          unread += chunk;
          for (let end = unread.indexOf("\n\n"); end >= 0; end = unread.indexOf("\n\n")) {
            const data = unread
              .slice(0, end)
              .split("\n")
              .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trimStart()] : []))
              .join("\n");
            unread = unread.slice(end + 2);
            if (data) heard(data);
          }
        });
      },
    );
    outgoing.on("error", (cause) => resume(Effect.fail(new ReadFailed({ cause }))));
    if (signal.aborted) outgoing.destroy();
    else signal.addEventListener("abort", () => outgoing.destroy(), { once: true });
    outgoing.end();
  });

type Message = {
  id?: string | number | null;
  method?: string;
  params?: { requestId?: string | number };
};

/**
 * `matter mcp`: Matter's endpoint over stdio, for a client that starts
 * a command instead of keeping an address. Every message goes to the address
 * and token `home` records as it is sent (or its conversation’s environment
 * supplies), so the client reaches a Matter
 * started again on another port, or with a new token, without being told.
 * Messages are newline-delimited JSON-RPC, one per line, as MCP's stdio
 * transport sends them; a request Matter can't take is answered with a
 * JSON-RPC error, so the client never waits on a line that went nowhere.
 * Matter's endpoint gives the client a session as it connects, which every
 * message after carries: a Matter that started again has forgotten it, so the
 * relay connects again as the client first did and sends the message once
 * more, as the endpoint never ran it. A client's cancellation closes the
 * request it names, as the endpoint hears a cancel, and the client leaving
 * (its end of stdin, or `left`) closes every request still open, ends its
 * session and writes out what it answered, taking `ENDING_MS` at most.
 */
export const relay = Effect.fn("relay")(function* (
  home: string,
  input: Readable,
  output: Writable,
  log: Writable,
  left?: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
) {
  /** The protocol version the client and Matter agreed on, which Matter's
   * transport reads from every request after the first. */
  let version: string | undefined;
  /** The client's own `initialize`, sent again to a Matter that forgot the
   * session, and the session Matter gave. */
  let hello: Message | undefined;
  let session: string | undefined;
  const headers = () => ({
    ...(version ? { "mcp-protocol-version": version } : {}),
    ...(session ? { "mcp-session-id": session } : {}),
  });
  /** The stream of the session now, on which Matter says the tools moved:
   * each message goes to the client as Matter sent it. One at a time, opened
   * with each session before the client hears it is connected. */
  let listening: AbortController | undefined;
  const listen = (endpoint: { url: string; token: string }) =>
    Effect.suspend(() => {
      listening?.abort();
      const stop = new AbortController();
      listening = stop;
      return openStream(endpoint, headers(), stop.signal, (data) => {
        try {
          write(parseJson(data));
        } catch {
          log.write("Matter sent a message that isn't JSON\n");
        }
      });
    }).pipe(Effect.ignore);
  /** Connects again as the client did, for a Matter that forgot its session:
   * its answer is the relay's own, never the client's. One at a time, for
   * every message that met the forgotten session. */
  const owner = yield* Effect.scope;
  let reconnecting: Deferred.Deferred<boolean, ReadFailed> | undefined;
  const reconnect = (endpoint: { url: string; token: string }, forgotten: string | undefined) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        if (session !== forgotten) return Effect.succeed(true);
        if (reconnecting) return restore(Deferred.await(reconnecting));
        const pending = Deferred.makeUnsafe<boolean, ReadFailed>();
        reconnecting = pending;
        const opening = Effect.gen(function* () {
          session = undefined;
          const again = yield* postToMatter(endpoint, hello ?? RELAY_HELLO, headers());
          if (again.status !== 200 || !again.session) return false;
          session = again.session;
          yield* postToMatter(
            endpoint,
            { jsonrpc: "2.0", method: "notifications/initialized" },
            headers(),
          );
          yield* listen(endpoint);
          // A Matter that forgot the session may list other tools: the client
          // lists them again, since its new stream tells only what moves from now.
          if (forgotten !== undefined) write(LIST_CHANGED);
          return true;
        });
        // A failed handshake is shared too: queued requests don't each retry it.
        return Effect.gen(function* () {
          yield* restore(opening).pipe(
            Effect.onExit((exit) =>
              Effect.sync(() => {
                reconnecting = undefined;
                Deferred.doneUnsafe(pending, exit);
              }),
            ),
            Effect.ignoreCause,
            Effect.forkIn(owner),
          );
          return yield* restore(Deferred.await(pending));
        });
      }),
    );
  const write = (message: unknown) => output.write(`${jsonText(message)}\n`);
  const fail = (id: Message["id"], message: string) =>
    write({ jsonrpc: "2.0", id, error: { code: -32000, message } });
  /** The requests sent and not yet answered, by their JSON-RPC ID. */
  const open = new Map<string, AbortController>();

  const forward = Effect.fn("forwardMcpLine")(function* (line: string) {
    let message: Message;
    try {
      message = parseJson(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (Array.isArray(message) || message === null || typeof message !== "object") {
      write({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Send one JSON-RPC message per line" },
      });
      return;
    }
    if (message.method === "notifications/cancelled") {
      open.get(jsonText(message.params?.requestId))?.abort(new Error("Cancelled"));
      return;
    }
    // A notification, or the client's answer to Matter, wants no reply.
    const id = message.method !== undefined && "id" in message ? message.id : undefined;
    const cancel = new AbortController();

    if (id !== undefined) open.set(jsonText(id), cancel);
    yield* Effect.gen(function* () {
      const endpoint = yield* bridgeCredentials(home, env);
      if (!endpoint) throw new NotRunning(home);
      const send = () =>
        postToMatter(endpoint, message, headers(), cancel.signal).pipe(
          Effect.catch(({ cause }) =>
            Effect.die(
              (cause as NodeJS.ErrnoException).code === "ECONNREFUSED"
                ? new NotRunning(home)
                : cause,
            ),
          ),
        );
      if (message.method === "initialize") {
        hello = message;
        session = undefined;
      }
      // Every message but a hello goes in a session: one the client never began, the relay begins.
      if (message.method !== "initialize" && session === undefined)
        yield* reconnect(endpoint, undefined).pipe(recover(() => Effect.succeed(false)));
      const sentWith = session;
      let answered = yield* send();
      // Matter forgot the session, so nothing of the message ran: once more, connected again.
      if (
        answered.status === 404 &&
        (yield* reconnect(endpoint, sentWith).pipe(recover(() => Effect.succeed(false))))
      )
        answered = yield* send();
      const { status, text } = answered;
      if (status === 202) return;
      if (status !== 200) throw new Error(`Matter answered ${status}: ${text}`);

      const reply = parseJson(text) as { result?: { protocolVersion?: unknown } };
      if (message.method === "initialize") {
        if (typeof reply.result?.protocolVersion === "string")
          version = reply.result.protocolVersion;
        if (answered.session) session = answered.session;
        if (session) yield* listen(endpoint);
      }
      write(reply);
    }).pipe(
      recover((cause) =>
        Effect.sync(() => {
          if (cancel.signal.aborted) return;
          const error = errorOf(cause);
          if (id === undefined) log.write(`${problemText(error)}\n`);
          else fail(id, problemText(error));
        }),
      ),

      Effect.ensuring(
        Effect.sync(() => {
          if (id !== undefined) open.delete(jsonText(id));
        }),
      ),
    );
  });

  const pending = yield* FiberSet.make<void>();
  const lines = yield* Effect.acquireRelease(
    Effect.sync(() =>
      createInterface({
        input,
        crlfDelay: Number.POSITIVE_INFINITY,
        ...(left ? { signal: left } : {}),
      }),
    ),
    (lines) => Effect.sync(() => lines.close()),
  );
  yield* Stream.fromAsyncIterable(lines, (cause) => new ReadFailed({ cause })).pipe(
    Stream.runForEach((line) =>
      line.trim() ? FiberSet.run(pending, forward(line)).pipe(Effect.asVoid) : Effect.void,
    ),
  );
  for (const request of open.values()) request.abort(new Error("The client left"));
  listening?.abort();
  // A session may be opening in one of the requests still under way.
  const ending = FiberSet.awaitEmpty(pending).pipe(
    Effect.andThen(Effect.suspend(() => (session ? endSession(home, session, env) : Effect.void))),
    Effect.ignoreCause,
  );
  const written = Effect.callback<void>((resume) => {
    output.write("", () => resume(Effect.void));
  });
  yield* Effect.all([ending, written], { concurrency: 2 }).pipe(Effect.timeoutOption(ENDING_MS));
}, Effect.scoped);

/** How long the bridge spends ending once its client left: a client that
 * stops it may wait no longer (Claude Code kills it half a second after
 * asking). A Matter that doesn't answer by then keeps the session, and a
 * client that doesn't read by then loses the rest of an answer. */
const ENDING_MS = 1_000;

/**
 * `matter mcp` on this process's stdio. The client leaves by ending
 * stdin, or by stopping the process with SIGINT, SIGTERM or SIGHUP, which end
 * its session as stdin's end does instead of killing the bridge outright.
 * Once that is done, or `ENDING_MS` passed, the process exits, whatever it
 * still waits on. A bridge killed outright (SIGKILL, or a kill on Windows,
 * where clients end stdin instead) leaves its session open.
 */
export const bridge = Effect.fn("bridge")(function* (home: string) {
  const left = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => left.abort());
  yield* relay(home, process.stdin, process.stdout, process.stderr, left.signal);
  process.exit();
});

/** A session of `matter-quark`'s own at Matter's endpoint, for a command that
 * calls Matter's tools itself (`dev`'s installs): Matter serves no outside
 * client without one. End it with `endSession`. */
export const beginSession = Effect.fn("beginSession")(function* (endpoint: {
  url: string;
  token: string;
}) {
  const hello = yield* postToMatter(endpoint, RELAY_HELLO);
  if (hello.status !== 200 || !hello.session)
    throw new Error(`Matter answered ${hello.status}: ${hello.text}`);
  yield* postToMatter(
    endpoint,
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { "mcp-session-id": hello.session },
  );
  return hello.session;
});

/** MCP's notification that a server's tools moved. */
const LIST_CHANGED = { jsonrpc: "2.0", method: "notifications/tools/list_changed" };

/** The relay's own hello, for a client that sends a message before its own:
 * Matter serves no outside client without a session. */
const RELAY_HELLO = {
  jsonrpc: "2.0",
  id: "matter-mcp",
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "matter mcp", version: "1" },
  },
};

/** Tells Matter the client of `session` left. */
export const endSession = Effect.fn("endSession")(function* (
  home: string,
  session: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const endpoint = yield* bridgeCredentials(home, env);
  if (!endpoint) return;
  yield* Effect.callback<void, ReadFailed>((resume) => {
    const reject = (cause: unknown) => resume(Effect.fail(new ReadFailed({ cause })));
    const resolve = () => resume(Effect.void);
    const outgoing = request(
      endpoint.url,
      {
        method: "DELETE",
        timeout: 5_000,
        headers: { authorization: `Bearer ${endpoint.token}`, "mcp-session-id": session },
      },
      (response) => {
        response.resume();
        response.on("end", resolve);
      },
    );
    outgoing.on("timeout", () => outgoing.destroy(new Error("Matter took too long to answer")));
    outgoing.on("error", reject);
    outgoing.end();
    return Effect.sync(() => outgoing.destroy());
  });
});

class NotRunning extends Error {
  constructor(home: string) {
    super(`Matter isn't running on ${home}. Open Matter, then try again.`);
  }
}

/** Only Matter gives an internal agent these per-conversation credentials.
 * Outside agents never receive them: they read the home endpoint and token. */
const bridgeCredentials = Effect.fn("bridgeCredentials")(function* (
  home: string,
  env: NodeJS.ProcessEnv,
) {
  const url = env.MATTER_MCP_URL;
  const token = env.MATTER_MCP_TOKEN;
  if (url === undefined && token === undefined) return yield* endpointCredentials(home);
  if (!url || !token) throw new Error("Matter's session endpoint needs both its URL and token");
  return { url, token };
});

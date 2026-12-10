import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import {
  Agent as HttpAgent,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { pipeline, Readable } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { WebSocket } from "@effect/platform-node/NodeWS";
import { hostKind, hostStanding } from "./own-network.ts";

/** Another computer's address is outside the person's own network: nothing
 * is asked of it. */
export class OutsideNetwork extends Error {
  constructor(readonly hostname: string) {
    super(`${hostname} isn't in the person's own network`);
    this.name = "OutsideNetwork";
  }
}

/** A name that resolved to no address, failed as a lookup that found none. */
const noAddress = (hostname: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${hostname} resolved to no address`), { code: "ENOTFOUND" });

/** How a name is resolved: Node's own lookup, as a connection asks it. */
type Resolve = (
  hostname: string,
  options: { all: true; family?: number },
  done: (error: NodeJS.ErrnoException | null, addresses: readonly LookupAddress[]) => void,
) => void;
const resolveAll: Resolve = (hostname, options, done) => dnsLookup(hostname, options, done);

/**
 * The lookup a connection to another computer makes: its name resolved by
 * `resolve`, and refused (`OutsideNetwork`) where the name and what it
 * resolves to are outside the person's own network (`hostStanding`), so a
 * name that points outside, now or since it was added, is never connected
 * to. One that resolves to no address fails as no answer: not reachable,
 * never outside (Tailscale off, say).
 */
export const ownLookup =
  (resolve: Resolve = resolveAll): LookupFunction =>
  (hostname, options, done) =>
    resolve(
      hostname,
      { all: true, ...(options.family ? { family: Number(options.family) } : {}) },
      (error, addresses) => {
        const reply = done as (
          error: NodeJS.ErrnoException | null,
          address: string | readonly LookupAddress[],
          family?: number,
        ) => void;
        if (error) return reply(error, []);
        const standing = hostStanding(
          hostname,
          addresses.map(({ address }) => address),
        );
        if (standing === "outside") return reply(new OutsideNetwork(hostname), []);
        // Resolved to nothing: not reachable, as a name not found is.
        const [first] = addresses;
        if (!first) return reply(noAddress(hostname), []);
        if (options.all) return reply(null, addresses);
        return reply(null, first.address, first.family);
      },
    );
const lookup = ownLookup();
/** The connections to other computers: agents of their own, made with no
 * `proxyEnv`, so no proxy the environment names (`NODE_USE_ENV_PROXY`
 * with `HTTP_PROXY`, which Node's global agents take) stands between:
 * a proxy would resolve the computer's name itself, past the rule. */
/** Idle pooled sockets close well before Tailscale Serve's 90 s idle timeout,
 * so kept connections aren't reused after Serve drops them. */
const AGENT_IDLE_MS = 60_000;
const direct = {
  http: new HttpAgent({ keepAlive: true, timeout: AGENT_IDLE_MS }),
  https: new HttpsAgent({ keepAlive: true, timeout: AGENT_IDLE_MS }),
};
/** The same, keeping nothing: each request on a connection of its own. */
const once = { http: new HttpAgent(), https: new HttpsAgent() };

/** What a forwarded request carries of the page's: the span it asks and what
 * it already holds. `Accept-Encoding` is never forwarded from `app://` (Electron
 * hands its scheme's bytes to the page without decoding them); cross-computer
 * forwards negotiate compression over the wire and decode before answering. */
const PASSED = [
  "range",
  "if-range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
];
/** What the listener's HTTP adds to an answer, which the route never said,
 * and a cookie the answering server sets, which is never the page's. */
const UNFORWARDED = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "date",
  "set-cookie",
]);

/** Where a request is asked: `url`, with `host` as its `Host` (and the name
 * its TLS is checked for) when that isn't `url`'s own, and `headers`, which
 * say whose it is. */
export interface Target {
  readonly url: URL;
  readonly host?: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** A URL's hostname as an address is written bare: out of the brackets an
 * IPv6 address takes in a URL. */
const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "");

/** Where `target` is dialled: its URL's host, an IPv6 address bare, so Node
 * connects to it as the address it is; and the name its TLS is checked for
 * where `target` names a host of its own. An address is never a server name:
 * TLS then checks the address dialled. */
export const dialOf = ({ url, host }: Target): { host: string; servername?: string } => {
  const named = host && url.protocol === "https:" ? bare(new URL(`https://${host}`).hostname) : "";
  return { host: bare(url.hostname), ...(named && !isIP(named) ? { servername: named } : {}) };
};

/** `target` asked over HTTP or HTTPS, as its URL says: the caller ends it,
 * with a body or none. On a connection kept from an earlier request where
 * one is free, or on one of its own with `fresh`. Only inside the person's
 * own network: an address outside it, written or resolved, is refused (`OutsideNetwork`) before
 * anything is sent: thrown here for a host outside by its text alone, and
 * as the request's error for a name under `ts.net` that resolves outside,
 * which Node's lookup checks (`ownLookup`). */
export const asked = (
  target: Target,
  method: string,
  headers: Record<string, string>,
  answered: (response: IncomingMessage) => void,
  signal?: AbortSignal,
  fresh = false,
) => {
  const { url, host } = target;
  // Read first, by the host alone: another name never reaches a lookup, and
  // an address written out is never looked up at all.
  const named = bare(url.hostname);
  if (hostKind(named) === "outside") throw new OutsideNetwork(named);
  const options: RequestOptions & { servername?: string } = {
    ...dialOf(target),
    lookup,
    port: url.port,
    method,
    path: `${url.pathname}${url.search}`,
    headers: { ...headers, ...target.headers, ...(host ? { host } : {}) },
    ...(signal ? { signal } : {}),
  };
  const agents = fresh ? once : direct;
  return url.protocol === "https:"
    ? httpsRequest({ ...options, agent: agents.https }, answered)
    : httpRequest({ ...options, agent: agents.http }, answered);
};

/** How long a WebSocket's handshake with another computer may take. */
const HANDSHAKE_MS = 10_000;

/** A WebSocket to `target`, under the rule `asked` keeps: refused
 * (`OutsideNetwork`) here for a host outside by its text alone, and in the
 * connection's own lookup for a name under `ts.net` that resolves outside.
 * `ws` dials it itself, with no proxy between and no redirect followed. */
export const upgraded = (target: Target): WebSocket => {
  const { url, host } = target;
  const named = bare(url.hostname);
  if (hostKind(named) === "outside") throw new OutsideNetwork(named);
  const address = new URL(url);
  address.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const { servername } = dialOf(target);
  return new WebSocket(address, {
    lookup,
    headers: { ...target.headers, ...(host ? { host } : {}) },
    ...(servername ? { servername } : {}),
    perMessageDeflate: false,
    handshakeTimeout: HANDSHAKE_MS,
  });
};

/** Node's codes for a kept connection the other side closed before reading
 * the next request (Tailscale Serve's 90s idle timeout, or peer restart). */
const REUSED_CLOSED: ReadonlySet<string | undefined> = new Set([
  "ECONNRESET",
  "EPIPE",
  "ERR_SOCKET_CLOSED",
]);

/** How long a forwarded `GET`/`HEAD` request may sit with no response headers
 * before it is given up as unreachable (prevents blackholed pooled sockets from
 * hanging indefinitely after sleep or a network switch). */
const FORWARD_HEADER_MS = 30_000;

const decompressor = (encoding: string | null) =>
  encoding === "br" ? createBrotliDecompress() : encoding === "gzip" ? createGunzip() : undefined;

/** `request` asked of `target`, with the span it asks and what it already
 * holds, and the answer streamed back as it comes, its status and type as
 * they were. With `compress`, whole `GET` requests ask the peer for `br`/`gzip`
 * over the wire and decode the body back to plain bytes before returning (so
 * Electron's `app://` scheme receives uncompressed bytes while Tailscale carries
 * compressed payloads). When a kept connection was closed unseen before any
 * response began (idempotent `GET`/`HEAD`), tries once more on a fresh
 * connection. When `target` can't be reached, or is outside the person's own
 * network, a plain 502: no queue. */
export const forwarded = (
  request: Request,
  target: Target,
  { compress = false }: { readonly compress?: boolean } = {},
) =>
  new Promise<Response>((answer) => {
    const headers: Record<string, string> = {};
    for (const name of PASSED) {
      const value = request.headers.get(name);
      if (value !== null) headers[name] = value;
    }
    if (compress && request.method === "GET" && !("range" in headers)) {
      headers["accept-encoding"] = "br, gzip";
    }
    let settled = false;
    const done = (response: Response) => {
      if (settled) return;
      settled = true;
      answer(response);
    };
    const away = () => done(new Response(null, { status: 502 }));
    const idempotent = request.method === "GET" || request.method === "HEAD";
    const send = (fresh: boolean) => {
      let answering = false;
      let sent: ReturnType<typeof asked>;
      try {
        sent = asked(
          target,
          request.method,
          headers,
          (response) => {
            answering = true;
            sent.setTimeout(0);
            const back = new Headers();
            const raw = response.rawHeaders;
            for (let at = 0; at < raw.length; at += 2) {
              const [name = "", value = ""] = [raw[at], raw[at + 1]];
              if (!UNFORWARDED.has(name.toLowerCase())) back.append(name, value);
            }
            const status = response.statusCode ?? 502;
            const bodiless = status === 204 || status === 304 || request.method === "HEAD";
            if (bodiless) response.resume();
            const decode =
              compress && !bodiless
                ? decompressor(back.get("content-encoding")?.toLowerCase() ?? null)
                : undefined;
            if (decode) {
              back.delete("content-encoding");
              back.delete("content-length");
            }
            const stream = bodiless
              ? null
              : decode
                ? (Readable.toWeb(
                    pipeline(response, decode, () => {}),
                  ) as ReadableStream<Uint8Array>)
                : (Readable.toWeb(response) as ReadableStream<Uint8Array>);
            done(
              new Response(stream, {
                status,
                headers: back,
              }),
            );
          },
          request.signal,
          fresh,
        );
      } catch {
        // Outside the person's own network: asked of nobody.
        return away();
      }
      sent.setTimeout(FORWARD_HEADER_MS, () => sent.destroy());
      sent.on("error", (error: NodeJS.ErrnoException) => {
        if (
          !answering &&
          !fresh &&
          idempotent &&
          sent.reusedSocket &&
          REUSED_CLOSED.has(error.code) &&
          !request.signal.aborted
        ) {
          send(true);
          return;
        }
        away();
      });
      sent.end();
    };
    send(false);
  });

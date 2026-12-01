import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Redacted from "effect/Redacted";
import { forwarded } from "../contract/forwarded.ts";
import {
  APP_ORIGINS,
  isPageFile,
  ORIGINS,
  pageFile,
  type ServedOrigin,
} from "../contract/page-files.ts";

/** Where the server answers what the page loads: its listener at
 * 127.0.0.1, and the start-up secret it answers to. */
export interface ServerRoutes {
  readonly port: number;
  readonly secret: Redacted.Redacted<string>;
}

const notFound = () => new Response("Not found", { status: 404 });

/** Who may load over `app://`: Matter's page, by the origin Electron sets on
 * its request, which a page can't feign and Electron's typing leaves out, and,
 * on Matter's own origin, the browser's own load of the page, which carries
 * none. Electron's own schemes check no CORS. */
const schemeAdmits = (request: Request, origin: ServedOrigin) => {
  const initiator = (request as Request & { initiatorOrigin?: string }).initiatorOrigin;
  return initiator === APP_ORIGINS.matter || (initiator === undefined && origin === "matter");
};

/** `request`, which came to `origin`, asked of the server's routes with the
 * start-up secret (`forwarded`). */
const toServer = (request: Request, origin: ServedOrigin, server: ServerRoutes) => {
  const url = new URL(request.url);
  return forwarded(request, {
    // Matter's one origin, by path (`listenedRoutes`).
    url: new URL(
      `${origin === "matter" ? "" : `/${origin}`}${url.pathname}${url.search}`,
      `http://127.0.0.1:${server.port}`,
    ),
    headers: { authorization: `Bearer ${Redacted.value(server.secret)}` },
  });
};

/**
 * The shell's `app://` handler, which holds nothing of the server's: the
 * page's own files it reads from `uiRoot` itself, under the page's policy,
 * as T3 Code's released shell does; anything else (a package's file, an
 * attachment's copy, a file from the disk, an app's document) it forwards
 * to `server`. Who may load over `app://` is asked first, before anything
 * is read or forwarded.
 */
export const appScheme = (uiRoot: string, server: ServerRoutes) =>
  Effect.map(FiberSet.makeRuntimePromise<never>(), (run) => (request: Request) => {
    const url = new URL(request.url);
    const origin = ORIGINS.find((name) => name === url.host);
    if (!origin || !schemeAdmits(request, origin)) return Promise.resolve(notFound());
    // Never compressed: Electron hands its own scheme's body to the page as
    // it comes, encoded or not, and its loads ask for no encoding.
    const asked = { held: request.headers.get("if-none-match"), encodings: null };
    if (origin === "matter" && isPageFile(url))
      return run(
        Effect.map(pageFile(uiRoot, url, APP_ORIGINS, asked), (file) => file ?? notFound()),
      );
    return toServer(request, origin, server);
  });

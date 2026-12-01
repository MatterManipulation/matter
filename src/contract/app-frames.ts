// What a frame in Matter's page may load under an app's document: the rule
// both sides read, the server as it serves a document and the shell as
// Electron asks in its own turn (`will-frame-navigate`), from the frames the
// server allowed it before it gave the page the document.

/** Where an app's document is served to the frame Matter's page holds it in. */
const APP_HOST = "mcp-apps";

/** Where a frame loads document `token`, with `apps` where the page's start
 * says app documents are served (`Served`, `start.ts`). */
export const appDocumentUrl = (apps: string, token: string) => `${apps}/${token}`;

/** The port a URL of each scheme an origin may name leaves unsaid. */
const DEFAULT_PORT: Record<string, string> = { http: "80", https: "443", ws: "80", wss: "443" };

/** Whether `raw` is of `declared`, an origin a resource declared, as its
 * content policy matches one: the same scheme, the same host or, after `*.`,
 * one under it, and the same port, the scheme's own where it names none. */
function ofOrigin(declared: string, raw: string): boolean {
  const [, scheme = "", wild, host = "", port] =
    /^([a-z]+):\/\/(\*\.)?([^:/]+)(?::(\d+))?$/.exec(declared) ?? [];
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!host || url.protocol !== `${scheme}:`) return false;
  if (wild ? !url.hostname.endsWith(`.${host}`) : url.hostname !== host) return false;
  return url.port === (port === undefined || port === DEFAULT_PORT[scheme] ? "" : port);
}

/** The token a document's path names, at whatever origin, and nothing else:
 * no query or fragment. */
export const tokenAt = (url: URL): string | undefined =>
  url.search || url.hash ? undefined : /^\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];

/** The token of an app document's address in the app, and nothing else: no
 * query, fragment or credentials. */
function tokenOf(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "app:" && url.host === APP_HOST ? tokenAt(url) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a frame in Matter's page, under `parents` (their addresses,
 * nearest first), may load `raw`, with `frames` each open document's
 * declared frame origins by its token. One under an app's document, however
 * deep, loads only from an origin that document declared for its frames, as
 * its policy says, and nothing once it closed; Matter's own frames load the
 * address of an open document, and only that. */
export function mayLoad(
  frames: ReadonlyMap<string, readonly string[]>,
  raw: string,
  parents: readonly string[],
): boolean {
  for (const parent of parents) {
    const owner = tokenOf(parent);
    if (owner === undefined) continue;
    return (frames.get(owner) ?? []).some((declared) => ofOrigin(declared, raw));
  }
  const token = tokenOf(raw);
  return token !== undefined && frames.has(token);
}

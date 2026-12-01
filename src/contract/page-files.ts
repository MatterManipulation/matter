import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { COMPUTERS_SEGMENT, type ComputerPage } from "./computer-paths.ts";
import { type Asked, keptAnswer } from "./kept-file.ts";
import { keptFile, servedFile, vendorPath } from "./served-file.ts";

/** The three origins Matter serves, kept apart so a frame of one reads
 * nothing of another: Matter's page (`matter`), files from the disk
 * (`files`), and MCP Apps' documents (`mcp-apps`). */
export type ServedOrigin = "matter" | "files" | "mcp-apps";
export const ORIGINS: readonly ServedOrigin[] = ["matter", "files", "mcp-apps"];

/** Where each origin is reached, as a browser writes an origin. */
export type Origins = Readonly<Record<ServedOrigin, string>>;

/** The app's own scheme: `app://<origin>`. */
export const APP_ORIGINS: Origins = {
  matter: "app://matter",
  files: "app://files",
  "mcp-apps": "app://mcp-apps",
};

/** The origins a browser's page has at `origin`: all three are its own,
 * by path, each a prefix, as a policy names one, with its slash. */
export const originsAt = (origin: string): Origins => ({
  matter: origin,
  files: `${origin}/files/`,
  "mcp-apps": `${origin}/mcp-apps/`,
});

/** The origins Matter's page in the app loads computer `id`'s files and
 * app documents at: its own page's, and the other two under the computer's
 * segment, each a prefix with its slash. */
export const computerOrigins = (id: string): Origins => ({
  matter: APP_ORIGINS.matter,
  files: `${APP_ORIGINS.files}/${COMPUTERS_SEGMENT}/${id}/`,
  "mcp-apps": `${APP_ORIGINS["mcp-apps"]}/${COMPUTERS_SEGMENT}/${id}/`,
});

/** Whether a path on Matter's origin is one of the page's own files: any but
 * an attachment's copy, a package's file and what another computer serves
 * (`COMPUTERS_SEGMENT`), which the server holds or asks for. */
export const isPageFile = (url: URL): boolean => {
  const first = url.pathname.split("/")[1];
  return first !== "attachments" && first !== "quarks" && first !== COMPUTERS_SEGMENT;
};

/**
 * One of the page's own files in `uiRoot` (the page, its chunks, fonts and
 * vendored modules), or none: `index.html` under the page's policy, written
 * for `origins`. The page and its vendored modules keep their names across
 * an update or a rebuild, so the page asks for its files again each time it
 * loads, or a cached module outlives its code: `no-cache`, answered 304 when
 * it holds them.
 */
export const pageFile = Effect.fn("PageFiles.file")(function* (
  uiRoot: string,
  url: URL,
  origins: Origins,
  asked: Asked,
) {
  const path = pageFileAt(uiRoot, url);
  if (!path) return undefined;
  return path === join(uiRoot, "index.html")
    ? yield* pageDocument(path, origins, asked)
    : yield* keptFile(path, asked, "no-cache");
});

/** The file in `uiRoot` that `pageFile` answers `url` with, or none where
 * the path would leave it. */
const pageFileAt = (uiRoot: string, url: URL) =>
  servedFile(uiRoot, vendorPath(decodeURIComponent(url.pathname)));

/** What the page's import map says of the names it maps, each a module's
 * path or, ending in `/`, a prefix's. */
const decodeImportMap = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ imports: Schema.Record(Schema.String, Schema.String) })),
);

/** The page's one inline script: its import map. */
const importMapOf = (html: string) =>
  /<script type="importmap">([^<]*)<\/script>/.exec(html)?.[1] ?? "";
/** The page's first-paint script, inline in its head (`index.html`), if it
 * has one. */
const firstLookOf = (html: string) =>
  /<script id="matter-first-look"[^>]*>([^<]*)<\/script>/.exec(html)?.[1];

/** What `GET /computer/page` says of the page, less its build. */
export type PageListed = Omit<ComputerPage, "build">;

/** Reads a file's bytes: the disk's, or a test's that counts them. */
export type ReadBytes = (file: string) => Promise<Uint8Array>;

/**
 * The listing of the page's files in `uiRoot`, kept: each ask stats every
 * file in the folder, and while each one's path, size and modification time
 * are as they were, answers what it kept, reading nothing; the first ask
 * after any of them changed lists and reads the page again (`listPage`). Its
 * one owner is the listener's routes (`listenedRoutes`), which live as long
 * as the folder is served.
 */
export const pageListings = (
  uiRoot: string,
  read: ReadBytes = readFile,
): Effect.Effect<() => Effect.Effect<PageListed>> =>
  Effect.map(
    Ref.make<{ readonly stamp: string; readonly listed: PageListed } | undefined>(undefined),
    (kept) =>
      Effect.fn("PageFiles.listing")(function* () {
        const stamp = yield* Effect.promise(() => folderStamp(uiRoot));
        const held = yield* Ref.get(kept);
        if (held?.stamp === stamp) return held.listed;
        const listed = yield* listPage(uiRoot, read);
        yield* Ref.set(kept, { stamp, listed });
        return listed;
      }),
  );

/** Each file in `uiRoot` by its path, size and modification time, as one
 * hash: what changes when any file there is written, added or removed. */
const folderStamp = async (uiRoot: string) => {
  const entries = await readdir(uiRoot, { recursive: true, withFileTypes: true });
  const stated = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        return { file, stats: await stat(file, { bigint: true }) };
      }),
  );
  const stamp = createHash("sha256");
  for (const { file, stats } of stated.sort((a, b) => (a.file < b.file ? -1 : 1)))
    stamp.update(`${file}\0${stats.size}\0${stats.mtimeNs}\n`);
  return stamp.digest("base64url");
};

/**
 * Every one of the page's own files in `uiRoot`, each as the path the page
 * asks it by, sorted: `/` for its document, a module under one of its import
 * map's prefixes by its name there, with no `.js` (`vendorPath`), and any
 * other file by its own. Only a path `pageFile` answers with that very file
 * is listed, so the two can't drift. `page` is a fingerprint of their
 * content: each listed path with the bytes it is served with, in that order.
 * The same bytes give each file's size and SHA-256.
 */
const listPage = Effect.fn("PageFiles.listPage")(function* (uiRoot: string, read: ReadBytes) {
  const [entries, html] = yield* Effect.promise(() =>
    Promise.all([
      readdir(uiRoot, { recursive: true, withFileTypes: true }),
      read(join(uiRoot, "index.html")),
    ]),
  );
  const { imports } = yield* decodeImportMap(importMapOf(Buffer.from(html).toString("utf8"))).pipe(
    Effect.orDie,
  );
  const prefixed = Object.entries(imports)
    .filter(([name]) => name.endsWith("/"))
    .map(([, at]) => at);
  const listed = entries
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const file = join(entry.parentPath, entry.name);
      const own = `/${relative(uiRoot, file).split(sep).join("/")}`;
      const url = new URL("app://matter/");
      url.pathname =
        own === "/index.html"
          ? "/"
          : prefixed.some((at) => own.startsWith(at)) && own.endsWith(".js")
            ? own.slice(0, -".js".length)
            : own;
      return isPageFile(url) && pageFileAt(uiRoot, url) === file
        ? [{ path: url.pathname, file }]
        : [];
    })
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  // One file at a time: a real page is some 1,600 files, and opening them
  // together runs a process out of open files.
  const page = createHash("sha256");
  const { sizes, hashes } = yield* Effect.promise(async () => {
    const sizes: number[] = [];
    const hashes: string[] = [];
    for (const { path, file } of listed) {
      const bytes = path === "/" ? html : await read(file);
      page.update(`${path}\0${bytes.byteLength}\0`).update(bytes);
      sizes.push(bytes.byteLength);
      hashes.push(createHash("sha256").update(bytes).digest("base64url"));
    }
    return { sizes, hashes };
  });
  return { page: page.digest("base64url"), files: listed.map(({ path }) => path), sizes, hashes };
});

/** Matter's page under its policy, written for the origins it is served
 * with: its two inline scripts, the import map and the first paint's, are
 * each allowed by its hash, from the bytes sent. Its `matter-insets: css`
 * header tells Android's shell that the page reads `--matter-inset-*` in
 * CSS. Its tag is made from the bytes sent and the policy they are sent
 * under. */
const pageDocument = Effect.fn("PageFiles.document")(function* (
  path: string,
  origins: Origins,
  asked: Asked,
) {
  const html = yield* Effect.tryPromise(() => readFile(path)).pipe(
    Effect.orElseSucceed(() => undefined),
  );
  if (html === undefined) return undefined;
  const text = html.toString("utf8");
  const firstLook = firstLookOf(text);
  const policy = pagePolicy(
    origins,
    [importMapOf(text), ...(firstLook === undefined ? [] : [firstLook])].map((script) =>
      createHash("sha256").update(script).digest("base64"),
    ),
  );
  const digest = createHash("sha256").update(policy).update(html).digest("base64url");
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": policy,
    "cache-control": "no-cache",
    "matter-insets": "css",
  });
  return keptAnswer(asked, headers, html.byteLength, `W/"${digest}"`, Readable.from([html]));
});

/** The page's policy (`docs/architecture/trust.md`, The page's policy). */
const pagePolicy = ({ files, "mcp-apps": apps }: Origins, scriptHashes: readonly string[]) =>
  [
    "default-src 'self'",
    `script-src 'self' ${scriptHashes.map((hash) => `'sha256-${hash}'`).join(" ")} 'wasm-unsafe-eval'`,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${files} https: http:`,
    `media-src 'self' data: blob: ${files}`,
    `font-src 'self' data: ${files}`,
    `connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:* ${files}`,
    `frame-src ${files} ${apps}`,
    "object-src 'none'",
    "base-uri 'none'",
  ].join("; ");

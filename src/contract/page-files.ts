import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { pipeline, Readable } from "node:stream";
import * as Effect from "effect/Effect";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import {
  COMPUTERS_SEGMENT,
  type ComputerPage,
  PAGE_BUNDLE_HEADER_MAX_BYTES,
} from "./computer-paths.ts";
import { type Asked, compressor, encodingOf, keptAnswer } from "./kept-file.ts";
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
  // Bounded concurrency: a real page is over a thousand files, so opening all
  // at once risks hitting the open-file limit, while batches of 32 keep cold
  // disk reads fast without exhausting descriptors.
  const page = createHash("sha256");
  const { sizes, hashes } = yield* Effect.promise(async () => {
    const sizes: number[] = [];
    const hashes: string[] = [];
    const batchSize = 32;
    for (let start = 0; start < listed.length; start += batchSize) {
      const slice = listed.slice(start, start + batchSize);
      const readSlice = await Promise.all(
        slice.map(({ path, file }) => (path === "/" ? Promise.resolve(html) : read(file))),
      );
      for (let i = 0; i < slice.length; i++) {
        const entry = slice[i];
        const bytes = readSlice[i];
        if (!entry || !bytes) continue;
        page.update(`${entry.path}\0${bytes.byteLength}\0`).update(bytes);
        sizes.push(bytes.byteLength);
        hashes.push(createHash("sha256").update(bytes).digest("base64url"));
      }
    }
    return { sizes, hashes };
  });
  return { page: page.digest("base64url"), files: listed.map(({ path }) => path), sizes, hashes };
});

/** What a paired device asks of `POST /computer/page/bundle`. */
export interface PageBundleAsked {
  readonly page: string;
  readonly files: readonly string[];
}

/**
 * Streams a requested subset of the page's files in one framed response,
 * compressed as `encodings` asks (`br`, else `gzip`). Each frame is a
 * big-endian uint32 JSON header length, UTF-8 JSON `{ path, length, headers }`,
 * and `length` exact raw file bytes, in the requested order. Returns 409 when
 * the page fingerprint has moved on and 400 for an invalid or duplicate path.
 */
export const pageBundle = Effect.fn("PageFiles.bundle")(function* (
  uiRoot: string,
  origins: Origins,
  encodings: string | null,
  wanted: PageBundleAsked,
  listing: Effect.Effect<PageListed>,
  signal?: AbortSignal,
) {
  const listed = yield* listing;
  if (listed.page !== wanted.page) return new Response(null, { status: 409 });
  if (wanted.files.length === 0) return new Response(null, { status: 400 });
  const indexByPath = new Map<string, number>();
  for (let i = 0; i < listed.files.length; i++) {
    const path = listed.files[i];
    if (path !== undefined) indexByPath.set(path, i);
  }
  const seen = new Set<string>();
  const resolved: Array<{ readonly path: string; readonly file: string }> = [];
  let sizeHint = 0;
  for (const reqPath of wanted.files) {
    const index = indexByPath.get(reqPath);
    if (index === undefined || seen.has(reqPath)) return new Response(null, { status: 400 });
    seen.add(reqPath);
    const url = new URL("app://matter/");
    url.pathname = reqPath;
    const file = pageFileAt(uiRoot, url);
    if (!file) return new Response(null, { status: 400 });
    resolved.push({ path: reqPath, file });
    sizeHint += listed.sizes[index] ?? 0;
  }
  const raw = Readable.from(
    (async function* () {
      for (const { path: reqPath, file } of resolved) {
        if (signal?.aborted) return;
        let bytes: Buffer;
        let headers: Headers;
        if (reqPath === "/") {
          const doc = await pageDocumentPrepared(file, origins);
          if (!doc) throw new Error("Page document missing during bundle");
          bytes = doc.html;
          headers = doc.headers;
        } else {
          bytes = await readFile(file);
          headers = new Headers({ "cache-control": "no-cache" });
          const type = Option.getOrUndefined(Mime.getType(file));
          if (type) headers.set("content-type", type);
        }
        const meta = Buffer.from(
          JSON.stringify({
            path: reqPath,
            length: bytes.byteLength,
            headers: Object.fromEntries(headers.entries()),
          }),
          "utf8",
        );
        if (meta.byteLength > PAGE_BUNDLE_HEADER_MAX_BYTES) {
          throw new Error("Page bundle header exceeds limit");
        }
        const prefix = Buffer.allocUnsafe(4);
        prefix.writeUInt32BE(meta.byteLength, 0);
        yield prefix;
        yield meta;
        yield bytes;
      }
    })(),
  );
  if (signal) {
    const onAbort = () => raw.destroy();
    if (signal.aborted) {
      raw.destroy();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
      raw.once("close", () => signal.removeEventListener("abort", onAbort));
    }
  }
  const responseHeaders = new Headers({
    "content-type": "application/octet-stream",
    "cache-control": "no-store",
    vary: "accept-encoding",
  });
  const encoding = encodingOf(encodings);
  if (!encoding) {
    return new Response(Readable.toWeb(raw) as ReadableStream<Uint8Array>, {
      headers: responseHeaders,
    });
  }
  responseHeaders.set("content-encoding", encoding);
  const encoded = pipeline(raw, compressor(encoding, sizeHint), () => {});
  return new Response(Readable.toWeb(encoded) as ReadableStream<Uint8Array>, {
    headers: responseHeaders,
  });
});

/** Prepares `/` bytes, policy headers, and ETag tag once for both `pageDocument`
 * and `pageBundle` so both serve the exact same document policy and headers. */
const pageDocumentPrepared = async (
  path: string,
  origins: Origins,
): Promise<
  { readonly html: Buffer; readonly headers: Headers; readonly tag: string } | undefined
> => {
  let html: Buffer;
  try {
    html = await readFile(path);
  } catch {
    return undefined;
  }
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
  return { html, headers, tag: `W/"${digest}"` };
};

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
  const prepared = yield* Effect.promise(() => pageDocumentPrepared(path, origins));
  if (prepared === undefined) return undefined;
  return keptAnswer(
    asked,
    prepared.headers,
    prepared.html.byteLength,
    prepared.tag,
    Readable.from([prepared.html]),
  );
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

import { type FileHandle, open } from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import * as Effect from "effect/Effect";
import * as Mime from "effect/http/Mime";
import * as Option from "effect/Option";
import { byteRange } from "./byte-range.ts";
import { type Asked, holds, keptAnswer, weakTag } from "./kept-file.ts";

/** The file a request's path names inside `base`, or none when it would leave
 * it: through `..`, or, on Windows, to another drive, where the relative path
 * comes back absolute. An empty path is the folder's index.html. */
export function servedFile(
  base: string,
  pathname: string,
  paths: Pick<typeof path, "isAbsolute" | "relative" | "resolve"> = path,
): string | null {
  const file = paths.resolve(base, pathname.replace(/^\/+/, "") || "index.html");
  const inside = paths.relative(base, file);
  return !inside || inside.startsWith("..") || paths.isAbsolute(inside) ? null : file;
}

/** Prefix import maps preserve extensionless package subpaths; vendor builds
 * write JavaScript files. This applies only to Matter's own vendor URLs. */
export const vendorPath = (pathname: string): string =>
  pathname.startsWith("/vendor/") && !path.posix.extname(pathname) ? `${pathname}.js` : pathname;

/** A file opened and measured through one handle, which every byte of its
 * answer is read through. */
interface Opened {
  readonly handle: FileHandle;
  readonly size: bigint;
  readonly modifiedNs: bigint;
}

/** The file at `file`, opened; none when it isn't a file there or can't be
 * opened, which the caller answers 404. */
const openFile = (file: string): Effect.Effect<Opened | undefined> =>
  Effect.tryPromise(async () => {
    const handle = await open(file);
    try {
      const entry = await handle.stat({ bigint: true });
      if (entry.isFile()) return { handle, size: entry.size, modifiedNs: entry.mtimeNs };
    } catch {
      // Answered as a file that isn't there.
    }
    await handle.close();
    return undefined;
  }).pipe(Effect.orElseSucceed(() => undefined));

/** The type a file's name says, or none so the browser sniffs it as it
 * does a file of its own. */
const typed = (file: string) => {
  const headers = new Headers();
  const type = Option.getOrUndefined(Mime.getType(file));
  if (type) headers.set("content-type", type);
  return headers;
};

/** The one span `range` asks of `opened`, streamed from it (206) under
 * `headers` with its range and length said; none when it asks none of it,
 * several spans, or one past its end, which the whole file answers. */
const spanOf = (opened: Opened, range: string | null, headers: Headers) => {
  const size = Number(opened.size);
  const bytes = byteRange(range, size);
  if (!bytes) return undefined;
  headers.set("content-range", `bytes ${bytes.start}-${bytes.end}/${size}`);
  headers.set("content-length", String(bytes.end - bytes.start + 1));
  // The stream closes the handle when it ends or is dropped.
  const body = Readable.toWeb(opened.handle.createReadStream(bytes)) as ReadableStream<Uint8Array>;
  return new Response(body, { status: 206, headers });
};

/**
 * The file at `file` as a response, streamed from the disk: whole (200), or
 * the one span `range` asks (206), with the type its name says. None when
 * it can't be opened.
 */
export const fileResponse = Effect.fn("ServedFile.response")(function* (
  file: string,
  range: string | null,
) {
  const opened = yield* openFile(file);
  if (!opened) return undefined;
  const headers = typed(file);
  const part = spanOf(opened, range, headers);
  if (part) return part;
  headers.set("content-length", String(opened.size));
  const body = Readable.toWeb(opened.handle.createReadStream()) as ReadableStream<Uint8Array>;
  return new Response(body, { headers });
});

/** What a request asks of a file that answers spans: the span (`Range`)
 * of the copy it names (`If-Range`), or of whatever copy is there. */
export interface Spanned {
  readonly range: string | null;
  readonly ifRange: string | null;
}

export const spannedOf = (headers: Headers): Spanned => ({
  range: headers.get("range"),
  ifRange: headers.get("if-range"),
});

/**
 * A file the page keeps between loads (one of its own, or a package's), as
 * `keptAnswer` answers it: whole, validated by a tag from its size and
 * modified time, said to be kept as `cache` says, or with nothing said.
 * With `spanned`, it answers spans as `fileResponse` does, of the file as
 * it is: `If-Range` naming another copy, or a date, which it never says,
 * gets the whole file, and a copy the request holds the 304. None when it
 * can't be opened.
 */
export const keptFile = Effect.fn("ServedFile.kept")(function* (
  file: string,
  asked: Asked,
  cache: string | undefined,
  spanned?: Spanned,
) {
  const opened = yield* openFile(file);
  if (!opened) return undefined;
  const headers = typed(file);
  if (cache) headers.set("cache-control", cache);
  const tag = weakTag(opened.size, opened.modifiedNs);
  if (spanned) {
    headers.set("accept-ranges", "bytes");
    const current = spanned.ifRange === null || spanned.ifRange === tag;
    if (current && !holds(asked.held, tag)) {
      headers.set("etag", tag);
      const part = spanOf(opened, spanned.range, headers);
      if (part) return part;
    }
  }
  // The stream closes the handle when it ends or is dropped, a 304's too.
  return keptAnswer(asked, headers, Number(opened.size), tag, opened.handle.createReadStream());
});

// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/http.ts
import { pipeline, Readable } from "node:stream";
import * as Zlib from "node:zlib";

/** What a request says of a file the page keeps: the copy it holds
 * (`If-None-Match`) and the encodings it reads (`Accept-Encoding`). */
export interface Asked {
  readonly held: string | null;
  readonly encodings: string | null;
}

export const askedOf = (headers: Headers): Asked => ({
  held: headers.get("if-none-match"),
  encodings: headers.get("accept-encoding"),
});

/** A file's validator, from its size and when it last changed. Weak, so
 * it is the same whether its bytes go compressed or not. */
export const weakTag = (size: bigint, modifiedNs: bigint): string =>
  `W/"${size.toString(16)}-${modifiedNs.toString(16)}"`;

/** Whether `If-None-Match` names `tag`, compared weakly, or is `*`. */
export const holds = (held: string | null, tag: string) =>
  held?.split(",").some((each) => {
    const named = each.trim();
    return named === "*" || named.replace(/^W\//i, "") === tag.replace(/^W\//, "");
  }) === true;

/** The types sent compressed when asked: text, JSON (source maps among it)
 * and SVG. Fonts, images and video are compressed already. */
const isText = (type: string | null) => {
  const bare = type?.split(";")[0]?.trim().toLowerCase() ?? "";
  return bare.startsWith("text/") || bare === "application/json" || bare === "image/svg+xml";
};

/** Below this many bytes, a compressed copy saves less than its framing. */
const SMALLEST_COMPRESSED = 1024;

/** The encoding to send: brotli, else gzip, whichever the request accepts
 * with a quality above zero, by name or by `*`. */
export const encodingOf = (header: string | null): "br" | "gzip" | undefined => {
  if (!header) return undefined;
  const offered = new Map(
    header.split(",").map((part) => {
      const [name = "", ...params] = part.toLowerCase().split(";");
      const quality = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
      return [name.trim(), quality === undefined ? 1 : Number(quality.slice(2))] as const;
    }),
  );
  return (["br", "gzip"] as const).find((name) => (offered.get(name) ?? offered.get("*") ?? 0) > 0);
};

/** Brotli at 4 and gzip at 6, the levels Effect's compression runs at:
 * fast enough to compress as the file streams. */
export const compressor = (encoding: "br" | "gzip", size?: number) =>
  encoding === "br"
    ? Zlib.createBrotliCompress({
        params: {
          [Zlib.constants.BROTLI_PARAM_QUALITY]: 4,
          ...(size === undefined ? {} : { [Zlib.constants.BROTLI_PARAM_SIZE_HINT]: size }),
        },
      })
    : Zlib.createGzip({ level: 6 });

/**
 * A file the page keeps between loads, answered whole: 304 with no body
 * when the request holds `tag`, else `body`, compressed as the request
 * asks when its type is text. Its length is said only for the plain bytes,
 * and it is never a span. `tag` is read from what `body` reads, so a 304
 * never answers a file that changed.
 */
export const keptAnswer = (
  asked: Asked,
  said: Headers,
  size: number,
  tag: string,
  body: Readable,
): Response => {
  const headers = new Headers(said);
  headers.set("etag", tag);
  const text = isText(headers.get("content-type"));
  if (text) headers.set("vary", "accept-encoding");
  if (holds(asked.held, tag)) {
    body.destroy();
    return new Response(null, { status: 304, headers });
  }
  const encoding = text && size >= SMALLEST_COMPRESSED ? encodingOf(asked.encodings) : undefined;
  if (!encoding) {
    headers.set("content-length", String(size));
    return new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { headers });
  }
  headers.set("content-encoding", encoding);
  // A read that fails part way ends the answer there, as a plain one does.
  const encoded = pipeline(body, compressor(encoding, size), () => {});
  return new Response(Readable.toWeb(encoded) as ReadableStream<Uint8Array>, { headers });
};

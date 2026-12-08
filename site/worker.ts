// mattermanipulation.com: the page's files, served before this runs, and
// Matter's builds from R2, which `pnpm site:upload` puts there under their
// keys, with its updates under updates/<platform>/, which `pnpm release`
// puts there; and Matter's own marketplace from a bucket of its own, which
// the `quarks` repository's CI publishes: its signed listing, and one
// archive of each commit it pins. The Worker only serves them.

import { archiveOf, listingPathOf } from "../src/sdk/marketplace-site.ts";
import { updateKey } from "../src/updates/site.ts";
import { DOWNLOADS } from "./platform.ts";

interface StoredObject {
  body: ReadableStream;
  httpEtag: string;
  size: number;
  writeHttpMetadata(headers: Headers): void;
}

/** The parts of the static files and R2 bindings the page uses. */
interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  BUILDS: {
    list(): Promise<{ objects: { key: string }[] }>;
    get(
      key: string,
      options?: { range?: Headers },
    ): Promise<
      | (StoredObject & {
          range?: { offset?: number; length?: number } | { suffix: number };
        })
      | null
    >;
  };
  MARKETPLACE: { get(key: string): Promise<StoredObject | null> };
}

/** A listing may change at any publish, so it is cached a minute; an
 * archive is written once and never changes. */
const LISTING_CACHE = "public, max-age=60";
const ARCHIVE_CACHE = "public, max-age=31536000, immutable";

/** One object of the marketplace's bucket, by its path, to anyone. */
async function published(
  env: Env,
  pathname: string,
  type: string,
  cache: string,
): Promise<Response> {
  const object = await env.MARKETPLACE.get(pathname.slice(1));
  if (!object)
    return new Response("Not published", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(object.body, {
    headers: {
      etag: object.httpEtag,
      "content-type": type,
      "content-length": String(object.size),
      "cache-control": cache,
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Matter's own marketplace: its listing and its archives, and nothing
    // else under its path.
    if (pathname.startsWith("/marketplace/")) {
      if (listingPathOf(pathname))
        return published(env, pathname, "application/json", LISTING_CACHE);
      if (archiveOf(pathname)) return published(env, pathname, "application/gzip", ARCHIVE_CACHE);
      return new Response("Not found", { status: 404 });
    }
    // Which builds there are, for the page to offer only those.
    if (pathname === "/download/") {
      const { objects } = await env.BUILDS.list();
      const keys = new Set(objects.map((object) => object.key));
      return Response.json([...DOWNLOADS.keys()].filter((key) => keys.has(key)));
    }
    // Matter's own updates: each platform's latest.json and test.json, and the archive each
    // names, resumed from a range, as Matter's download asks.
    const update = updateKey(pathname);
    if (update) {
      const object = await env.BUILDS.get(update, { range: request.headers });
      if (!object) return new Response("Not found", { status: 404 });
      const headers = new Headers({ etag: object.httpEtag, "accept-ranges": "bytes" });
      object.writeHttpMetadata(headers);
      const { range, size } = object;
      // R2 says what it sent: from an offset, to its end when no length is given, or the last bytes.
      const offset = range ? ("suffix" in range ? size - range.suffix : (range.offset ?? 0)) : 0;
      const length = range && "suffix" in range ? range.suffix : (range?.length ?? size - offset);
      headers.set("content-length", String(length));
      if (!request.headers.has("range") || (offset === 0 && length === size))
        return new Response(object.body, { headers });
      headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${size}`);
      return new Response(object.body, { status: 206, headers });
    }
    const key = pathname.startsWith("/download/") ? pathname.slice("/download/".length) : "";
    if (!DOWNLOADS.has(key)) return env.ASSETS.fetch(request);
    const build = await env.BUILDS.get(key);
    if (!build) return new Response("Not built yet", { status: 404 });
    // Its type, and the name it downloads as, kept with it at upload.
    const headers = new Headers({ etag: build.httpEtag });
    build.writeHttpMetadata(headers);
    return new Response(build.body, { headers });
  },
};

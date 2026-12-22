import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { join } from "node:path";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isDiskPath } from "../../sdk/disk.ts";
import { rasterType } from "../../sdk/images.ts";

const MANIFEST_MAX_BYTES = 64 * 1024;
const PLUGIN_ICON_MAX_BYTES = 256 * 1024;
// Google's public product artwork only. No plugin-supplied host, query or redirect.
const GOOGLE_LOGO =
  /^https:\/\/www\.gstatic\.com\/(?:images\/branding\/productlogos\/[\w-]+\/v\d+\/(?:web\/)?192px\.svg|antigravity\/logos\/antigravity-icon__full-color\.png)$/;
const SVG_HEAD = 4096;

/** A plain path below the plugin's root, with `/` on every system: never
 * absolute, a drive, a stream, an address, or up a folder. */
const LOGO =
  /^(?:\.\/)?(?!\.\.?\/)(?:[^/\\:\0]+\/(?!\.\.?\/))*[^/\\:\0]+\.(?:svg|png|jpe?g|webp)$/i;
const manifest = Schema.fromJsonString(
  Schema.Struct({
    displayName: Schema.optionalKey(Schema.Unknown),
    description: Schema.optionalKey(Schema.Unknown),
    logo: Schema.optionalKey(Schema.Unknown),
  }),
);
const words = (value: unknown, limit: number) =>
  typeof value === "string" && value.length <= limit ? value.trim() : undefined;

/** Text whose first element is <svg>. A document type of its own entities is refused. */
const SVG =
  /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*(?:<!DOCTYPE svg[^>[]*>\s*)?(?:<!--(?:(?!-->)[\s\S])*-->\s*)*<svg[\s>]/i;

class NoIcon extends Data.TaggedError("NoIcon") {}
const step = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => new NoIcon() });

/** A regular file of at most `limit` bytes at exactly `path` below `root`,
 * itself resolved: a link anywhere between them is refused. */
const readOwn = Effect.fnUntraced(function* (root: string, path: string, limit: number) {
  const file = join(root, path);
  if ((yield* step(() => realpath(file))) !== file) return yield* new NoIcon();
  return yield* Effect.acquireUseRelease(
    // Never waits for a pipe's writer. Windows has neither flag.
    step(() =>
      open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)),
    ),
    Effect.fnUntraced(function* (handle) {
      const stats = yield* step(() => handle.stat());
      if (!stats.isFile() || stats.size > limit) return yield* new NoIcon();
      const buffer = Buffer.alloc(stats.size + 1);
      const { bytesRead } = yield* step(() => handle.read(buffer, 0, buffer.length, 0));
      if (bytesRead !== stats.size) return yield* new NoIcon();
      return buffer.subarray(0, bytesRead);
    }),
    (handle) => Effect.ignore(step(() => handle.close())),
  );
});

function typeOf(bytes: Uint8Array) {
  const raster = rasterType(bytes);
  if (raster) return raster === "image/gif" ? undefined : raster;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return SVG.test(text.slice(0, SVG_HEAD)) ? "image/svg+xml" : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The logo an installed plugin's manifest names among its own files, as a data
 * address of at most `limit` bytes before encoding, or nothing. An SVG's markup
 * is untouched, so it is drawn only as an `<img>`, where it runs nothing and
 * loads nothing.
 */
const pluginIcon = (root: string, logo: unknown, limit: number) =>
  Effect.gen(function* () {
    if (typeof logo !== "string") return undefined;
    if (GOOGLE_LOGO.test(logo)) return { url: logo, size: 0 };
    if (!LOGO.test(logo)) return undefined;
    const bytes = yield* readOwn(root, logo, Math.min(limit, PLUGIN_ICON_MAX_BYTES));
    const type = typeOf(bytes);
    return type && { url: `data:${type};base64,${bytes.toString("base64")}`, size: bytes.length };
  }).pipe(Effect.orElseSucceed(() => undefined));

/** Missing or unreadable artwork doesn't hide the plugin's own title and description. */
export const pluginDetails = (folder: unknown, limit: number) =>
  Effect.gen(function* () {
    if (typeof folder !== "string" || !isDiskPath(folder, process.platform)) return undefined;
    const root = yield* step(() => realpath(folder));
    // Antigravity reads its own folder's manifest before the root's.
    const text = yield* readOwn(
      root,
      join(".antigravity-plugin", "plugin.json"),
      MANIFEST_MAX_BYTES,
    ).pipe(Effect.catch(() => readOwn(root, "plugin.json", MANIFEST_MAX_BYTES)));
    const { logo, displayName, description } = yield* Schema.decodeEffect(manifest)(
      text.toString("utf8"),
    );
    return {
      name: words(displayName, 120),
      description: words(description, 1024),
      icon: yield* pluginIcon(root, logo, limit),
    };
  }).pipe(Effect.orElseSucceed(() => undefined));

import * as Schema from "effect/Schema";
import {
  itemVersionSchema,
  sha256HexSchema,
  syncedItemHeadSchema,
  syncedSettingSchema,
} from "./synced-items.ts";

/** Wire protocol version for skills sync between paired computers. Kept
 * independent of Matter's build hash so computers on different releases still
 * sync until a breaking protocol change bumps this number. */
export const SKILLS_SYNC_PROTOCOL = 1;

/** Limits protecting memory, disk and peer traffic. */
export const SKILLS_SYNC_LIMITS = {
  /** Maximum total uncompressed regular file bytes in one synced skill. */
  maxSkillBytes: 10 * 1024 * 1024,
  /** Maximum regular files in one synced skill. */
  maxSkillFiles: 500,
  /** Maximum entries in one manifest exchange (present + tombstones). */
  maxManifestItems: 10_000,
  /** Maximum tombstones kept on disk (never expired by age). */
  maxTombstones: 5_000,
  /** Maximum manifest HTTP body in bytes. */
  maxManifestBodyBytes: 2 * 1024 * 1024,
  /** Maximum JSON header inside a framed skill bundle. */
  maxBundleHeaderBytes: 128 * 1024,
  /** Maximum compressed HTTP body for one skill transfer (12 MiB). */
  maxWireItemBytes: 12 * 1024 * 1024,
  /** Maximum uncompressed bundle bytes (10 MiB files + 128 KiB header + framing). */
  maxUncompressedItemBytes: 10 * 1024 * 1024 + 256 * 1024,
} as const;

/** Windows reserved device names (case-insensitive, with or without extension). */
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/** Whether a single path segment (skill folder name or entry inside a skill)
 * can be stored safely on macOS, Linux and Windows alike. */
export function isPortableSegment(segment: string): boolean {
  if (!segment || segment === "." || segment === ".." || segment.length > 255) return false;
  // Windows-illegal characters and ASCII control characters (0x00–0x1f, 0x7f).
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (/[/\\:*?"<>|]/.test(segment)) return false;
  // Windows silently strips trailing dots and spaces.
  if (segment.endsWith(" ") || segment.endsWith(".")) return false;
  if (WINDOWS_RESERVED.test(segment)) return false;
  return true;
}

/** Whether a skill's top-level folder name is portable and visible. */
export function isPortableSkillName(name: string): boolean {
  return !name.startsWith(".") && isPortableSegment(name);
}

/** Whether a `/` relative path inside a skill folder is portable and safe. */
export function isPortableSkillPath(relativePath: string): boolean {
  if (!relativePath || relativePath.startsWith("/") || relativePath.endsWith("/")) return false;
  const parts = relativePath.split("/");
  return parts.length <= 64 && parts.every(isPortableSegment);
}

const portableSkillNameSchema = Schema.String.check(
  Schema.makeFilter(isPortableSkillName, { message: "a portable skill folder name" }),
);

const portableSkillPathSchema = Schema.String.check(
  Schema.makeFilter(isPortableSkillPath, { message: "a portable relative file path" }),
);

/** Request body for `POST /computer/sync/skills/manifest`.
 * Decoded tolerantly on extra top-level fields so minor future additions stay
 * compatible across releases. */
export const syncManifestRequestSchema = Schema.Struct({
  protocol: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  setting: Schema.optional(syncedSettingSchema),
  items: Schema.Record(portableSkillNameSchema, syncedItemHeadSchema),
});
export type SyncManifestRequest = typeof syncManifestRequestSchema.Type;

/** Response body for `POST /computer/sync/skills/manifest`. */
export const syncManifestResponseSchema = Schema.Struct({
  protocol: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  setting: Schema.optional(syncedSettingSchema),
  items: Schema.Record(portableSkillNameSchema, syncedItemHeadSchema),
  heldBack: Schema.optional(Schema.Array(portableSkillNameSchema)),
});
export type SyncManifestResponse = typeof syncManifestResponseSchema.Type;

/** One regular file entry inside a transferred skill bundle's header. */
const bundleFileSchema = Schema.Struct({
  path: portableSkillPathSchema,
  size: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: SKILLS_SYNC_LIMITS.maxSkillBytes }),
  ),
  exec: Schema.optional(Schema.Literal(true)),
});
export type BundleFile = typeof bundleFileSchema.Type;

/** JSON header at the front of a binary skill bundle (`GET`/`POST /computer/sync/skills/item`). */
export const skillBundleHeaderSchema = Schema.Struct({
  protocol: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  name: portableSkillNameSchema,
  version: itemVersionSchema,
  hash: sha256HexSchema,
  files: Schema.Array(bundleFileSchema).check(Schema.isMaxLength(SKILLS_SYNC_LIMITS.maxSkillFiles)),
});
export type SkillBundleHeader = typeof skillBundleHeaderSchema.Type;

/** Outcome of `POST /computer/sync/skills/item`. */
export const syncItemPushResponseSchema = Schema.Struct({
  applied: Schema.Literals(["applied", "older", "heldBack", "changedLocally", "off"]),
});
export type SyncItemPushResponse = typeof syncItemPushResponseSchema.Type;

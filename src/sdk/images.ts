/** A picture a conversation draws from the disk is at most this large: an
 * answer's local image, as main reads it, and a call's kept copy. */
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** The picture types engines take, each with its kept copy's extension. */
export const RASTER = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
} as const;
export type RasterType = keyof typeof RASTER;

/** An image's media type by its leading bytes: PNG, JPEG, GIF or WebP, and
 * nothing for anything else, an SVG included. */
export function rasterType(bytes: Uint8Array): RasterType | undefined {
  const at = (index: number, ...values: number[]) =>
    values.every((value, offset) => bytes[index + offset] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))
    return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return undefined;
}

/** A call keeps at most this many pictures: the kit's `QUARK_LIMITS.images`. */
export const TOOL_IMAGES_PER_CALL = QUARK_LIMITS.images;

/**
 * A picture a tool call made or returned, as its record keeps it: a copy
 * Matter keeps in the conversation's own folder, named by its bytes' SHA-256
 * and its type and nothing else (`toolImageName`), so the same picture is one
 * copy and a record names no file outside that folder.
 */
export type { ToolImage } from "./images-schema.ts";

import type { ToolImage } from "./images-schema.ts";
import { QUARK_LIMITS } from "./limits.ts";
/** The kept copy's file name, in the conversation's `images` folder. */
export const toolImageName = (image: ToolImage): string => `${image.id}.${RASTER[image.type]}`;

import { createHash } from "node:crypto";
import type { CallToolResult, ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { callPartsSchema, type WireCallPart } from "../sdk/call-parts.ts";
import { isCodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { invalidInput } from "../sdk/errors.ts";
import { GLUON_LIMITS, type GluonRef, gluonKey, gluonLines } from "../sdk/gluons.ts";
import { IMAGE_MAX_BYTES, rasterType, TOOL_IMAGES_PER_CALL } from "../sdk/images.ts";
import { QUARK_LIMITS } from "../sdk/limits.ts";
import { jsonBytes, tooLarge, tooMany } from "./answer-size.ts";

/** A quark tool attached an image of a media type Matter does not carry (such as SVG). */
class UnsupportedAttachedImage extends matterFailure<UnsupportedAttachedImage>()(
  "UNSUPPORTED_IMAGE",
  {
    fields: { mimeType: Schema.String },
    message: ({ mimeType }) =>
      `The tool returned a picture of a kind Matter doesn't carry (${mimeType}).`,
    guidance: "Matter carries only PNG, JPEG, GIF and WebP images.",
  },
) {}

const decodeParts = Schema.decodeUnknownOption(callPartsSchema, { onExcessProperty: "error" });

/** Every caller meets the same limits, even when its window drops the parts. */
export function checkedParts(
  value: unknown,
  quark: Pick<QuarkDescriptor, "manifest">,
  /** A write's parts too large to pass say the write ran. */
  effect?: "read" | "write",
): readonly WireCallPart[] {
  const parsed = decodeParts(value);
  if (Option.isNone(parsed)) throw invalidInput("Call.attach", "Give text, image or gluon parts.");
  const count = (kind: "image" | "gluon") => parsed.value.filter((part) => kind in part).length;
  tooMany("images", count("image"), TOOL_IMAGES_PER_CALL, effect);
  tooMany("gluons", count("gluon"), GLUON_LIMITS.carried, effect);
  const gluons = new Set<string>();
  for (const part of parsed.value) {
    if ("image" in part) {
      const bytes = Buffer.from(part.image, "base64");
      tooLarge("The attached image", bytes.length, IMAGE_MAX_BYTES, effect);
      const actual = rasterType(bytes);
      if (!actual) throw new UnsupportedAttachedImage({ mimeType: part.mimeType || "unknown" });
      if (actual !== part.mimeType || bytes.toString("base64") !== part.image)
        throw new UnsupportedAttachedImage({ mimeType: part.mimeType || "unknown" });
    } else if ("gluon" in part) {
      const { kind, id } = part.gluon;
      if (!Object.hasOwn(quark.manifest.gluons ?? {}, kind))
        throw invalidInput("Call.attach", "That gluon kind isn't offered by this quark.");
      const key = JSON.stringify([kind, id]);
      if (gluons.has(key)) throw invalidInput("Call.attach", "Each gluon goes once.");
      gluons.add(key);
    }
  }
  return parsed.value;
}

/** Main checks the call's parts and stamps every reference from its channel's owner. */
export const attachedContent = <E>(
  parts: readonly WireCallPart[],
  quark: Pick<QuarkDescriptor, "manifest" | "installation">,
  describe: (kind: string, id: string) => Effect.Effect<unknown, E>,
  /** A write's parts too large to pass say the write ran. */
  effect?: "read" | "write",
) =>
  Effect.gen(function* () {
    const content: ContentBlock[] = [];
    const gluons: GluonRef[] = [];
    for (const part of checkedParts(parts, quark, effect)) {
      if ("text" in part) content.push({ type: "text", text: part.text });
      else if ("image" in part) {
        content.push({
          type: "image",
          data: part.image,
          mimeType: part.mimeType,
          // MCP's word for a block meant for the model, not the person.
          ...(part.audience === "agent" ? { annotations: { audience: ["assistant"] } } : {}),
        });
      } else {
        const { kind, id } = part.gluon;
        if (!Object.hasOwn(quark.manifest.gluons ?? {}, kind))
          throw invalidInput("Call.attach", "That gluon kind isn't offered by this quark.");
        const description = (yield* describe(kind, id)) as { title?: string; gone?: true };
        if (description.gone || !description.title)
          throw invalidInput("Call.attach", "That gluon is gone.");
        const gluon = {
          quark: {
            id: quark.manifest.id,
            installation: quark.installation,
            title: quark.manifest.title,
          },
          kind,
          id,
          title: description.title,
        };
        if (gluons.some((held) => gluonKey(held) === gluonKey(gluon)))
          throw invalidInput("Call.attach", "Each gluon goes once.");
        gluons.push(gluon);
        content.push({ type: "text", text: gluonLines([gluon]) });
      }
    }
    tooLarge("The attached parts", jsonBytes(content), QUARK_LIMITS.resultBytes, effect);
    return { content, gluons };
  }).pipe(
    Effect.catchDefect((error) => (isCodedFailure(error) ? Effect.fail(error) : Effect.die(error))),
  );

/** The pictures of an answer meant for the agent alone, as a conversation
 * names its kept copies (`ToolImage.id`, the bytes' SHA-256): it keeps none
 * of these. */
export const agentOnlyPictures = (result: CallToolResult): string[] =>
  result.content.flatMap((block) =>
    block.type === "image" &&
    block.annotations?.audience?.length === 1 &&
    block.annotations.audience[0] === "assistant"
      ? [createHash("sha256").update(Buffer.from(block.data, "base64")).digest("hex")]
      : [],
  );

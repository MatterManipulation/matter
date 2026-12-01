import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type Attachment, INLINE_IMAGE_MAX_BYTES } from "../sdk/attachments.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { InputPart } from "./drivers/engine.ts";

/** A kept copy that is gone: the message isn't sent without it. */
export class MissingAttachment extends matterFailure<MissingAttachment>()("ATTACHMENT_MISSING", {
  fields: { file: Schema.String },
  unsent: ["file"],
  message: ({ file }) => `The attached file ${file} is no longer available.`,
  guidance: "Attach it again, then send.",
}) {}

/** A kept copy that is there and can't be read: the message isn't sent
 * without it either. Which file, and why, is its report, for Matter's log. */
export class UnreadableAttachment extends matterFailure<UnreadableAttachment>()(
  "ATTACHMENT_UNREADABLE",
  {
    fields: { report: Schema.String },
    message: "The attachments couldn't be read.",
    agentGuidance: "The report identifies the unreadable copy.",
    guidance: "Attach them again, then send.",
  },
) {}

const windowText = (window: NonNullable<Attachment["window"]>) =>
  `\n\nThe person attached Matter's window “${window.title}”${
    window.quark ? `, of the quark ${window.quark}` : ""
  }${window.view ? `, showing its view ${window.view}` : ""}${
    window.params === undefined ? "" : ` with the params ${JSON.stringify(window.params)}`
  }.`;

/** How much of one message's attached text goes inline: a file past it goes
 * as its path alone. */
const INLINE_TEXT_MAX_BYTES = 64 * 1024;

/** A file's bytes as text, when that is what they are. */
const textOf = (bytes: Buffer): string | undefined => {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
};

/**
 * What an engine receives for a message's attachments, in their order: each
 * one's kept copy as its plain path, which the agent opens with its own tools
 * as written (a link's encoded URL would need decoding first), an image also
 * inline when the engine takes images and it is small enough, a text file
 * with its text when the engine takes files and the message has room for it,
 * and a window also named for what it shows. A copy gone missing, or one that can't be
 * read, throws, so the message fails rather than going without it.
 */
export const attachmentBlocks = Effect.fn("attachmentBlocks")(function* (
  attachments: readonly Attachment[],
  engine: {
    /** The engine takes images inline (its catalogue's `images`). */
    images: boolean;
    /** The engine takes text files inline (its catalogue's `files`). */
    files: boolean;
    /** `<home>/agent/attachments`, where kept copies are. */
    folder: string;
    read(path: string): Effect.Effect<Buffer, UnreadableAttachment>;
    present(path: string): Effect.Effect<boolean>;
  },
) {
  const blocks: InputPart[] = [];
  let room = engine.files ? INLINE_TEXT_MAX_BYTES : 0;
  for (const attachment of attachments) {
    const path = join(engine.folder, attachment.id, attachment.name);
    if (!(yield* engine.present(path)))
      return yield* new MissingAttachment({ file: attachment.name });
    const { window } = attachment;
    if (window)
      blocks.push({
        kind: "text",
        // A leading break: some engines join text parts without one.
        text: windowText(window),
      });
    if (attachment.kind === "image" && engine.images && attachment.size <= INLINE_IMAGE_MAX_BYTES)
      blocks.push({
        kind: "image",
        mimeType: attachment.type,
        data: (yield* engine.read(path)).toString("base64"),
      });
    const held =
      attachment.kind === "file" && attachment.size <= room
        ? textOf(yield* engine.read(path))
        : undefined;
    if (held !== undefined) room -= attachment.size;
    blocks.push({
      kind: "text",
      text: `\n\nAttached file: \`${path}\``,
      ...(held === undefined ? {} : { holds: { path, text: held } }),
    });
  }
  return blocks;
});

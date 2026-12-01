/** Keeps attachments a list a person can still read; each file has a separate byte cap. */
export const ATTACHMENTS_PER_MESSAGE = 50;

/** A file larger than this is refused where it arrives. */
export const ATTACHMENT_MAX_BYTES = 32 * 1024 * 1024;

/** Why a file over the limit stays behind, wherever it is refused. */
export const tooLarge = (name: string) =>
  `${name} is larger than ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB`;

/** An image larger than this reaches the engine as a link only. */
export const INLINE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export type Attachment = typeof import("./attachments-schema.ts").attachmentSchema.Type;

/** What the page asks main to keep: a file's bytes. */
export type AttachSource = { name: string; bytes: Uint8Array };

/** A kept copy's record, or why there is none, naming the file. */
export type AttachResult =
  | { ok: true; attachment: Attachment }
  | { ok: false; name: string; message: string };

/** An attachment's kept identity and display, without its private disk path. */
export interface AgentAttachment {
  id: string;
  name: string;
  title?: string;
  /** A host-supplied image URL; absent for attachments without a preview. */
  previewUrl?: string;
}

/** Where Matter's page is served an attachment's copy, sent or still waiting
 * for its message, on its own origin. */
export const attachmentPath = (attachment: Pick<Attachment, "id" | "name">): string =>
  `/attachments/${attachment.id}/${encodeURIComponent(attachment.name)}`;

/** An attachment without its disk path; an image's preview is served from
 * Matter's page at one address, whether its copy still waits for its message
 * or is kept. */
export function publicAttachment(attachment: Attachment): AgentAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    ...(attachment.window ? { title: attachment.window.title } : {}),
    ...(attachment.kind === "image" ? { previewUrl: attachmentPath(attachment) } : {}),
  };
}

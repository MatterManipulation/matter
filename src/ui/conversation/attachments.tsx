import { createContext, useContext, useState } from "react";
import { type AgentAttachment, attachmentPath } from "../../sdk/attachments.ts";
import { problemOf } from "../../sdk/errors.ts";
import { useHand } from "../hand.ts";
import { Icon } from "../icons.tsx";
import { ConversationHostContext, KeptCopy } from "./host.ts";
import { LargeView } from "./markdown/LargeView.tsx";

export const OpenAttachment = createContext<(attachment: AgentAttachment) => void>(() => {});
/** A kept image's picture, from the conversation's own computer, else a file's sign. */
export function AttachmentFace({ attachment }: { attachment?: AgentAttachment }) {
  const base = useContext(ConversationHostContext)?.connection.base ?? "";
  if (attachment?.previewUrl)
    return (
      <img
        className="conversation-attachment-image"
        src={`${base}${attachment.previewUrl}`}
        alt=""
      />
    );
  return <Icon name="file" className="conversation-attachment-file" />;
}
export const attachmentName = (attachment: AgentAttachment) => attachment.title ?? attachment.name;
/** A message's files, each opening at a press: a picture large over the
 * conversation, from the address its small one loads from, stepping among
 * the message's pictures, on every device alike; any other file as
 * `OpenAttachment` opens it. */
export function SentAttachments({ attachments }: { attachments: readonly AgentAttachment[] }) {
  const open = useContext(OpenAttachment);
  const kept = useContext(KeptCopy);
  const base = useContext(ConversationHostContext)?.connection.base ?? "";
  const pictures = attachments.filter((attachment) => attachment.previewUrl);
  const [shown, setShown] = useState<number>();
  const large = shown === undefined ? undefined : pictures[shown];
  // A copy the device kept: each by its name, with nothing asked of its computer.
  if (kept)
    return (
      <ul className="conversation-user-attachments" aria-label="Attachments">
        {attachments.map((attachment) => (
          <li key={attachment.id} className="conversation-attachment" data-kind="file">
            <Icon name="file" className="conversation-attachment-file" />
            <span className="conversation-attachment-name">{attachmentName(attachment)}</span>
          </li>
        ))}
      </ul>
    );
  return (
    <>
      <ul className="conversation-user-attachments" aria-label="Attachments">
        {attachments.map((attachment) => (
          <li key={attachment.id}>
            <button
              type="button"
              className="conversation-attachment"
              data-kind={attachment.previewUrl ? "image" : "file"}
              aria-haspopup={attachment.previewUrl ? "dialog" : undefined}
              aria-label={`Open ${attachmentName(attachment)}`}
              onClick={() =>
                attachment.previewUrl ? setShown(pictures.indexOf(attachment)) : open(attachment)
              }
            >
              <AttachmentFace attachment={attachment} />
              <span className="conversation-attachment-name">{attachmentName(attachment)}</span>
            </button>
            <ShareAttachment attachment={attachment} />
          </li>
        ))}
      </ul>
      {large?.previewUrl && (
        <LargeView
          src={`${base}${large.previewUrl}`}
          alt={attachmentName(large)}
          {...(pictures.length > 1
            ? {
                onStep: (by: -1 | 1) =>
                  setShown((at = 0) => (at + by + pictures.length) % pictures.length),
              }
            : {})}
          onClose={() => setShown(undefined)}
        />
      )}
    </>
  );
}

/** A kept file's Share, where the device has a share sheet: its copy by its
 * address under the page's origin, as the sheet fetches it, with its name.
 * A sheet that didn't open says so beside it. */
function ShareAttachment({ attachment }: { attachment: AgentAttachment }) {
  const { sharing } = useHand();
  const base = useContext(ConversationHostContext)?.connection.base ?? "";
  const [failed, setFailed] = useState<string>();
  if (sharing.kind === "none") return null;
  const share = () => {
    setFailed(undefined);
    sharing
      .share({
        kind: "file",
        address: new URL(`${base}${attachmentPath(attachment)}`, location.origin).href,
        name: attachment.name,
      })
      .then(
        (opened) => setFailed(opened ? undefined : "Sharing didn't open."),
        (cause: unknown) => setFailed(problemOf(cause).message),
      );
  };
  return (
    <>
      <button
        type="button"
        className="conversation-icon-button conversation-attachment-share"
        aria-label={`Share ${attachmentName(attachment)}`}
        onClick={share}
      >
        <Icon name="share" />
      </button>
      {failed && (
        <span className="conversation-answer-problem" role="alert">
          {failed}
        </span>
      )}
    </>
  );
}

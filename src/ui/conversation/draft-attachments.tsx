import { useContext, useRef, useState } from "react";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { BesideContext } from "../gluons/beside.ts";
import { startGluonDrag } from "../gluons/dragging.ts";
import { GluonChip } from "../gluons/GluonChip.tsx";
import { GluonPeek } from "../gluons/GluonPeek.tsx";
import { useHeldItem } from "../gluons/held-item.tsx";
import { useGluonShowings } from "../gluons/host.ts";
import { LargeContext } from "../gluons/large.ts";
import type { GluonShowing } from "../gluons/showing.ts";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { AttachmentFace, attachmentName } from "./attachments.tsx";
import type { ConversationAttachment } from "./Composer.tsx";
import { Working } from "./marks.tsx";
import type { Chip } from "./message-draft.ts";

const OPENING: GluonShowing = { state: "opening" };

/** What goes with the next message beside its words, in the row over the
 * box in the order added, each removable: a passage quoted, a path (which
 * `onOpenPath` opens in the person's editor), a file attached (being kept,
 * or refused with why), or a gluon. */
export function ChipRow({
  chips,
  files,
  gluons,
  onRemove,
  onOpenPath,
}: {
  chips: readonly Chip[];
  files: readonly ConversationAttachment[];
  gluons: readonly GluonRef[];
  onRemove(chip: Chip): void;
  onOpenPath?(path: string): void;
}) {
  return (
    <ul className="conversation-attached" aria-label="Attached">
      {chips.map((chip) => {
        const key = `${chip.kind}:${chip.id}`;
        if (chip.kind === "gluon") {
          const gluon = gluons.find((each) => gluonKey(each) === chip.id);
          return (
            gluon && <DraftGluonChip key={key} gluon={gluon} onRemove={() => onRemove(chip)} />
          );
        }
        if (chip.kind === "path") {
          const title = chip.item.title ?? chip.item.path;
          const folder = title.endsWith("/");
          return (
            <li key={key} className="conversation-attachment conversation-path" data-kind="path">
              <PathGlyph folder={folder} />
              {onOpenPath ? (
                <button
                  type="button"
                  className="conversation-attachment-name conversation-path-open"
                  title={chip.item.path}
                  aria-label={`Open ${title}`}
                  onClick={() => onOpenPath(chip.item.path)}
                >
                  {title}
                </button>
              ) : (
                <span className="conversation-attachment-name" title={chip.item.path}>
                  {title}
                </span>
              )}
              <RemoveButton label={`Remove ${title}`} onRemove={() => onRemove(chip)} />
            </li>
          );
        }
        const file = chip.kind === "file" ? files.find((each) => each.key === chip.id) : undefined;
        const name =
          chip.kind === "quote"
            ? (chip.quote.text.trim().split("\n")[0] ?? "")
            : file?.state === "ready"
              ? attachmentName(file.attachment)
              : (file?.name ?? "");
        return (
          <li
            key={key}
            className="conversation-attachment"
            data-kind={chip.kind}
            data-state={file?.state}
          >
            {chip.kind === "file" && (
              <AttachmentFace attachment={file?.state === "ready" ? file.attachment : undefined} />
            )}
            <span className="conversation-attachment-name">{name}</span>
            {file?.state === "attaching" && <Working />}
            {file?.state === "staged" && (
              <span className="conversation-attachment-waiting">Waiting</span>
            )}
            {file?.state === "failed" && (
              <span className="conversation-attachment-problem">{file.message}</span>
            )}
            <RemoveButton
              label={chip.kind === "quote" ? "Remove quote" : `Remove ${name}`}
              onRemove={() => onRemove(chip)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** A gluon going with the next message: Matter's chip and peek, keeping its
 * drag and Remove. While the item shows beside or large, a press shows it
 * there again rather than mounting its box twice. */
function DraftGluonChip({ gluon, onRemove }: { gluon: GluonRef; onRemove(): void }) {
  const beside = useContext(BesideContext);
  const large = useContext(LargeContext);
  const key = gluonKey(gluon);
  const besideNow = beside?.shown === key;
  const largeNow = large?.shown === key;
  const elsewhere = besideNow || largeNow;
  const [peeking, setPeeking] = useState(false);
  if (peeking && elsewhere) setPeeking(false);
  const chip = useRef<HTMLSpanElement>(null);
  const heard = useGluonShowings([gluon]).get(key) ?? OPENING;
  const open = peeking && !elsewhere;
  const item = useHeldItem(gluon, heard, open);
  return (
    <li
      className="conversation-gluon-chip"
      data-kind="gluon"
      draggable
      onDragStart={(event) => startGluonDrag(event.dataTransfer, gluon)}
    >
      <GluonChip
        ref={chip}
        gluon={gluon}
        item={item}
        pressed={open || elsewhere}
        expanded={elsewhere ? undefined : open}
        onPress={() => {
          if (largeNow) large.open(gluon);
          else if (besideNow) beside.open(gluon);
          else setPeeking(!peeking);
        }}
      >
        <RemoveButton label={`Remove ${item.title}`} onRemove={onRemove} />
      </GluonChip>
      {open && (
        <GluonPeek gluon={gluon} item={item} anchor={chip} onClose={() => setPeeking(false)} />
      )}
    </li>
  );
}

function RemoveButton({ label, onRemove }: { label: string; onRemove(): void }) {
  return (
    <Tooltip label="Remove">
      <button
        type="button"
        className="conversation-attachment-remove"
        aria-label={label}
        onClick={onRemove}
      >
        <Icon name="close" />
      </button>
    </Tooltip>
  );
}

/** A file or a folder, drawn small. */
export function PathGlyph({ folder }: { folder: boolean }) {
  return <Icon name={folder ? "folder" : "file"} className="conversation-file-glyph" />;
}

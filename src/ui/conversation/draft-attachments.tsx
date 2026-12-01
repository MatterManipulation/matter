import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { BesideContext } from "../gluons/beside.ts";
import { startGluonDrag } from "../gluons/dragging.ts";
import { GluonRows } from "../gluons/GluonRows.tsx";
import { GluonQuarkIcon } from "../gluons/held-item.tsx";
import { GluonHostContext, useGluonShowings } from "../gluons/host.ts";
import { Icon } from "../icons.tsx";
import { keepPlaced } from "../menu.tsx";
import { usePopover } from "../popover.ts";
import { Tooltip } from "../Tooltip.tsx";
import { AttachmentFace, attachmentName } from "./attachments.tsx";
import type { ConversationAttachment } from "./Composer.tsx";
import { Working } from "./marks.tsx";
import type { Chip } from "./message-draft.ts";

/** What goes with the next message beside its words, in the row over the
 * box in the order added, each removable: a passage quoted, a path (which
 * `onOpenPath` opens in the person's editor), a file attached (being kept,
 * or refused with why), a gluon, whose peek draws in `peekInto`. */
export function ChipRow({
  chips,
  files,
  gluons,
  onRemove,
  onOpenPath,
  peekInto,
}: {
  chips: readonly Chip[];
  files: readonly ConversationAttachment[];
  gluons: readonly GluonRef[];
  onRemove(chip: Chip): void;
  onOpenPath?(path: string): void;
  /** Outside the message's form, so an owner's field or form in a peek never submits it. */
  peekInto: HTMLElement | null;
}) {
  return (
    <ul className="conversation-attached" aria-label="Attached">
      {chips.map((chip) => {
        const key = `${chip.kind}:${chip.id}`;
        if (chip.kind === "gluon") {
          const gluon = gluons.find((each) => gluonKey(each) === chip.id);
          return (
            gluon && (
              <GluonChip
                key={key}
                gluon={gluon}
                onRemove={() => onRemove(chip)}
                peekInto={peekInto}
              />
            )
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

/** A gluon going with the next message: its quark's icon and its title,
 * which peeks the owner's live box above it, to check it before sending;
 * Escape or a click away puts the peek away. It drags as the gluon. The peek
 * draws in `peekInto`, anchored to the chip, and stays inside its window as
 * a menu does. */
function GluonChip({
  gluon,
  onRemove,
  peekInto,
}: {
  gluon: GluonRef;
  onRemove(): void;
  peekInto: HTMLElement | null;
}) {
  const host = useContext(GluonHostContext);
  const beside = useContext(BesideContext);
  const [peeking, setPeeking] = useState(false);
  const chip = useRef<HTMLLIElement>(null);
  // Its name as its owner says it now, as every held item's is.
  const showing = useGluonShowings([gluon]).get(gluonKey(gluon));
  const title = showing?.state === "live" ? showing.title : gluon.title;
  const peek = useRef<HTMLDivElement>(null);
  // Each chip its own anchor, so a peek never sits over another's chip.
  const anchor = `--gluon-chip-${useId().replace(/[^\w-]/g, "")}`;
  usePopover([chip, peek], peeking, () => setPeeking(false));
  const drawn = peeking && !!host && !!peekInto;
  useLayoutEffect(() => {
    const element = peek.current;
    if (!drawn || !element) return;
    return keepPlaced(element, () => chip.current?.getBoundingClientRect());
  }, [drawn]);
  return (
    <li
      ref={chip}
      className="conversation-attachment conversation-gluon-chip"
      data-kind="gluon"
      style={peeking ? { anchorName: anchor } : undefined}
      draggable
      onDragStart={(event) => startGluonDrag(event.dataTransfer, gluon)}
    >
      <GluonQuarkIcon quark={gluon.quark} />
      <button
        type="button"
        className="conversation-gluon-chip-title"
        aria-expanded={peeking}
        onClick={() => setPeeking(!peeking)}
      >
        {title}
      </button>
      <RemoveButton label={`Remove ${title}`} onRemove={onRemove} />
      {drawn &&
        peekInto &&
        createPortal(
          <div
            ref={peek}
            className="matter-conversation conversation-gluon-peek"
            style={{ positionAnchor: anchor }}
            role="dialog"
            aria-label={title}
            // The message's form is still its ancestor in React: what the owner's box submits stays there.
            onSubmit={(event) => event.stopPropagation()}
          >
            {/* The item's card, as a call's answer shows it. Opened beside,
                the peek goes. */}
            <BesideContext.Provider
              value={
                beside && {
                  shown: beside.shown,
                  open: (opened) => {
                    setPeeking(false);
                    beside.open(opened);
                  },
                }
              }
            >
              <GluonRows gluons={[gluon]} label={title} previews />
            </BesideContext.Provider>
          </div>,
          peekInto,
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

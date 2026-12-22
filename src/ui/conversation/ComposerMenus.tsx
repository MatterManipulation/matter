// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/ChatComposer.tsx
import { type RefObject, useEffect, useRef } from "react";
import { problemLine } from "../../sdk/errors.ts";
import { Icon } from "../icons.tsx";
import { usePopover } from "../popover.ts";
import { OFFER_MENU_MAX, type Trigger } from "./composing.ts";
import { PathGlyph } from "./draft-attachments.tsx";
import type { Listing, Offer } from "./use-composer-offers.ts";

/** The + menu: files from the disk, gluons from Matter's picker, or a
 * schedule for the conversation. It opens on its first item; arrows move,
 * Escape or a click away closes it. */
export function AddMenu({
  anchor,
  onFiles,
  onGluons,
  onSchedule,
  onClose,
}: {
  /** The + that opened it, whose own click toggles it. */
  anchor: RefObject<HTMLElement | null>;
  onFiles?(): void;
  onGluons?(): void;
  onSchedule?(): void;
  onClose(): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  usePopover([list, anchor], true, onClose);
  useEffect(() => {
    list.current?.querySelector("button")?.focus();
  }, []);
  return (
    <div
      ref={list}
      role="menu"
      aria-label="Add to the message"
      className="conversation-commands conversation-add-menu"
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = [...(list.current?.querySelectorAll("button") ?? [])];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        items[(at + step + items.length) % items.length]?.focus();
      }}
    >
      {onFiles && (
        <button
          type="button"
          role="menuitem"
          className="conversation-command"
          onClick={() => {
            onClose();
            onFiles();
          }}
        >
          <Icon name="attach" className="conversation-add-icon" />
          <span className="conversation-command-name">Attach file</span>
        </button>
      )}
      {onGluons && (
        <button type="button" role="menuitem" className="conversation-command" onClick={onGluons}>
          {/* A gluon as a Feynman diagram draws one: a coiled line. */}
          <Icon name="gluon" className="conversation-add-icon" />
          <span className="conversation-command-name">Add from a quark</span>
        </button>
      )}
      {onSchedule && (
        <button
          type="button"
          role="menuitem"
          className="conversation-command"
          onClick={() => {
            onClose();
            onSchedule();
          }}
        >
          <Icon name="clock" className="conversation-add-icon" />
          <span className="conversation-command-name">Schedule…</span>
        </button>
      )}
    </div>
  );
}

/** What fits the word being typed: commands after `/`, skills after `$`,
 * files and folders after `@`. The active one is what Enter or Tab puts in
 * the message. */
export function OfferMenu({
  id,
  trigger,
  offers,
  listing,
  active,
  onPick,
}: {
  id: string;
  trigger: Trigger;
  offers: readonly Offer[];
  listing: Listing | undefined;
  active: number;
  onPick(offer: Offer): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // The active one stays in sight as the arrows move through a long list.
  useEffect(() => {
    list.current?.querySelector(`#${CSS.escape(`${id}-${active}`)}`)?.scrollIntoView?.({
      block: "nearest",
    });
  }, [id, active]);
  const name =
    trigger.kind === "command" ? "Commands" : trigger.kind === "skill" ? "Skills" : "Files";
  const said =
    trigger.kind !== "path" || offers.length > 0
      ? undefined
      : listing?.status === "failed"
        ? problemLine(listing.problem)
        : listing?.status === "read"
          ? listing.listing.tooLarge
            ? undefined
            : "No file or folder here fits that"
          : "Finding files…";
  const visible = offers.length > OFFER_MENU_MAX ? offers.slice(0, OFFER_MENU_MAX) : offers;
  return (
    <div ref={list} id={id} role="listbox" aria-label={name} className="conversation-commands">
      {said && (
        <p className="conversation-commands-note" role="status">
          {said}
        </p>
      )}
      {trigger.kind === "path" && listing?.status === "read" && listing.listing.tooLarge && (
        <p className="conversation-commands-note" role="status">
          This folder is too large to search through.
        </p>
      )}
      {visible.map((offer, index) => (
        <button
          key={offer.kind === "path" ? offer.entry.path : `${offer.kind}:${offer.command.name}`}
          type="button"
          role="option"
          id={`${id}-${index}`}
          aria-selected={index === active}
          className="conversation-command"
          data-kind={offer.kind}
          // The draft keeps the focus; a click, or any other activation, picks.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(offer)}
        >
          {offer.kind === "path" ? (
            <>
              <PathGlyph folder={offer.entry.folder} />
              <span className="conversation-command-name">
                {offer.entry.path.slice(offer.entry.path.lastIndexOf("/") + 1)}
                {offer.entry.folder ? "/" : ""}
              </span>
              {offer.entry.path.includes("/") && (
                <span className="conversation-command-hint">
                  {offer.entry.path.slice(0, offer.entry.path.lastIndexOf("/"))}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="conversation-command-name">
                {offer.kind === "skill" ? "$" : "/"}
                {offer.command.name}
              </span>
              {offer.command.hint && (
                <span className="conversation-command-hint">{offer.command.hint}</span>
              )}
              {offer.command.description && (
                <span className="conversation-command-description">
                  {offer.command.description}
                </span>
              )}
            </>
          )}
        </button>
      ))}
    </div>
  );
}

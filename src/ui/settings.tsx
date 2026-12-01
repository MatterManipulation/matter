// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/settings/settingsLayout.tsx and FoldedSettingsSection.tsx
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Icon } from "./icons.tsx";

/** A titled run of settings fields. */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="settings-field-group">
      <h3 className="matter-settings-card-title">{title}</h3>
      {children}
    </div>
  );
}

/**
 * One setting: its name and its control, on one line. `note` is what the
 * person must know now, under them: why a value can’t be read, a shortcut
 * another took, a failure. `description` says its effect in one short line.
 * A search that picks it (`found`) brings it into view,
 * gives it the focus and lights it once. The row names itself to assistive
 * tech by its name and note; its control still names itself.
 */
export function SettingRow({
  name,
  icon,
  description,
  note,
  found,
  stacked = false,
  children,
}: {
  /** Its name: words, or words with something more of them on hover. */
  name: ReactNode;
  /** The named item's mark, beside its name. */
  icon?: ReactNode;
  /** One short line saying what changes for the person. */
  description?: ReactNode;
  note?: ReactNode;
  /** A search picked it: a number new for each pick, so a second pick lights it again. */
  found?: number | undefined;
  /** A control that always needs the full row, such as a text area. */
  stacked?: boolean;
  children?: ReactNode;
}) {
  const nameId = useId();
  const noteId = useId();
  const descriptionId = useId();
  const row = useRef<HTMLFieldSetElement>(null);
  /** Where the person landed: marked while the row holds the focus it was
   * given, so the mark doesn't hang on catching the light's one pass (a
   * window still opening, a tab still drawing). */
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (found === undefined) return;
    const element = row.current;
    element?.scrollIntoView?.({ block: "center" });
    element?.focus({ preventScroll: true });
    setLanded(element !== null && element === element.ownerDocument.activeElement);
  }, [found]);
  return (
    <fieldset
      ref={row}
      className="matter-setting"
      aria-labelledby={nameId}
      aria-describedby={
        [description && descriptionId, note && noteId].filter(Boolean).join(" ") || undefined
      }
      data-stacked={stacked || undefined}
      aria-current={landed || undefined}
      tabIndex={-1}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setLanded(false);
      }}
    >
      {/* Keyed by the pick, so each one lights the row again. */}
      {found !== undefined && (
        <span key={found} className="matter-setting-found" aria-hidden="true" />
      )}
      <div className="matter-setting-label">
        <span id={nameId} className="matter-setting-name">
          {icon}
          {name}
        </span>
        {description && (
          <div id={descriptionId} className="matter-setting-description">
            {description}
          </div>
        )}
      </div>
      {children != null && <div className="matter-setting-control">{children}</div>}
      {note && (
        <div id={noteId} className="matter-setting-note">
          {note}
        </div>
      )}
    </fieldset>
  );
}

/** Settings' rows on one card, under a title when the page has more than
 * one, with the group's one action (a small worded button) at the title's
 * end where it has one, as "Add a computer". */
export function SettingsCard({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  const heading = title && <h3 className="matter-settings-card-title">{title}</h3>;
  return (
    <section className="matter-settings-card" aria-label={title}>
      {action ? (
        <div className="matter-settings-card-head">
          {heading}
          {action}
        </div>
      ) : (
        heading
      )}
      <div className="matter-settings-rows">{children}</div>
    </section>
  );
}

/**
 * Rows few people change, folded at the end of a card's page and still
 * found by a search: one that picks a row inside (`reveal`, a number new
 * for each pick) opens the fold before the row draws, so it can come into view.
 */
export function SettingsAdvanced({
  reveal,
  children,
}: {
  reveal?: number | undefined;
  children: ReactNode;
}) {
  // A pick that opened the page opens the fold as it first draws.
  const [open, setOpen] = useState(reveal !== undefined);
  const [revealed, setRevealed] = useState(reveal);
  // Set while drawing, as React allows for state that follows a prop, so the
  // rows inside draw on this very render.
  if (revealed !== reveal) {
    setRevealed(reveal);
    if (reveal !== undefined) setOpen(true);
  }
  const panel = useId();
  return (
    <div className="matter-settings-advanced">
      <button
        type="button"
        className="matter-settings-advanced-toggle"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevronRight" className="matter-settings-advanced-chevron" />
        Advanced
      </button>
      <div id={panel} className="matter-settings-rows" hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

import { ComputerMark, ModalBackdrop, ModalPanel } from "@matter/ui";
import { byFinger, useHand } from "@matter/ui/host";
import { type ReactNode, useState } from "react";
import { Icon } from "../ui/icons.tsx";
import { Elapsed, type RowsComputer } from "./ConversationActivity.tsx";
import type { HomeRow } from "./home-activity.ts";
import { NavIcon } from "./nav-icon.tsx";
import { QuarkMark } from "./quark-mark.tsx";
import type { WindowId } from "./window-area.ts";
import type { WindowTitle } from "./window-places.ts";

/** How many lines a group of home's shows before "more". */
const LINES = 3;
/** How many lines home fills with open windows, beside what needs the person and works. */
const FILLED = 5;
/** Tiles to a row, as the arrows move through them. */
const PER_ROW = 4;

/** An open window as home lists it. */
export interface HomeOpenWindow {
  readonly id: WindowId;
  readonly title: WindowTitle;
  readonly icon: ReactNode;
  /** The computer whose quark it shows, by ID, where the page knows it. */
  readonly computer?: string | undefined;
}

/** What a line of home says: what it is and since when, what it asks or does, and how it stands. */
function RowWords({
  row,
  mark,
  computer,
}: {
  row: HomeRow;
  mark: ReactNode;
  computer: RowsComputer | undefined;
}) {
  return (
    <>
      <QuarkMark of={row.quark}>{mark}</QuarkMark>
      <span className="hand-home-title">{row.title}</span>
      <span className="hand-home-time">
        <Elapsed since={row.since} />
      </span>
      {row.says && (
        <span className="hand-home-says" data-tone={row.sign?.tone}>
          {row.says}
        </span>
      )}
      <span className="hand-home-end">
        {computer &&
          (computer.icon ? (
            <ComputerMark computer={{ name: computer.name, icon: computer.icon }} />
          ) : (
            <span className="hand-home-computer">{computer.name}</span>
          ))}
        {row.sign && (
          <span className="hand-home-sign" data-tone={row.sign.tone}>
            <Icon name={row.sign.icon} />
          </span>
        )}
      </span>
    </>
  );
}

/** One group of home's lines: its name, its first lines, and the rest once the
 * person asks. */
function Group({
  heading,
  rows,
  markOf,
  computerOf,
  onOpen,
}: {
  heading: string;
  rows: readonly HomeRow[];
  markOf(quark: string): ReactNode;
  computerOf(id: string): RowsComputer | undefined;
  onOpen(row: HomeRow): void;
}) {
  const [whole, setWhole] = useState(false);
  if (rows.length === 0) return null;
  const more = rows.length - LINES;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a menu groups its items with ARIA groups
    <div className="hand-home-group" role="group" aria-label={heading}>
      <span className="hand-home-heading" aria-hidden="true">
        {heading}
      </span>
      {(whole ? rows : rows.slice(0, LINES)).map((row) => {
        const computer = computerOf(row.computer);
        const said = {
          role: "menuitem",
          className: "hand-home-row",
          "data-menu-row": "",
          "aria-label": [row.title, row.says, computer?.name].filter(Boolean).join(", "),
        } as const;
        return row.opens ? (
          <button key={row.key} {...said} type="button" onClick={() => onOpen(row)}>
            <RowWords row={row} mark={markOf(row.quark)} computer={computer} />
          </button>
        ) : (
          <div key={row.key} {...said} aria-disabled="true">
            <RowWords row={row} mark={markOf(row.quark)} computer={computer} />
          </div>
        );
      })}
      {more > 0 && (
        <button
          type="button"
          role="menuitem"
          className="hand-home-more"
          data-menu-row=""
          aria-expanded={whole}
          onClick={() => setWhole((now) => !now)}
        >
          {whole ? "Show less" : `${more} more`}
        </button>
      )}
    </div>
  );
}

/** The windows still open, to go on in: what each shows, and whose it is. */
function Open({
  windows,
  onWindow,
}: {
  windows: readonly HomeOpenWindow[];
  onWindow(id: WindowId): void;
}) {
  if (windows.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a menu groups its items with ARIA groups
    <div className="hand-home-group" role="group" aria-label="Open">
      <span className="hand-home-heading" aria-hidden="true">
        Open
      </span>
      {windows.map(({ id, title, icon }) => (
        <button
          key={id}
          type="button"
          role="menuitem"
          className="hand-home-row"
          data-menu-row=""
          aria-label={[title.place, title.quark, title.computer?.name].filter(Boolean).join(", ")}
          onClick={() => onWindow(id)}
        >
          <QuarkMark of={title.icon?.kind === "quark" ? title.quark : undefined}>{icon}</QuarkMark>
          <span className="hand-home-title">{title.place ?? title.quark}</span>
          {title.place && <span className="hand-home-says">{title.quark}</span>}
          <span className="hand-home-end">
            {title.computer?.icon && (
              <ComputerMark computer={{ name: title.computer.name, icon: title.computer.icon }} />
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A tile of Matter's own, drawn as a quark's (`nucleus-tile`). */
function OwnTile({
  icon,
  name,
  open = false,
  onPress,
}: {
  icon: ReactNode;
  name: string;
  open?: boolean;
  onPress(): void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="nucleus-tile"
      aria-label={open ? `${name}, open` : name}
      data-open={open || undefined}
      onClick={onPress}
    >
      <QuarkMark>{icon}</QuarkMark>
      <span className="nucleus-tile-name">{name}</span>
    </button>
  );
}

function Tiles({ children }: { children: readonly ReactNode[] }) {
  const rows: ReactNode[][] = [];
  for (let at = 0; at < children.length; at += PER_ROW) rows.push(children.slice(at, at + PER_ROW));
  return (
    <div className="nucleus-tiles hand-home-tiles" role="none">
      {rows.map((row, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place; each tile has its own key
        <div key={at} className="nucleus-tile-row" role="none" data-menu-row="">
          {row}
        </div>
      ))}
    </div>
  );
}

/**
 * Home in the hand, which hugs the thumb: what needs the person and what works
 * from the top, scrolling where there is more than the room, and with room left
 * the windows last used, but one whose thing is listed; just over the bar
 * what Matter says of itself (`lines`) and two rows of tiles, the last "All"
 * where there are more, which opens every one, the Marketplace and a new quark.
 */
export function HandHome<Quark>({
  needs,
  works,
  windows,
  markOf,
  computerOf,
  onOpen,
  onWindow,
  lines,
  quarks,
  shown,
  more,
  tileOf,
  settingsOpen,
  onSettings,
  onMarketplace,
  onAddQuarks,
}: {
  needs: readonly HomeRow[];
  works: readonly HomeRow[];
  /** The open windows, the last used first. */
  windows: readonly HomeOpenWindow[];
  /** The glyph of a quark, by its name. */
  markOf(quark: string): ReactNode;
  /** A row's computer, while there are several. */
  computerOf(id: string): RowsComputer | undefined;
  onOpen(row: HomeRow): void;
  onWindow(id: WindowId): void;
  lines: ReactNode;
  /** Every quark, and those with a tile here (`homeTiles`). */
  quarks: readonly Quark[];
  shown: readonly Quark[];
  more: boolean;
  tileOf(quark: Quark): ReactNode;
  settingsOpen: boolean;
  onSettings(): void;
  onMarketplace(): void;
  onAddQuarks(): void;
}) {
  const [all, setAll] = useState(false);
  const rows = [...needs, ...works];
  /** Whether a line above already says what the window shows. */
  const isListed = ({ title, computer }: HomeOpenWindow) =>
    rows.some(
      (row) =>
        row.quark === title.quark &&
        row.title === (title.place ?? title.quark) &&
        (computer === undefined || computer === row.computer),
    );
  const room = Math.max(0, FILLED - Math.min(needs.length, LINES) - Math.min(works.length, LINES));
  const open = windows.filter((window) => !isListed(window)).slice(0, room);
  const settings = (
    <OwnTile
      key=":settings"
      icon={<NavIcon name="settings" />}
      name="Settings"
      open={settingsOpen}
      onPress={onSettings}
    />
  );
  return (
    <>
      <div className="hand-home-activity" role="none">
        <Group heading="Needs you" rows={needs} {...{ markOf, computerOf, onOpen }} />
        <Group heading="Working" rows={works} {...{ markOf, computerOf, onOpen }} />
        <Open windows={open} onWindow={onWindow} />
      </div>
      <div className="hand-home-lines" role="none">
        {lines}
        {quarks.length === 0 && <NewQuark onPress={onAddQuarks} />}
      </div>
      <Tiles>
        {[
          ...shown.map(tileOf),
          settings,
          ...(more
            ? [
                <OwnTile
                  key=":all"
                  icon={<Icon name="more" className="matter-nav-icon" />}
                  name={`All ${quarks.length}`}
                  onPress={() => setAll(true)}
                />,
              ]
            : []),
        ]}
      </Tiles>
      {all && (
        <ModalBackdrop onClose={() => setAll(false)}>
          <ModalPanel
            width="narrow"
            className="hand-sheet"
            aria-label="All quarks"
            // Its keys are its own, not those of home's menu under it. Escape is
            // the page's, which closes what is on top.
            onKeyDown={(event) => event.key !== "Escape" && event.stopPropagation()}
          >
            <h2 className="matter-confirm-title">All quarks</h2>
            <div role="menu" aria-label="All quarks">
              <Tiles>{[...quarks.map(tileOf), settings]}</Tiles>
              <button
                type="button"
                role="menuitem"
                className="hand-sheet-row"
                onClick={onMarketplace}
              >
                <NavIcon name="marketplace" />
                Marketplace
              </button>
              <NewQuark onPress={onAddQuarks} />
            </div>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
  );
}

function NewQuark({ onPress }: { onPress(): void }) {
  return (
    <button type="button" role="menuitem" className="hand-sheet-row" onClick={onPress}>
      <NavIcon name="quarks" />
      Ask Matter to make a quark
    </button>
  );
}

/** An open window as the sheet of them lists it. */
interface OpenWindow {
  readonly id: WindowId;
  readonly name: string;
  readonly icon: ReactNode;
  readonly quark: string;
  readonly place?: string | undefined;
  readonly computer?: RowsComputer | undefined;
  readonly front: boolean;
}

/** The open windows, which holding the mark opens: a press goes to one, its
 * end closes it, and the last row closes them all. */
export function OpenWindows({
  windows,
  onWindow,
  onCloseWindow,
  onClose,
}: {
  windows: readonly OpenWindow[];
  onWindow(id: WindowId): void;
  onCloseWindow(id: WindowId): void;
  onClose(): void;
}) {
  const hand = useHand();
  return (
    <ModalBackdrop onClose={onClose}>
      <ModalPanel width="narrow" className="hand-sheet" aria-label="Open windows">
        <h2 className="matter-confirm-title hand-sheet-title">
          <Icon name="openWindows" className="matter-nav-icon" />
          Open windows
        </h2>
        {windows.map((window) => (
          <div key={window.id} className="hand-window" data-front={window.front || undefined}>
            <button
              type="button"
              className="hand-sheet-row"
              aria-current={window.front || undefined}
              aria-label={[window.name, window.computer?.name].filter(Boolean).join(", ")}
              onClick={(event) => {
                if (byFinger(event)) hand.touched("tap");
                onWindow(window.id);
              }}
            >
              {window.icon}
              <span className="hand-window-words">
                <span className="hand-window-title">{window.place ?? window.quark}</span>
                {window.place && <span className="hand-window-quark">{window.quark}</span>}
              </span>
              {window.computer?.icon && (
                <ComputerMark
                  computer={{ name: window.computer.name, icon: window.computer.icon }}
                />
              )}
            </button>
            <button
              type="button"
              className="hand-window-close"
              aria-label={`Close ${window.name}`}
              onClick={() => onCloseWindow(window.id)}
            >
              <Icon name="close" />
            </button>
          </div>
        ))}
        {windows.length > 1 && (
          <button
            type="button"
            className="hand-sheet-row"
            onClick={() => {
              for (const { id } of windows) onCloseWindow(id);
            }}
          >
            <Icon name="close" className="matter-nav-icon" />
            Close all
          </button>
        )}
        {windows.length === 0 && (
          <p className="hand-sheet-none" role="status">
            No open windows
          </p>
        )}
      </ModalPanel>
    </ModalBackdrop>
  );
}

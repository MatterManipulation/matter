import { useAtomValue } from "@effect/atom-react/Hooks";
import { Button, Tooltip, useEscapeToClose } from "@matter/ui";
import { ComputerGlyph } from "@matter/ui/host";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { shortcutLabel } from "../../sdk/shortcuts.ts";
import { highlighted } from "../../text-match.ts";

import { Icon, type IconName } from "../../ui/icons.tsx";
import { QuarkIcon } from "../../ui/QuarkIcon.tsx";
import { ArrangementPanes } from "../ArrangementPanes.tsx";
import type { BackgroundChoice } from "../backgrounds.tsx";
import { NavIcon } from "../nav-icon.tsx";
import { themeCatalogueAtom } from "../shell/appearance.ts";
import { useOnTheComputer } from "../shell/connection.tsx";
import { connectionsAtom } from "../shell/registry.tsx";
import { type OpensOn, SHOWN_NOW } from "../shell/settings.ts";
import { useKeyless } from "../use-media.ts";
import { isElsewhereAtom } from "../use-window-area.ts";
import {
  appearanceEntries,
  matterEntries,
  type PaletteAction,
  type PaletteEntry,
  type PaletteTarget,
  quarkEntries,
} from "./entries.ts";
import {
  everyPaletteAtom,
  publishedEntries,
  type QuarkSearch,
  quarkSearches,
  searchEntry,
} from "./published.ts";
import {
  keptSelection,
  kindsOf,
  narrows,
  type PaletteRow,
  type RankedSection,
  rowsOf,
  type Scored,
  scoreEntries,
  sectionsOf,
  UNMATCHED,
  type Use,
} from "./rank.ts";

/** The palette over Matter's own entries and what the quarks publish, read
 * as it opens and as indexes change while it shows. */
export function PublishedPaletteView({
  quarks,
  backgrounds,
  commands = [],
  mac,
  compact,
  ...rest
}: Omit<Parameters<typeof Palette>[0], "entries" | "searches"> & {
  commands?: readonly import("../shortcuts/registry.ts").Bound[];
  /** Whether keys are written as a Mac writes them (⌘,) or as others do (Ctrl+,). */
  mac: boolean;
  /** One window under one row (`isCompact`): how windows sit isn't offered
   * (putting them away is the shortcuts' to leave out, `useShortcuts`). */
  compact: boolean;
  /** The page's own computer's quarks. */
  quarks: readonly QuarkDescriptor[];
  /** The installed themes and backgrounds, as Settings → Appearance lists them. */
  backgrounds: readonly BackgroundChoice[];
}) {
  const { themes } = useAtomValue(themeCatalogueAtom);
  // Settings' pages a computer's own window alone has are offered only there.
  const onTheComputer = useOnTheComputer();
  // Where no keyboard is likely, no setting only about keys.
  const keyless = useKeyless();
  // What every computer the page holds publishes, each opened or run there.
  const published = useAtomValue(everyPaletteAtom);
  const own = useAtomValue(connectionsAtom).here?.computer.id;
  const isElsewhere = useAtomValue(isElsewhereAtom);
  // Themes and backgrounds come last, so what quarks publish leads the items at rest.
  const entries = useMemo(() => {
    const on: OpensOn = own === undefined ? SHOWN_NOW : { computer: own };
    return [
      // Before Settings' rows, which may have a quark's name too.
      ...quarkEntries(published, isElsewhere),
      ...matterEntries(quarks, compact, onTheComputer, on, keyless),
      ...commands.map(
        ({ command, chords }): PaletteEntry => ({
          id: `command:${command.id}`,
          section: "actions",
          title: command.title,
          kind: "Command",
          ...(chords.length
            ? { shortcut: chords.map((chord) => shortcutLabel(chord, mac)).join(" / ") }
            : {}),
          ...(command.owner.kind === "quark"
            ? { owner: command.owner.title, quark: command.owner.quark }
            : {}),
          actions: [{ id: "", title: "Run", target: { kind: "command", command } }],
        }),
      ),
      ...published.flatMap(({ indexes, quarks, on }) => publishedEntries(indexes, quarks, on)),
      ...appearanceEntries(
        themes,
        backgrounds,
        new Set(quarks.filter((quark) => quark.source.kind === "matter").map((q) => q.manifest.id)),
      ),
    ];
  }, [
    quarks,
    own,
    published,
    themes,
    backgrounds,
    commands,
    mac,
    compact,
    onTheComputer,
    keyless,
    isElsewhere,
  ]);
  const searches = useMemo(
    () => published.flatMap(({ indexes, quarks, on }) => quarkSearches(indexes, quarks, on)),
    [published],
  );
  return <Palette entries={entries} searches={searches} {...rest} />;
}

/** The bar's last line while something is typed: Matter asked the words. */
const ASK_ROW = "ask";

/**
 * Matter's palette: one field over everything Matter and its quarks offer,
 * in sections that keep their order, each match's characters lit. The arrows
 * move, Enter runs a row's first action, → at the end of the words shows its
 * others when it has some, and Escape goes back or closes. The selection
 * stays on its row while the index changes under it.
 *
 * In the mark's bar (`bar`) it is the bar's field: nothing typed, the bar's
 * menu shows under it; typed, what matches, then a line that asks Matter the
 * words, as Tab does at any time. The windows behind take no keys while it
 * is open, and what had the focus before gets it back when it closes.
 *
 * In home's dock (`dock`) it neither opens nor closes: Tab also shows a row's
 * actions, Escape empties the field, and Back or a press beside it puts its
 * list away.
 */
export function Palette({
  entries,
  searches = NO_SEARCHES,
  uses,
  iconOf,
  initial = "",
  dock,
  bar,
  onRun,
  onClose,
}: {
  entries: readonly PaletteEntry[];
  /** Quarks' own full searches, offered at the end of Items once something is typed. */
  searches?: readonly QuarkSearch[];
  uses: ReadonlyMap<string, Use>;
  /** A quark's glyph, by its ID. */
  iconOf(quark: string): string | undefined;
  /** What is typed as it opens. */
  initial?: string;
  /** Home's, in its dock: there as home is, its list over it while something
   * is typed, and an arrow that asks Matter what is typed. */
  dock?: { onAsk(words: string): void } | undefined;
  /** The mark's bar: `rest` shows while nothing is typed; `onAsk` takes
   * Matter what is typed, or nothing. */
  bar?: { readonly rest: ReactNode; onAsk(words: string): void } | undefined;
  onRun(entry: PaletteEntry, action: PaletteAction): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState(initial);
  const [filter, setFilter] = useState<string>();
  /** The row whose actions show, by its entry's ID. */
  const [opened, setOpened] = useState<string>();
  const panel = useRef<HTMLElement>(null);
  const name = dock ? "Search or ask Matter" : "Open or find anything";
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const ids = useId();
  const now = useMemo(() => Date.now(), []);
  // The dock's list, put away with its words kept, until it is typed in again.
  const [away, setAway] = useState(false);
  const typed = query.trim() !== "";
  const listed = dock ? !away && typed : typed || opened !== undefined;
  const close = () => (dock ? setAway(true) : onClose());
  // Escape goes back from a row's actions, then closes the bar or puts the dock's list away.
  useEscapeToClose(() => (opened ? back() : close()), !dock || listed);
  // The dock's list goes away at a press beside it; the bar's mark sees to the bar's.
  const docked = dock !== undefined;
  const pressed = useEffectEvent((target: Node) => {
    if (!panel.current?.contains(target)) close();
  });
  useEffect(() => {
    if (!docked) return;
    const away = (event: PointerEvent) => pressed(event.target as Node);
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [docked]);
  // The bar's: what had the focus gets it back, if it is still there, before
  // a row's action runs (a window that action opens takes it from there) or
  // as the bar closes. Till then the windows take no keys, and their web
  // pages, which would keep the focus, give it up (web-pages-engine.ts).
  const before = useRef<{ focus: HTMLElement | null; workspace: HTMLElement | null }>(null);
  const giveBack = useCallback(() => {
    const was = before.current;
    before.current = null;
    if (!was) return;
    if (was.workspace) was.workspace.inert = false;
    // Only a focus still the bar's: a card that arrived and took it keeps it.
    const held = document.activeElement;
    const ours = !held || held === document.body || panel.current?.contains(held);
    if (ours && was.focus?.isConnected) was.focus.focus();
  }, []);
  useLayoutEffect(() => {
    if (docked) return;
    const workspace = document.querySelector<HTMLElement>(".matter-workspace");
    before.current = { focus: document.activeElement as HTMLElement | null, workspace };
    if (workspace) workspace.inert = true;
    field.current?.focus();
    return giveBack;
  }, [giveBack, docked]);

  const kinds = useMemo(() => kindsOf(entries), [entries]);
  // A filter for a kind no longer there shows everything.
  const kind = filter !== undefined && kinds.includes(filter) ? filter : undefined;
  // Typing on narrows from what the query before matched: the index is
  // matched whole only when it changes, the kind does, or a letter goes.
  const narrowed = useRef<{
    entries: readonly PaletteEntry[];
    kind: string | undefined;
    query: string;
    scored: Scored[];
  }>(undefined);
  const scored = useMemo(() => {
    const last = narrowed.current;
    const from =
      last && last.entries === entries && last.kind === kind && narrows(last.query, query)
        ? last.scored
        : undefined;
    const next = scoreEntries(
      entries,
      query,
      { ...(kind ? { filter: kind } : {}), uses, now },
      from,
    );
    narrowed.current = { entries, kind, query, scored: next };
    return next;
  }, [entries, query, kind, uses, now]);
  const sections = useMemo(() => {
    const ranked = sectionsOf(scored, query, { ...(kind ? { filter: kind } : {}), uses });
    if (!query.trim() || kind !== undefined || searches.length === 0) return ranked;
    // What a quark's index leaves out, its own search finds: last in the list.
    const rows = searches.map((search) => {
      const entry = searchEntry(search, query);
      return { entry, id: entry.id, match: UNMATCHED };
    });
    const [matches] = ranked;
    return [
      { id: "matches" as const, label: "Matches", rows: [...(matches?.rows ?? []), ...rows] },
    ];
  }, [scored, searches, query, kind, uses]);
  const owner = opened ? entries.find((entry) => entry.id === opened) : undefined;
  const shown: RankedSection[] = owner
    ? [
        {
          id: "actions",
          label: owner.title,
          rows: owner.actions.map((action) => ({
            entry: owner,
            id: `${owner.id}\n${action.id}`,
            match: UNMATCHED,
          })),
        },
      ]
    : bar && typed
      ? [
          ...sections,
          {
            id: "ask",
            label: "Ask Matter",
            rows: [{ entry: askEntry(query.trim()), id: ASK_ROW, match: UNMATCHED }],
          },
        ]
      : sections;
  const rows = rowsOf(shown);
  // The row selected: by its ID, for the query it was chosen in.
  const [chosen, setChosen] = useState<{ id: string; index: number; query: string }>();
  const scope = owner ? `\n${owner.id}` : `${query}\n${kind ?? ""}`;
  const selected = keptSelection(rows, chosen?.query === scope ? chosen : undefined);
  const at = rows.findIndex((row) => row.id === selected);
  const select = (row: PaletteRow | undefined) =>
    row && setChosen({ id: row.id, index: rows.indexOf(row), query: scope });
  // The row a query starts on, or the one the selection falls to when its
  // row goes, is kept by its ID too: a row published above it moves nothing.
  if (selected !== undefined && (chosen?.query !== scope || chosen.id !== selected))
    setChosen({ id: selected, index: at, query: scope });
  // The selected row stays in sight as the arrows move.
  useEffect(() => {
    if (!selected) return;
    const option = document.getElementById(optionId(ids, selected));
    option?.scrollIntoView?.({ block: "nearest" });
  }, [selected, ids]);

  const actionOf = (row: PaletteRow): PaletteAction =>
    owner
      ? (owner.actions.find((action) => `${owner.id}\n${action.id}` === row.id) ?? owner.actions[0])
      : row.entry.actions[0];
  const run = (row: PaletteRow | undefined) => {
    if (!row) return;
    giveBack();
    if (bar && row.id === ASK_ROW) bar.onAsk(query.trim());
    else onRun(row.entry, actionOf(row));
  };
  const open = (row: PaletteRow | undefined) => {
    if (!row || owner || row.entry.actions.length < 2) return false;
    setOpened(row.entry.id);
    return true;
  };
  function back() {
    const entry = opened;
    setOpened(undefined);
    // Back on the row whose actions showed.
    if (entry) setChosen({ id: entry, index: 0, query: `${query}\n${kind ?? ""}` });
    field.current?.focus();
  }

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const row = rows[at];
    // Tab asks Matter what is typed, or opens Matter with nothing typed.
    if (bar && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      giveBack();
      bar.onAsk(query.trim());
      return;
    }
    // Nothing typed, down goes into the bar's menu.
    if (bar && !listed && /^(Arrow(Up|Down)|Enter)$/.test(event.key)) {
      event.preventDefault();
      if (event.key === "ArrowDown")
        panel.current?.querySelector<HTMLElement>('.nucleus-menu [role^="menuitem"]')?.focus();
      return;
    }
    if (!listed && /^(Arrow(Up|Down)|Enter)$/.test(event.key)) {
      event.preventDefault();
      if (query.trim()) setAway(false);
      return;
    }
    switch (event.key) {
      case "Escape":
        // The dock's field is emptied before anything closes.
        if (!dock || owner || !query) return;
        event.preventDefault();
        setQuery("");
        return;
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        if (!rows.length) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        select(rows[(Math.max(at, 0) + step + rows.length) % rows.length]);
        return;
      }
      case "Enter":
        event.preventDefault();
        if (dock && !row) dock.onAsk(query.trim());
        else run(row);
        return;
      case "Tab":
        // The dock's: the bar's Tab asks Matter, above.
        if (!event.shiftKey && open(row)) event.preventDefault();
        return;
      case "ArrowRight": {
        const input = event.currentTarget;
        if (input.selectionStart === input.value.length && open(row)) event.preventDefault();
        return;
      }
      case "ArrowLeft":
      case "Backspace":
        if (owner && event.currentTarget.value === "") {
          event.preventDefault();
          back();
        }
        return;
    }
  };

  const listId = `${ids}-list`;
  const input = (
    <>
      <span className="palette-glass">
        <NavIcon name="search" />
      </span>
      {owner && (
        <button
          type="button"
          className="palette-crumb"
          aria-label={`Back from ${owner.title}`}
          onClick={back}
        >
          <span>{owner.title}</span>
        </button>
      )}
      <input
        ref={field}
        className="palette-field"
        role="combobox"
        aria-label={owner ? `Actions for ${owner.title}` : name}
        aria-expanded={listed}
        aria-controls={listId}
        aria-autocomplete="list"
        {...(listed && selected ? { "aria-activedescendant": optionId(ids, selected) } : {})}
        placeholder={owner ? "" : name}
        spellCheck={false}
        autoComplete="off"
        value={owner ? "" : query}
        readOnly={owner !== undefined}
        onChange={(event) => {
          setQuery(event.target.value);
          setAway(false);
        }}
        {...(dock ? { onClick: () => setAway(false), enterKeyHint: "go" as const } : {})}
        onKeyDown={onKey}
      />
    </>
  );
  const results = (
    <>
      <div
        ref={list}
        id={listId}
        className="palette-list"
        role="listbox"
        aria-label={owner ? `Actions for ${owner.title}` : "Results"}
      >
        <div className="palette-list-content" role="presentation">
          {shown.map((section) => (
            // biome-ignore lint/a11y/useSemanticElements: a listbox groups its options with ARIA groups; a fieldset is no group of a listbox
            <div
              key={section.id}
              className="palette-section"
              role="group"
              aria-labelledby={`${ids}-${section.id}`}
            >
              {/* A lone section's name says what the filter or the query already does. */}
              <div
                id={`${ids}-${section.id}`}
                className="palette-section-label"
                role="presentation"
                hidden={section.id === "ask" || shown.filter(({ id }) => id !== "ask").length === 1}
              >
                {owner ? "Actions" : section.label}
              </div>
              {section.rows.map((row) => (
                <Row
                  key={row.id}
                  id={optionId(ids, row.id)}
                  row={row}
                  action={owner ? actionOf(row) : undefined}
                  selected={row.id === selected}
                  icon={<EntryIcon entry={row.entry} iconOf={iconOf} />}
                  onPoint={() => row.id !== selected && select(row)}
                  onRun={() => run(row)}
                  onOpen={() => open(row)}
                  described={`${ids}-more`}
                />
              ))}
            </div>
          ))}
          {rows.length === 0 && (
            <p className="palette-empty" role="status">
              {kind ? `No ${kind.toLowerCase()} matches` : "Nothing matches"} “{query.trim()}”
            </p>
          )}
        </div>
      </div>
      <span id={`${ids}-more`} hidden>
        {dock ? "More actions with Tab" : "More actions with Right Arrow"}
      </span>
    </>
  );
  if (dock)
    return (
      <search ref={panel} aria-label={name} className="matter-dock palette-dock">
        {input}
        <div className="matter-dock-lead">
          <Tooltip label="Ask Matter">
            <Button
              aria-label="Ask Matter"
              variant={query.trim() ? "primary" : undefined}
              icon={<Icon name="arrowUp" />}
              onClick={() => dock.onAsk(query.trim())}
            />
          </Tooltip>
        </div>
        {listed && results}
      </search>
    );
  // The bar's dialog is the mark's: this is what is in it.
  return (
    <div ref={panel as RefObject<HTMLDivElement | null>} className="palette bar-body">
      <div className="palette-head">
        {input}
        {typed && !owner && kinds.length > 1 && (
          <KindFilter
            kinds={kinds}
            kind={kind}
            onKind={(next) => {
              setFilter(next);
              field.current?.focus();
            }}
          />
        )}
        <button
          type="button"
          className="bar-ask"
          aria-keyshortcuts="Tab"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            giveBack();
            bar?.onAsk(query.trim());
          }}
        >
          Ask Matter
          <kbd>Tab</kbd>
        </button>
      </div>
      {listed ? results : bar?.rest}
    </div>
  );
}

/** The bar's last line while something is typed: Matter asked the words. */
function askEntry(words: string): PaletteEntry {
  return {
    id: ASK_ROW,
    section: "actions",
    title: `Ask Matter “${words}”`,
    kind: "Matter",
    shortcut: "Tab",
    actions: [{ id: "", title: "Ask", target: { kind: "conversation" } }],
  };
}

/**
 * Which kind the palette shows: every kind, or one. A button that says the
 * choice, and a menu of the kinds there are, the arrows moving through it
 * and Escape closing it, the focus back on the button.
 */
function KindFilter({
  kinds,
  kind,
  onKind,
}: {
  kinds: readonly string[];
  kind: string | undefined;
  onKind(kind: string | undefined): void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  useEscapeToClose(close, open);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
  const choices: { value: string | undefined; label: string }[] = [
    { value: undefined, label: "All" },
    ...kinds.map((each) => ({ value: each, label: each })),
  ];
  return (
    <span className="palette-filter">
      <button
        ref={button}
        type="button"
        className="palette-filter-button"
        aria-label={`Show: ${kind ?? "all kinds"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        data-chosen={kind ? "" : undefined}
        onClick={() => setOpen(!open)}
      >
        <span>{kind ?? "All"}</span>
        <Icon name="chevronDown" />
      </button>
      {open && (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label="Show"
          className="palette-filter-menu"
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const items = [...(menu.current?.querySelectorAll<HTMLElement>("button") ?? [])];
            const at = items.indexOf(document.activeElement as HTMLElement);
            const step = event.key === "ArrowDown" ? 1 : -1;
            items[(at + step + items.length) % items.length]?.focus();
          }}
        >
          {choices.map((choice) => (
            <button
              key={choice.label}
              type="button"
              role="menuitemradio"
              aria-checked={choice.value === kind}
              className="palette-filter-choice"
              onClick={() => {
                setOpen(false);
                onKind(choice.value);
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

const NO_SEARCHES: readonly QuarkSearch[] = [];

const optionId = (ids: string, row: string) =>
  `${ids}-option-${Array.from(row, (char) => char.charCodeAt(0).toString(36)).join("")}`;

/** `text` with the characters at `positions` lit. */
const lit = (text: string, positions: readonly number[]) =>
  highlighted(text, positions).map((run, index) =>
    run.matched ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional and redrawn whole
      <mark key={index}>{run.text}</mark>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: runs are positional and redrawn whole
      <span key={index}>{run.text}</span>
    ),
  );

/** One row: its icon, its title with the matched characters lit, where it
 * lives, and what it is or why it is dimmed, the words typed lit there too. A row with several actions
 * shows a chevron that opens them. */
function Row({
  id,
  row,
  action,
  selected,
  icon,
  onPoint,
  onRun,
  onOpen,
  described,
}: {
  id: string;
  row: PaletteRow;
  /** Shown in place of the entry, as one of its actions. */
  action: PaletteAction | undefined;
  selected: boolean;
  icon: ReactNode;
  onPoint(): void;
  onRun(): void;
  onOpen(): void;
  described: string;
}) {
  const { entry } = row;
  const more = !action && entry.actions.length > 1;
  return (
    <button
      type="button"
      id={id}
      className="palette-row"
      role="option"
      // The field keeps the focus: the arrows move the selection, not it.
      tabIndex={-1}
      aria-selected={selected}
      {...(more ? { "aria-describedby": described } : {})}
      data-unavailable={!action && entry.unavailable ? "" : undefined}
      // Only a pointer that moves selects: rows sliding under a still one don't.
      onPointerMove={onPoint}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) =>
        (event.target as Element).closest(".palette-more") && more ? onOpen() : onRun()
      }
    >
      {action ? <span className="palette-icon" /> : icon}
      <span className="palette-title">
        {action ? action.title : lit(entry.title, row.match.lit.title)}
      </span>
      {!action && entry.detail && (
        <span className="palette-detail">
          {entry.computerIcon && <ComputerGlyph icon={entry.computerIcon} />}
          {lit(entry.detail, row.match.lit.detail)}
        </span>
      )}
      {/* Only what the section doesn't say: whose it is, or why it is dimmed. */}
      {!action && (entry.unavailable ?? entry.owner) && (
        <span className="palette-owner">
          {entry.unavailable ?? lit(entry.owner ?? "", row.match.lit.owner)}
        </span>
      )}
      {!action && entry.shortcut && <kbd className="palette-shortcut">{entry.shortcut}</kbd>}
      {more && (
        <span className="palette-more" aria-hidden="true">
          <Icon name="chevronRight" />
        </span>
      )}
    </button>
  );
}

/** Matter's glyph for what a row of Matter's own does: each its own, so
 * unrelated rows never share one. */
function glyphOf(target: PaletteTarget): IconName {
  switch (target.kind) {
    case "settings":
    case "conversation":
    case "marketplace":
    case "theme":
    case "background":
      return target.kind;
    case "command":
      if (target.command.owner.kind === "matter")
        switch (target.command.key) {
          case "settings":
            return "settings";
          case "away":
            return "away";
          case "find":
          case "palette":
            return "search";
        }
      return "quarks";
    default:
      return "quarks";
  }
}

/** A row's picture: its quark's glyph, or Matter's own for what is Matter's. */
function EntryIcon({
  entry,
  iconOf,
}: {
  entry: PaletteEntry;
  iconOf(quark: string): string | undefined;
}) {
  const target = entry.actions[0].target;
  const url = entry.quark ? iconOf(entry.quark) : undefined;
  const glyph =
    target.kind === "layout" ? (
      <ArrangementPanes arrangement={target.layout} />
    ) : url ? (
      <QuarkIcon url={url} />
    ) : (
      <NavIcon name={glyphOf(target)} />
    );
  return (
    <span className="palette-icon" aria-hidden="true">
      {glyph}
    </span>
  );
}

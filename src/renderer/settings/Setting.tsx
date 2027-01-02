import { SettingRow, SettingsAdvanced, useCompact, useEscapeToClose, useInHand } from "@matter/ui";
import {
  ComputerAwayContext,
  dismissTop,
  useComputerAway,
  WindowFrameContext,
} from "@matter/ui/host";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentEngine } from "../../sdk/agents.ts";
import { AwayHeaderBadge } from "../AwayWindow.tsx";
import { useHeadPlace } from "../head-place.ts";
import { useConnection } from "../shell/connection.tsx";
import { useKeyless } from "../use-media.ts";
import type { WindowTitle } from "../window-places.ts";
import {
  advancedOn,
  type Setting as CatalogSetting,
  isUnknown,
  pageLabel,
  type SettingId,
  type SettingsPage,
  type SettingValues,
  settingOf,
} from "./catalog.ts";

/** What Settings' rows read: the values that have defaults, how they change
 * (Restore defaults), and the row a search picked, a number new for each pick. */
export interface SettingsState {
  values: SettingValues;
  /** Saves each store whose value `next` changes. */
  apply(next: SettingValues): void;
  found: { setting: SettingId | AgentEngine; at: number } | undefined;
}

/** What a row whose value can't be read says, pointing to Restore defaults
 * from another page than its own. */
const unknownNote = (setting: CatalogSetting) =>
  setting.page === settingOf("restore").page
    ? "Matter couldn't read this setting."
    : `Matter couldn't read this setting. Restore defaults on ${pageLabel(settingOf("restore").page)} puts it back.`;

export const SettingsStateContext = createContext<SettingsState | null>(null);

/**
 * One of Matter's settings as a row, by the name the catalog gives it.
 * `children` is its control, or a function given the setting's name to label
 * the control with. `description` overrides the catalog’s short effect line;
 * `note` is what the person must know now. One whose value
 * can't be read says so in place of its control: Restore defaults is the way back.
 */
export function Setting({
  id,
  name,
  description,
  note,
  stacked,
  children,
}: {
  id: SettingId;
  name?: string;
  description?: ReactNode;
  note?: ReactNode;
  stacked?: boolean;
  children?: ReactNode | ((name: string) => ReactNode);
}) {
  const state = useContext(SettingsStateContext);
  const found = useFound(id);
  const setting = settingOf(id);
  const unknown = state ? isUnknown(setting, state.values) : false;
  return (
    <SettingRow
      name={name ?? setting.name}
      description={description ?? setting.help}
      note={unknown ? unknownNote(setting) : note}
      found={found}
      stacked={stacked}
    >
      {unknown ? null : typeof children === "function" ? children(setting.name) : children}
    </SettingRow>
  );
}

/** A search's pick of `id`, a number new for each pick, for a setting drawn
 * as more than its own row. */
export function useFound(id: SettingId): number | undefined {
  const found = useContext(SettingsStateContext)?.found;
  return found?.setting === id ? found.at : undefined;
}

/** A part of a page that a search finds as it finds a row, as Shortcuts is of
 * General and Commands is of About: picked, it comes into view, its title
 * focused. `title` overrides the catalog's default heading (e.g. naming
 * another computer). */
export function SettingsPart({
  id,
  title: heading,
  children,
}: {
  id: SettingId;
  title?: string;
  children: ReactNode;
}) {
  const found = useFound(id);
  const keyless = useKeyless();
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (found === undefined) return;
    title.current?.scrollIntoView?.({ block: "start" });
    title.current?.focus();
  }, [found]);
  const { name, keys } = settingOf(id);
  const label = heading ?? name;
  // Only about keys, it is left out where no keyboard is likely.
  if (keyless && keys) return null;
  return (
    <section className="settings-part" aria-label={label}>
      <h3 ref={title} tabIndex={-1} className="matter-settings-card-title">
        {label}
      </h3>
      {children}
    </section>
  );
}

/** A page's Advanced fold, with as many rows as the catalog folds there,
 * opened by a search that picks one of them. */
export function Advanced({ page, children }: { page: SettingsPage; children: ReactNode }) {
  const state = useContext(SettingsStateContext);
  const folded = advancedOn(page);
  const found = state?.found;
  const reveal =
    found && folded.some((setting) => setting.id === found.setting) ? found.at : undefined;
  return <SettingsAdvanced reveal={reveal}>{children}</SettingsAdvanced>;
}

/** Where the page's head keeps its actions, for the page to put them there:
 * null while the head is still drawing, undefined outside Settings' pane. */
const PageActionsContext = createContext<HTMLElement | null | undefined>(undefined);

/** Whose the pages drawn here are, as Settings says it: the device's; one
 * computer's; or the device's with a part of one computer's (About, whose
 * version is the computer's, held on its own by `HeldWhileAway`). */
export type PageOwner = "device" | "computer" | "mixed";
export const PageOwnerContext = createContext<PageOwner>("device");
/** The computer Settings is at, while it could be another. */
export const PageComputerContext = createContext<WindowTitle["computer"]>(undefined);

/** A part of a page that is its computer's, held while that computer is
 * away at the gate a window's acts wait at (`ComputerAwayContext`). */
export function HeldWhileAway({ children }: { children: ReactNode }) {
  const away = useContext(ComputerAwayContext);
  return (
    <fieldset className="settings-held" disabled={away}>
      {children}
    </fieldset>
  );
}

/** Why a page's act in the bar is off: its computer is away. The bar stands
 * outside the page `SettingsPane` holds then. */
export function useAwayReason(): string | undefined {
  const away = useComputerAway();
  const name = useConnection()?.computer.name;
  return away ? `${name ?? "The computer"} isn't connected.` : undefined;
}

/**
 * A page of Settings: a head that says where the person is and holds the
 * page's own actions, standing over the page's column, and the page, which
 * scrolls under it.
 * `parent` is the page this one is part of, as Quarks is of a quark's page:
 * named before it in the head, a press away.
 * Compact, the window's pill names the page and its lead is Back to the
 * parent, as Escape and the system's Back are, in the hand and in a narrow
 * window alike; the head is a row only where
 * it holds something besides the title (the computer, the away badge, the
 * page's actions), and the title stays for screen readers and the focus.
 */
export function SettingsPane({
  heading,
  place = typeof heading === "string" ? heading : undefined,
  parent,
  computer,
  children,
}: {
  heading: ReactNode;
  /** The page's name in words, as the window's pill says it compact;
   * `heading` where that is words. */
  place?: string | undefined;
  parent?: { label: string; onOpen(): void };
  /** After the title, on a page of one computer's: which, and the control
   * that changes it (`SettingsComputer`). */
  computer?: ReactNode;
  children: ReactNode;
}) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  // A computer's page while that computer is away: the line a window shows
  // under its head, and its controls held at the gate a window's acts wait
  // at (`ComputerAwayContext`); the chooser and the rail stay live. Always
  // drawn so for a computer's page, so going away and back keeps what it holds.
  const owner = useContext(PageOwnerContext);
  const ofComputer = owner === "computer";
  const away = useContext(ComputerAwayContext);
  const connection = useConnection();
  const compact = useCompact();
  const hand = useInHand();
  const frame = useContext(WindowFrameContext);
  // In the hand a computer's page without the computers' menu names its
  // computer under the title: a search leads straight to one.
  const at = useContext(PageComputerContext);
  const named = hand && ofComputer && !computer ? at : undefined;
  const pane = useRef<HTMLDivElement>(null);
  const windowOf = () => pane.current?.closest("[data-window-id]") ?? pane.current;
  /** To the parent, a field that saves as it loses the focus saving first,
   * as a tap elsewhere has it do: the page goes before its blur would come. */
  const toParent = () => {
    const focused = pane.current?.ownerDocument.activeElement;
    if (focused instanceof HTMLElement && pane.current?.contains(focused)) focused.blur();
    parent?.onOpen();
  };
  // Compact, Escape and the system's Back go to the parent through one layer
  // on the dismissal stack (`back.ts`), held to the window, which the pill's
  // Back goes through too: a sheet or menu over the page closes first, a busy
  // one holds. Under a drawer of the window (its list, a skill's Files) the
  // layer is off, so the page stays where it is under it.
  // In the hand the list is a page of its own, and the page under it is the same.
  const onList = hand && frame?.page?.at === "list";
  const covered =
    frame?.sidebar.drawerOpen === true || frame?.endPanel.drawerOpen === true || onList;
  const goesBack = compact && parent !== undefined;
  useEscapeToClose(toParent, goesBack && !covered, windowOf);
  useHeadPlace(
    compact && !onList ? place : undefined,
    goesBack
      ? {
          label: `Back to ${parent.label}`,
          onBack: () => {
            if (dismissTop(windowOf()) !== "none") return;
            if (frame?.sidebar.drawerOpen) frame.sidebar.close?.();
            else if (frame?.endPanel.drawerOpen) frame.endPanel.close?.();
            else toParent();
          },
        }
      : undefined,
    named,
  );
  // Focused when a pick in the sidebar, lying over the page, shows it.
  const title = compact ? (
    <h2 className="matter-sr-only" tabIndex={-1}>
      {heading}
    </h2>
  ) : (
    <h2 className="settings-pane-title" tabIndex={-1}>
      {heading}
    </h2>
  );
  const head = (
    <header className="settings-head">
      {parent && !compact && (
        <>
          <button type="button" className="settings-head-parent" onClick={parent.onOpen}>
            {parent.label}
          </button>
          <span className="settings-head-separator" aria-hidden="true">
            /
          </span>
        </>
      )}
      {!compact && title}
      {computer}
      {owner !== "device" && connection && (
        <AwayHeaderBadge
          computer={connection.computer.id}
          namesComputer={Boolean(computer ?? named)}
        />
      )}
      {ofComputer ? (
        <fieldset ref={setActions} className="settings-head-actions" disabled={away} />
      ) : (
        <div ref={setActions} className="settings-head-actions" />
      )}
    </header>
  );
  return (
    <div
      ref={pane}
      className="settings-pane"
      data-compact={(compact && !hand) || undefined}
      data-paged={hand || undefined}
    >
      {compact && title}
      {head}
      <PageActionsContext.Provider value={actions}>
        {/* The fieldset holds a computer's page while it is away. It wraps
            the scrolling page rather than being it: Chromium doesn't scroll a
            fieldset under a wheel over its empty sides. */}
        {ofComputer ? (
          <fieldset className="settings-held" disabled={away}>
            <div className="settings-content">{children}</div>
          </fieldset>
        ) : (
          <div className="settings-content">{children}</div>
        )}
      </PageActionsContext.Provider>
    </div>
  );
}

/** The page's own actions, drawn at the end of its head: Restore defaults,
 * Add an agent, New schedule. A page drawn without a head keeps them on it. */
export function PageActions({ children }: { children: ReactNode }) {
  const place = useContext(PageActionsContext);
  if (place === undefined) return children;
  return place ? createPortal(children, place) : null;
}

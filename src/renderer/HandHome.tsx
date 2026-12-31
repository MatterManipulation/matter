import { AgentIcon, ComputerMark, ModalBackdrop, ModalPanel } from "@matter/ui";
import { byFinger, useHand } from "@matter/ui/host";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { engineSpec } from "../agent/engines.ts";
import { AGENT_STANDING_WORDS, type AgentStanding } from "../sdk/agent-state.ts";
import { Icon, type IconName } from "../ui/icons.tsx";
import { Elapsed, type RowsComputer } from "./ConversationActivity.tsx";
import type { HomeRow } from "./home-activity.ts";
import { NavIcon } from "./nav-icon.tsx";
import { quarkHue } from "./quark-mark.tsx";
import type { WindowId } from "./window-area.ts";

/** Tiles to a row, as the arrows move through them. */
const PER_ROW = 5;
/** Marks on the one line of those at work, in front one whose light goes round
 * (hand-home.css), if any does. */
const MARKS = 3;
function marksOf(rows: readonly HomeRow[]): readonly HomeRow[] {
  const front = rows.find(({ state }) => state === "working" || state === "connecting");
  if (!front) return rows.slice(0, MARKS);
  return [...rows.filter((row) => row !== front).slice(0, MARKS - 1), front];
}
const TONES: Partial<Record<AgentStanding, "warn" | "info" | "danger">> = {
  approval: "warn",
  setup: "warn",
  input: "info",
  plan: "info",
  failed: "danger",
};

/** Whose line it is, ringed by how it stands: in the colour of what it needs,
 * or, while it works, with a light going round it. */
function Agent({ row: { engine, state } }: { row: HomeRow }) {
  return (
    <span className="hand-home-agent" data-state={state} data-tone={TONES[state]}>
      {engine ? (
        <AgentIcon engine={engine} size="md" />
      ) : (
        <Icon name={state === "input" ? "question" : "allowed"} />
      )}
    </span>
  );
}

/** What a line of home says: whose it is, what it is and since when, and what it asks. */
function RowWords({ row, computer }: { row: HomeRow; computer: RowsComputer | undefined }) {
  return (
    <>
      <Agent row={row} />
      <span className="hand-home-words">
        <span className="hand-home-title">{row.title}</span>
        {row.says && (
          <span className="hand-home-says" data-tone={TONES[row.state]}>
            {row.says}
          </span>
        )}
      </span>
      <span className="hand-home-end">
        {computer &&
          (computer.icon ? (
            <ComputerMark computer={{ name: computer.name, icon: computer.icon }} />
          ) : (
            <span className="hand-home-computer">{computer.name}</span>
          ))}
        <span className="hand-home-time">
          <Elapsed since={row.since} />
        </span>
      </span>
    </>
  );
}

const needsYou = (count: number) => `${count} ${count === 1 ? "needs" : "need"} you`;
const working = (count: number) => `${count} working`;

/** One group of home's lines, all of them: home scrolls. `name` is what its
 * head says of it. */
function Group({
  name,
  rows,
  computerOf,
  onOpen,
}: {
  name: (count: number) => string;
  rows: readonly HomeRow[];
  computerOf(id: string): RowsComputer | undefined;
  onOpen(row: HomeRow): void;
}) {
  if (rows.length === 0) return null;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a menu groups its items with ARIA groups
    <div className="hand-home-group" role="group" aria-label={name(rows.length)}>
      {rows.map((row) => {
        const computer = computerOf(row.computer);
        const said = {
          role: "menuitem",
          className: "hand-home-row",
          "data-menu-row": "",
          "aria-label": [
            row.title,
            row.says ?? AGENT_STANDING_WORDS[row.state],
            row.engine && engineSpec(row.engine).title,
            row.quark,
            computer?.name,
          ]
            .filter(Boolean)
            .join(", "),
        } as const;
        return row.opens ? (
          <button key={row.key} {...said} type="button" onClick={() => onOpen(row)}>
            <RowWords row={row} computer={computer} />
          </button>
        ) : (
          <div key={row.key} {...said} aria-disabled="true">
            <RowWords row={row} computer={computer} />
          </div>
        );
      })}
    </div>
  );
}

/** Who works, which needs nothing of the person: one line, their marks and how
 * many they are, that opens them all; one alone is its own line. The sheet
 * stays while any of them works. */
function Works(group: Omit<Parameters<typeof Group>[0], "name">) {
  const [shown, setShown] = useState(false);
  const { rows } = group;
  return (
    <>
      {rows.length === 1 ? (
        <Group name={working} {...group} />
      ) : (
        <button
          type="button"
          role="menuitem"
          className="hand-home-row hand-home-works"
          data-menu-row=""
          aria-label={`${working(rows.length)}, shows them`}
          onClick={() => setShown(true)}
        >
          <span className="hand-home-marks">
            {marksOf(rows).map((row) => (
              <Agent key={row.key} row={row} />
            ))}
          </span>
          {working(rows.length)}
          <Icon name="chevronRight" />
        </button>
      )}
      {shown && (
        <ModalBackdrop onClose={() => setShown(false)}>
          <ModalPanel
            width="narrow"
            className="hand-sheet"
            aria-label="Working"
            onKeyDown={(event) => event.key !== "Escape" && event.stopPropagation()}
          >
            <h2 className="matter-confirm-title">Working</h2>
            <div role="menu" aria-label="Working">
              <Group name={working} {...group} />
            </div>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
  );
}

/** What is Matter's own and no quark, behind the dots every page has there: a
 * row of its own shapes, low over the bar. */
function MattersOwn({
  onSettings,
  onMarketplace,
  onAddQuarks,
}: {
  onSettings(): void;
  onMarketplace(): void;
  onAddQuarks(): void;
}) {
  const [shown, setShown] = useState(false);
  const acts: readonly (readonly [string, IconName, () => void])[] = [
    ["New quark", "add", onAddQuarks],
    ["Marketplace", "marketplace", onMarketplace],
    ["Settings", "settings", onSettings],
  ];
  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="hand-head-control hand-home-own"
        data-menu-row=""
        aria-label="More for Matter"
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => setShown(true)}
      >
        <Icon name="more" />
      </button>
      {shown && (
        <ModalBackdrop onClose={() => setShown(false)}>
          <ModalPanel
            width="narrow"
            className="hand-sheet"
            aria-label="Matter"
            onKeyDown={(event) => event.key !== "Escape" && event.stopPropagation()}
          >
            <div className="hand-own">
              {acts.map(([label, icon, act]) => (
                <button
                  key={label}
                  type="button"
                  className="hand-own-act"
                  onClick={() => {
                    setShown(false);
                    act();
                  }}
                >
                  <span className="hand-own-disc">
                    <Icon name={icon} />
                  </span>
                  {label}
                </button>
              ))}
            </div>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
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
 * Home in the hand, which hugs the thumb: what needs the person, a line each,
 * and what works, in one, from the top, scrolling where there is more than the
 * room; its head counts the first alone, and goes with them. Just over the bar
 * what Matter says of itself (`lines`) and the quarks, theirs alone, with a line
 * that opens the rest where they don't all fit. What is Matter's own is behind
 * the dots at the top.
 */
export function HandHome<Quark>({
  needs,
  works,
  computerOf,
  onOpen,
  lines,
  quarks,
  shown,
  more,
  tileOf,
  onSettings,
  onMarketplace,
  onAddQuarks,
}: {
  needs: readonly HomeRow[];
  works: readonly HomeRow[];
  /** A row's computer, while there are several. */
  computerOf(id: string): RowsComputer | undefined;
  onOpen(row: HomeRow): void;
  lines: ReactNode;
  /** Every quark, and those with a tile here (`homeTiles`). */
  quarks: readonly Quark[];
  shown: readonly Quark[];
  more: boolean;
  tileOf(quark: Quark): ReactNode;
  onSettings(): void;
  onMarketplace(): void;
  onAddQuarks(): void;
}) {
  const [all, setAll] = useState(false);
  return (
    <>
      {needs.length > 0 && (
        <div className="hand-home-sum" aria-hidden="true">
          {needsYou(needs.length)}
        </div>
      )}
      <div className="hand-home-activity" role="none">
        <Group name={needsYou} rows={needs} computerOf={computerOf} onOpen={onOpen} />
        {works.length > 0 && <Works rows={works} computerOf={computerOf} onOpen={onOpen} />}
      </div>
      <div className="hand-home-lines" role="none">
        {lines}
        {quarks.length === 0 && <NewQuark onPress={onAddQuarks} />}
      </div>
      <Tiles>{shown.map(tileOf)}</Tiles>
      {more && (
        <button
          type="button"
          role="menuitem"
          className="hand-home-more hand-home-all"
          data-menu-row=""
          onClick={() => setAll(true)}
        >
          {`All ${quarks.length} quarks`}
        </button>
      )}
      {/* At the top, but last to the keys and a screen reader, which start on what is new. */}
      <MattersOwn {...{ onSettings, onMarketplace, onAddQuarks }} />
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
              <Tiles>{quarks.map(tileOf)}</Tiles>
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

/** An open window as the sheet of them lists it: its name whole, and that in
 * a title with a line under it. */
interface OpenWindow {
  readonly id: WindowId;
  readonly name: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly under?: string | undefined;
  readonly computer?: RowsComputer | undefined;
  readonly front?: boolean;
}

/** The open windows, which holding the mark opens: a press goes to one, its
 * end closes it, and the last row closes them all. Or one quark's, which its
 * tile asks among, under its name. */
export function OpenWindows({
  quark,
  windows,
  onWindow,
  onCloseWindow,
  onClose,
}: {
  /** The quark whose windows alone they are, by its name. */
  quark?: string | undefined;
  windows: readonly OpenWindow[];
  onWindow(id: WindowId): void;
  onCloseWindow(id: WindowId): void;
  onClose(): void;
}) {
  const hand = useHand();
  // The last one closed, it goes too: home, which is there then, is under it.
  const none = windows.length === 0;
  const hadSome = useRef(!none);
  const closed = useEffectEvent(onClose);
  useEffect(() => {
    if (none && hadSome.current) closed();
    hadSome.current = !none;
  }, [none]);
  return (
    <ModalBackdrop onClose={onClose}>
      <ModalPanel
        width="narrow"
        className="hand-sheet"
        aria-label={quark ?? "Open windows"}
        {...(quark ? { style: { "--quark-hue": quarkHue(quark) } as CSSProperties } : {})}
      >
        {quark ? (
          <h2 className="matter-confirm-title">{quark}</h2>
        ) : (
          <h2 className="matter-confirm-title hand-sheet-title">
            <Icon name="openWindows" className="matter-nav-icon" />
            Open windows
          </h2>
        )}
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
                <span className="hand-window-title">{window.title}</span>
                {window.under && <span className="hand-window-quark">{window.under}</span>}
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
        {!quark && windows.length > 1 && (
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

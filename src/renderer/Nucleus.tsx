import { Tooltip } from "@matter/ui";
import { useEscapeLayer } from "@matter/ui/host";
import {
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type ThemePalette, themeVariables } from "../sdk/appearance.ts";
import { markNow, onFrames } from "./clock.ts";
import type { CommandKey } from "./command-key.ts";
import { listenForDoubleTap } from "./double-tap.ts";
import { type MarkPainter, markPainter } from "./mark-painter.ts";
import type { MarkPlace } from "./mark-place.ts";
import { isArrow, menuStep } from "./menu-keys.ts";
import { motionMs, motionStill, motionToken } from "./motion.ts";
import {
  advance,
  createStreams,
  growthFor,
  type Ink,
  inkFor,
  type MarkState,
  markLayout,
  type Shape,
  type StreamInks,
  shapeFor,
  streamInks,
  turnTo,
} from "./nucleus-streams.ts";
import { useStill } from "./use-media.ts";

/** The most frames a second the mark paints: every other refresh of a 60 Hz
 * display, every fourth of a 120 Hz one. Its streams turn slowly, under half a
 * pixel a frame at this rate, and on the GPU it costs less than the 2D canvas
 * did at its Smooth 30; at 60 it cost half again as much (measured 2026-11-05). */
const MARK_FPS = 30;

/** The mark's inks in a theme: its accent, warning and danger colours, as ramps. */
export function useThemeInks(palette: ThemePalette): StreamInks {
  const variables = themeVariables(palette);
  const warn = variables["--matter-warn"];
  const danger = variables["--matter-danger"];
  return useMemo(() => streamInks(palette, { warn, danger }), [palette, warn, danger]);
}

/** Device pixels per CSS pixel, kept current as the window moves between
 * displays or density zooms it. */
export function usePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const list = window.matchMedia?.(`(resolution: ${ratio}dppx)`);
    if (!list) return;
    const update = () => setRatio(window.devicePixelRatio || 1);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [ratio]);
  return ratio;
}

/** Paints the mark on `canvas`, `width` wide at rest: its shape, ink and
 * growth flowing from what it shows now, up to MARK_FPS frames a second, and
 * only while it isn't `hidden` and the window shows; under
 * reduced motion, or `resting`, it paints each change once. */
function usePaintedMark(
  canvas: RefObject<HTMLCanvasElement | null>,
  {
    palette,
    width,
    shape,
    ink,
    growth,
    hidden = false,
    resting = false,
    voice,
  }: {
    palette: ThemePalette;
    width: number;
    shape: Shape;
    ink: Ink;
    growth: number;
    hidden?: boolean;
    /** Drawn still, as under reduced motion: nothing moves it now. */
    resting?: boolean;
    /** How loud the person speaks now (0–1), which a star's flares follow. */
    voice?: () => number;
  },
) {
  const still = useStill() || resting;
  const ratio = usePixelRatio();
  const streams = useRef(createStreams(markNow()));
  const inks = useThemeInks(palette);
  // One painter for the canvas's life: a canvas keeps the context it first gave.
  const painter = useRef<MarkPainter | null>(null);
  const repaint = useRef(() => {});
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const made = markPainter(target, () => repaint.current());
    painter.current = made;
    return () => {
      made.dispose();
      painter.current = null;
    };
  }, [canvas]);
  // What it shows follows what Matter is doing, flowing from where it is;
  // still, it paints each change once. Turning to what it already shows changes nothing.
  useEffect(() => {
    turnTo(streams.current, { shape, ink, growth }, markNow());
    const draw = (t: number, unseen = false) =>
      painter.current?.paint(
        advance(streams.current, t, still, voice?.() ?? 0),
        inks,
        width,
        ratio,
        unseen,
      );
    // Hidden while the first open's intro plays, it holds one frame drawn unseen: the intro has
    // the page composite it before its word shows (onboarding.css), so the hand-over to it isn't
    // the first time the GPU meets it.
    if (hidden) {
      draw(markNow(), true);
      return;
    }
    // Held still, every shape is drawn at one moment, so a redraw (a hover,
    // another size or theme) changes only what changed.
    repaint.current = () => draw(still ? 0 : markNow());
    repaint.current();
    if (still) return;
    return onFrames(MARK_FPS, () => draw(markNow()));
  }, [inks, width, ratio, still, shape, ink, growth, hidden, voice]);
}

/** What the page's Back and card actions ask of the mark: whether home shows,
 * to show it, or to close it when explicitly opening a window from over it. */
export interface NucleusControl {
  shown(): boolean;
  show(): void;
  close(): void;
}

/** As the first open ends, the mark moves from the stage to its place in the
 * title row, from where it was drawn and as large, once. */
function useMoveToRow(
  nucleus: RefObject<HTMLDivElement | null>,
  art: RefObject<HTMLSpanElement | null>,
  inRow: boolean,
) {
  const was = useRef<{ inRow: boolean; rect: DOMRect } | null>(null);
  useLayoutEffect(() => {
    const element = nucleus.current;
    if (!element || !art.current) return;
    // The art's own box: the nucleus starts at the pointer's room, a place's own distance above or below it.
    const rect = art.current.getBoundingClientRect();
    const before = was.current;
    was.current = { inRow, rect };
    if (!before || before.inRow || !inRow || motionStill() || rect.width === 0) return;
    const scale = before.rect.width / rect.width;
    const dx = before.rect.left + before.rect.width / 2 - (rect.left + rect.width / 2);
    const dy = before.rect.top - rect.top;
    const origin = `50% ${rect.top - element.getBoundingClientRect().top}px`;
    element.animate(
      [
        { transformOrigin: origin, transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
        { transformOrigin: origin, transform: "none" },
      ],
      {
        duration: motionMs("--matter-motion-move", 220),
        easing: motionToken("--matter-ease-move") || "ease-in-out",
      },
    );
  }, [nucleus, art, inRow]);
}

/**
 * Matter's mark, and its menu: streams of particles at the start of the title
 * row (on the stage, hanging from its middle, while the first open holds the
 * screen; `place`). What Matter is doing shapes
 * them (a spiral galaxy at rest, a black hole while the agent works, a pulsar
 * while something waits for the person, a star flaring with the voice while
 * dictation listens) and whether it needs the person colours them; the
 * pointer on it, or its menu open, makes it larger. Click opens `children` as
 * a menu below it; with no window or card up, the menu opens by itself
 * and can be closed as usual. It moves up to MARK_FPS frames a second,
 * only while it is shown; under reduced motion it holds each shape still.
 */
export function Nucleus({
  palette,
  label,
  children,
  working,
  waiting,
  notified,
  trouble,
  updates = false,
  place,
  fills,
  finger = false,
  control,
  hidden = false,
  menu = true,
  empty = false,
  kept,
  command,
  onType,
  dictation,
  voice,
}: {
  palette: ThemePalette;
  /** Its accessible name, with what needs the person if anything does. */
  label: string;
  children: (close: () => void) => ReactNode;
  working: boolean;
  waiting: boolean;
  notified: boolean;
  trouble: MarkState["trouble"];
  /** Quarks' updates wait: a dot beside the mark, whose own look stays for
   * what needs the person now. */
  updates?: boolean;
  /** Where it is drawn, and how large at rest. */
  place: MarkPlace;
  /** Its menu fills the page under the title row (compact): home, the
   * page's root, rather than a panel dropping from it. */
  fills: boolean;
  /** Whether a finger holds the page: the page's one reading of its pointer
   * (`useCoarse` in `useFrame`), never one of the mark's own. */
  finger?: boolean;
  /** Where the page's Back reads whether home shows and opens it (`backStep`). */
  control?: RefObject<NucleusControl | null>;
  /** Out of sight while the first open's intro draws it, or the welcome
   * holds the screen: it paints nothing and takes no key until shown. */
  hidden?: boolean;
  /** Whether it opens its menu: not while the first open has the screen,
   * whose cards hang under it, since what the menu opens shows to no one. */
  menu?: boolean;
  /** Entering an empty screen opens the menu; the person can then close it. */
  empty?: boolean;
  /** Where its menu fills the page, whether it showed as the page started
   * (`WindowArea.home`), and where it keeps it showing or not. */
  kept?: { readonly shown: boolean; keep(shown: boolean): void } | undefined;
  /** Tapped twice, it opens the menu. */
  command: CommandKey;
  /** A letter typed in the menu, which closes for what finds things; home has
   * its own search, where the letter goes. */
  onType?: (letter: string) => void;
  /** What dictation is doing, which turns it into a star. */
  dictation: MarkState["dictation"];
  /** How loud the person speaks now (0–1), while dictation listens. */
  voice: () => number;
}) {
  const [opened, setOpen] = useState(() => kept?.shown ?? false);
  const open = menu && opened;
  const shown = open;
  const automatic = useRef(false);
  // As the page starts, home kept showing shows whatever is open behind it.
  const starting = useRef(kept?.shown ?? false);
  useEffect(() => {
    const keptShowing = starting.current;
    starting.current = false;
    if (keptShowing) return;
    if (empty && menu) {
      automatic.current = true;
      setOpen(true);
    } else if (!menu) {
      automatic.current = false;
      setOpen(false);
    } else if (!fills) {
      automatic.current = false;
      setOpen(false);
    }
  }, [empty, menu, fills]);
  const keep = useEffectEvent((now: boolean) => kept?.keep(now));
  // Kept again as the page turns compact, which the menu may have come or gone before.
  useEffect(() => {
    if (fills) keep(opened);
  }, [opened, fills]);
  const [hovering, setHovering] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const nucleus = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLSpanElement>(null);
  const { width } = place;
  const inRow = place.canvas.left !== null;
  useMoveToRow(nucleus, art, inRow);
  const state: MarkState = {
    working,
    waiting,
    notified,
    trouble,
    pointing: hovering || shown,
    dictation,
  };
  const growth = growthFor(state);
  const box = markLayout(width, 1).canvas;
  const hit = place.hit(growth);
  // Under a finger it rests at rest, a phone's battery and its scrolling's
  // frames kept: it moves while an agent works, something waits for the
  // person, or dictation listens. With a mouse it moves as ever.
  usePaintedMark(canvas, {
    palette,
    width,
    shape: shapeFor(state),
    ink: inkFor(state),
    growth,
    hidden,
    resting: finger && !working && !waiting && dictation === undefined,
    voice,
  });

  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);
  // The page's Back reads it as it is when Back comes, and opens it as the mark does.
  const isShown = useEffectEvent(() => shown);
  useEffect(() => {
    if (!control) return;
    control.current = {
      shown: () => isShown(),
      show: () => {
        automatic.current = false;
        setOpen(true);
      },
      close: () => {
        automatic.current = false;
        setOpen(false);
      },
    };
    return () => {
      control.current = null;
    };
  }, [control]);
  // The command key tapped twice opens its menu from anywhere in the window,
  // and closes it again; while it is out of sight, it isn't there to open.
  useEffect(() => {
    if (hidden || !menu) return;
    return listenForDoubleTap(window, command.key, () => {
      if (open) return close();
      automatic.current = false;
      setOpen(true);
    });
  }, [command, open, close, hidden, menu]);
  // While open: a press elsewhere closes it, and so does Escape anywhere
  // while nothing opened over it.
  // Filling the page it is home, the page's root: Escape closes it, the page's Back never does.
  useEscapeLayer(close, open, undefined, { root: fills });
  useEffect(() => {
    // Home is the page: what lies over it, a card that arrived, is no press elsewhere.
    if (!open || fills) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, fills]);
  // Opened, its first item takes the focus; shown for an empty screen, only
  // a focus nothing holds, so one a card gave back to the mark stays there.
  useEffect(() => {
    if (!shown) return;
    const held = document.activeElement;
    if (!automatic.current || !held || held === document.body)
      panel.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [shown]);
  // Every arrow moves: the menu is rows, an item alone or the items a
  // `data-menu-row` holds side by side.
  const onMenuKey = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    // Home's search has its own keys.
    if (event.target instanceof HTMLInputElement) return;
    // A letter typed anywhere in the menu starts a search with it; the space
    // bar still presses the focused item.
    const letter =
      event.key.length === 1 &&
      event.key !== " " &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing;
    // Home's search is in it: the letter goes there as it is typed.
    if (letter && fills) return panel.current?.querySelector("input")?.focus();
    if (letter && onType) {
      event.preventDefault();
      close();
      onType(event.key);
      return;
    }
    if (!isArrow(event.key)) return;
    event.preventDefault();
    const rows: HTMLElement[][] = [];
    let last: Element | undefined;
    for (const item of event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")) {
      const row = item.closest("[data-menu-row]") ?? item;
      if (row === last) rows.at(-1)?.push(item);
      else rows.push([item]);
      last = row;
    }
    const row = rows.findIndex((items) => items.includes(document.activeElement as HTMLElement));
    const from =
      row < 0
        ? { row: 0, col: 0 }
        : { row, col: rows[row]?.indexOf(document.activeElement as HTMLElement) ?? 0 };
    const to = menuStep(
      rows.map((items) => items.length),
      from,
      event.key,
      (index) => {
        const chosen = rows[index]?.findIndex(
          (item) => item.getAttribute("aria-checked") === "true",
        );
        return chosen === undefined || chosen < 0 ? undefined : chosen;
      },
    );
    rows[to.row]?.[to.col]?.focus();
  };
  // Tabbing out of the menu closes it, as a press elsewhere does; focus going
  // to the mark leaves that to the mark's own click, which closes it.
  const onMenuBlur = (event: FocusEvent<HTMLFieldSetElement>) => {
    const to = event.relatedTarget as Node | null;
    // Home is the page: a card that takes the focus, or a keyboard put away, leaves it.
    if (fills) return;
    if (!panel.current?.contains(to) && to !== button.current) setOpen(false);
  };

  return (
    <>
      <div
        ref={nucleus}
        className="nucleus"
        data-place={inRow ? "row" : "stage"}
        style={{
          width: box.width,
          height: box.height,
          // It starts where the pointer's room does, the art drawn from its
          // canvas's top above or below: the room's edge, its focus ring's, is
          // then one offset on the page. At a page zoom each offset is snapped
          // to a layout unit, and two added could put the ring a fraction
          // outside the row.
          top: place.canvas.top + hit.top,
          ...(place.canvas.left === null ? {} : { left: place.canvas.left }),
        }}
      >
        <span ref={art} className="nucleus-art" aria-hidden="true" style={{ top: -hit.top }}>
          <canvas ref={canvas} style={{ width: box.width, height: box.height }} />
        </span>
        <Tooltip
          label={label}
          shortcut={{
            label: `${command.label} ${command.label}`,
            keys: `${command.key} ${command.key}`,
          }}
        >
          <button
            ref={button}
            type="button"
            className="nucleus-mark"
            aria-label={label}
            aria-haspopup={menu ? "menu" : undefined}
            aria-expanded={menu ? shown : undefined}
            // Out of sight, the keyboard doesn't reach it either.
            tabIndex={hidden ? -1 : undefined}
            style={{ top: 0, width: hit.width, height: hit.height }}
            onPointerEnter={() => setHovering(true)}
            onPointerLeave={() => setHovering(false)}
            onClick={() => {
              automatic.current = false;
              if (menu) setOpen((value) => !value);
            }}
          />
        </Tooltip>
        {updates && !hidden && (
          <span
            className="nucleus-updates-dot"
            aria-hidden="true"
            style={{ top: `calc(50% - ${hit.top}px)`, right: place.dotInset }}
          />
        )}
      </div>
      {shown && (
        // The menu itself is inside, beside what a menu can't hold, such as a search field.
        <fieldset
          ref={panel}
          tabIndex={-1}
          className="nucleus-panel matter-glass"
          data-fills={fills || undefined}
          style={
            fills
              ? undefined
              : ({
                  top: place.drop,
                  ...(place.hang === null ? {} : { "--panel-left": `${place.hang}px` }),
                } as CSSProperties)
          }
          onKeyDown={onMenuKey}
          onBlur={onMenuBlur}
        >
          {children(close)}
        </fieldset>
      )}
    </>
  );
}

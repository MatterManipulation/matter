import { Tooltip } from "@matter/ui";
import { holdFrom, useEscapeLayer } from "@matter/ui/host";
import {
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type ThemePalette, themeVariables } from "../sdk/appearance.ts";
import { moveFocus } from "../ui/focus-back.ts";
import { tabStops } from "../ui/tab-stops.ts";
import { markNow, onFrames } from "./clock.ts";
import type { CommandKey } from "./command-key.ts";
import { listenForDoubleTap } from "./double-tap.ts";
import { type MarkPainter, markPainter } from "./mark-painter.ts";
import { barMark, type MarkPlace } from "./mark-place.ts";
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
  settled,
  shapeFor,
  streamInks,
  turnTo,
} from "./nucleus-streams.ts";
import { heldByDialog } from "./shortcuts/listener.ts";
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

/** Whether the person is in this window. A web page in it that holds the focus
 * takes it from Matter's own page, and still counts. Left from such a page, the
 * window counts until Matter's page has had the focus again: nothing tells it. */
const inWindow = () => document.hasFocus() || document.activeElement?.localName === "webview";
function hearFocus(heard: () => void): () => void {
  // On its way down: a web page's own focus doesn't bubble.
  window.addEventListener("focus", heard, true);
  window.addEventListener("blur", heard, true);
  return () => {
    window.removeEventListener("focus", heard, true);
    window.removeEventListener("blur", heard, true);
  };
}

/** Paints the mark on `canvas`, `width` wide at rest: its shape, ink and
 * growth flowing from what it shows now, up to MARK_FPS frames a second, and
 * only while it isn't `hidden` and the window shows; `pausing`, only until
 * each change has flowed; under reduced motion, or `resting`, it paints each
 * change once. */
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
    pausing = false,
    voice,
    lost,
    onLost,
  }: {
    palette: ThemePalette;
    width: number;
    shape: Shape;
    ink: Ink;
    growth: number;
    hidden?: boolean;
    /** Drawn still, as under reduced motion: nothing moves it now. */
    resting?: boolean;
    /** Once what changes has flowed, it stops as it is, and goes on from there after. */
    pausing?: boolean;
    /** How loud the person speaks now (0–1), which a star's flares follow. */
    voice?: () => number;
    /** How many canvases GPU resets have ended; `onLost` counts one, and the next is `canvas`. */
    lost: number;
    onLost: () => void;
  },
) {
  const still = useStill() || resting;
  const ratio = usePixelRatio();
  const streams = useRef(createStreams(markNow()));
  const inks = useThemeInks(palette);
  // One painter for each canvas's life: a canvas keeps the context it first gave.
  const painter = useRef<MarkPainter | null>(null);
  const repaint = useRef(() => {});
  // The mark's own time: `behind` the window's by as long as it has stood
  // paused, and standing still since `paused`.
  const time = useRef<{ behind: number; paused?: number }>({ behind: 0 });
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const made = markPainter(target, onLost);
    painter.current = made;
    repaint.current();
    return () => {
      made.dispose();
      painter.current = null;
    };
  }, [canvas, lost, onLost]);
  // What it shows follows what Matter is doing, flowing from where it is;
  // still, it paints each change once. Turning to what it already shows changes nothing.
  useEffect(() => {
    const { behind, paused } = time.current;
    // Out of sight it is back on the window's time, which the intro hands it over on.
    time.current = {
      behind: hidden ? 0 : paused === undefined ? behind : behind + markNow() - paused,
    };
    const now = () => (time.current.paused ?? markNow()) - time.current.behind;
    turnTo(streams.current, { shape, ink, growth }, now());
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
      draw(now(), true);
      return;
    }
    // Held still, every shape is drawn at one moment, so a redraw (a hover,
    // another size or theme) changes only what changed.
    repaint.current = () => draw(still ? 0 : now());
    repaint.current();
    if (still) return;
    const pause = () => {
      if (!pausing || !settled(streams.current, now())) return false;
      time.current = { ...time.current, paused: markNow() };
      return true;
    };
    if (pause()) return;
    const stop = onFrames(MARK_FPS, () => {
      draw(now());
      if (pause()) stop();
    });
    return stop;
  }, [inks, width, ratio, still, shape, ink, growth, hidden, pausing, voice]);
}

/** What the page's Back and card actions ask of the mark: whether home shows,
 * to show it, or to close it when explicitly opening a window from over it. */
export interface NucleusControl {
  shown(): boolean;
  show(): void;
  close(): void;
}

/** As the first open ends, the mark moves from the stage to its place in the
 * title row (in the hand, the bar), from where it was drawn and as large, once. */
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
 * The mark's art going to the open bar and back home again, `inBar` its place
 * over the bar: placed there at full size at once, it glides from home by
 * transform alone; going home it glides back the same way and only then is
 * drawn home again (`home()`), so no small canvas is ever drawn large.
 * Reopened midway, it turns from where it is. Still, it simply moves.
 */
function useGlideToBar(
  nucleus: RefObject<HTMLDivElement | null>,
  art: RefObject<HTMLSpanElement | null>,
  { inBar, open, lift }: { inBar: boolean; open: boolean; lift: number },
  home: () => void,
) {
  const done = useEffectEvent(home);
  // How far above the nucleus's box its art starts at home (its hit's top).
  const above = useEffectEvent(() => lift);
  const glide = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const element = art.current;
    // Where it is now, mid-glide or not; then, the glide gone, its own place.
    const now = element && glide.current ? getComputedStyle(element).transform : "none";
    glide.current?.cancel();
    glide.current = null;
    const box = nucleus.current?.getBoundingClientRect();
    if (!inBar || !element || !box) return;
    if (motionStill()) return open ? undefined : done();
    const bar = element.getBoundingClientRect();
    if (bar.width === 0) return open ? undefined : done();
    const atHome = `translate(${box.left - bar.left}px, ${box.top - above() - bar.top}px) scale(${box.width / bar.width})`;
    const from = now !== "none" ? now : open ? atHome : "none";
    const going = element.animate(
      [
        { transformOrigin: "0 0", transform: from },
        { transformOrigin: "0 0", transform: open ? "none" : atHome },
      ],
      {
        duration: motionMs("--matter-motion-move", 220),
        easing: motionToken("--matter-ease-move") || "ease-in-out",
        fill: open ? "none" : "forwards",
      },
    );
    glide.current = going;
    if (!open) going.onfinish = () => done();
  }, [nucleus, art, inBar, open]);
}

/** In the hand the windows under home take no keys and are read to no one: it
 * shows in their place. They are back in the draw that puts it away, before a
 * window it opened takes the focus. */
function useHomeHolds(open: boolean) {
  useLayoutEffect(() => {
    const workspace = open && document.querySelector<HTMLElement>(".matter-workspace");
    if (!workspace) return;
    workspace.inert = true;
    return () => {
      workspace.inert = false;
    };
  }, [open]);
}

/**
 * What the open bar holds: the windows under it take no keys (`inert`), so
 * their web pages give up the focus too (web-pages-engine.ts); and where the
 * focus was before it opened (`noteFocus`, called as it opens, before
 * anything of it takes the focus), given back as it closes when the person
 * put it away (`focusBack`) and nothing but the mark took the focus meanwhile.
 */
function useBarHolds(open: boolean, mark: RefObject<HTMLButtonElement | null>) {
  const before = useRef<HTMLElement | null>(null);
  const focusBack = useRef(false);
  const workspace = useRef<HTMLElement | null>(null);
  const releaseWorkspace = useCallback(() => {
    if (workspace.current) workspace.current.inert = false;
    workspace.current = null;
  }, []);
  const noteFocus = useCallback(() => {
    const held = document.activeElement;
    before.current ??= held instanceof HTMLElement ? held : null;
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    workspace.current = document.querySelector<HTMLElement>(".matter-workspace");
    if (workspace.current) workspace.current.inert = true;
    return () => {
      // Gone by now, the bar left the focus nowhere, unless something took it.
      releaseWorkspace();
      const was = before.current;
      const back = focusBack.current;
      before.current = null;
      focusBack.current = false;
      if (!back) return;
      // After the commit, which gives the focus back to what held it as the
      // commit began, the mark pressed to close it among them; the mark's
      // focus is still the bar's to give.
      queueMicrotask(() => {
        const held = document.activeElement;
        const free = !held || held === document.body || held === mark.current;
        if (was?.isConnected && free) was.focus();
      });
    };
  }, [open, releaseWorkspace, mark]);
  return { noteFocus, focusBack, releaseWorkspace };
}

/**
 * Matter's mark, and its menu: streams of particles at the start of the title
 * row (on the stage, hanging from its middle, while the first open holds the
 * screen; `place`). What Matter is doing shapes
 * them (a spiral galaxy at rest, a black hole while the agent works, a pulsar
 * while something waits for the person, a star flaring with the voice while
 * dictation listens) and whether it needs the person colours them; the
 * pointer on it, or its menu open, makes it larger. Click opens `children`:
 * on a desktop the bar, centred over the windows, which a scrim dims, the
 * mark's art gliding to over it (`useGlideToBar`) while its button and what
 * hangs from it stay in the row; filling a compact page, home. With no window
 * or card up, it opens by itself, the bar without its scrim, and can be
 * closed as usual. It moves up to MARK_FPS frames a second, only while it is
 * shown, and stops where it is while nothing happens and the person is in
 * another window; under reduced motion it holds each shape still. In the hand
 * it sits in the bar at the page's foot: a press goes home, and at home back to
 * the window that was in front; held, it opens the open windows (`onHold`).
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
  dictation,
  voice,
  onHold,
}: {
  palette: ThemePalette;
  /** Its accessible name, with what needs the person if anything does. */
  label: string;
  /** What it opens, given `close`, which closes it as the person puts it away
   * (Escape, a press outside, its keys again: on a desktop the focus goes
   * back where it was), and `handOver`, which closes it for what it opened,
   * leaving the focus to that. */
  children: (close: () => void, handOver: () => void) => ReactNode;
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
  /** What dictation is doing, which turns it into a star. */
  dictation: MarkState["dictation"];
  /** How loud the person speaks now (0–1), while dictation listens. */
  voice: () => number;
  /** In the hand, what holding it opens. */
  onHold?: (() => void) | undefined;
}) {
  const [opened, setOpen] = useState(() => kept?.shown ?? false);
  // Whether the bar showing is the empty stage's, untouched: the first word
  // typed in it makes it the person's.
  const automatic = useRef(false);
  // That bar goes in the same draw the stage stops being empty (a window or a
  // card came), so what came finds no field holding the focus; the person's
  // stays.
  const open = menu && opened && (fills || empty || !automatic.current);
  // Not filling the page, its menu is the bar: centred over the windows, the
  // art over it while it is open and until it is home again.
  const barred = !fills;
  const button = useRef<HTMLButtonElement>(null);
  const { noteFocus, focusBack, releaseWorkspace } = useBarHolds(barred && open, button);
  useHomeHolds(!barred && open && place.at === "bar");
  // As the page starts, home kept showing shows whatever is open behind it.
  const starting = useRef(kept?.shown ?? false);
  const filled = useRef(fills);
  useEffect(() => {
    const keptShowing = starting.current;
    const wasHome = filled.current;
    starting.current = false;
    filled.current = fills;
    if (keptShowing) return;
    if (empty && menu) {
      automatic.current = true;
      noteFocus();
      setOpen(true);
    } else if (!menu || (!fills && (automatic.current || wasHome))) {
      // Home, as the page widens, goes too.
      automatic.current = false;
      setOpen(false);
    }
  }, [empty, menu, fills, noteFocus]);
  const keep = useEffectEvent((now: boolean) => kept?.keep(now));
  // Kept again as the page turns compact, which the menu may have come or gone before.
  useEffect(() => {
    if (fills) keep(opened);
  }, [opened, fills]);
  const [hovering, setHovering] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const [inBar, setInBar] = useState(false);
  if (barred && open && !inBar) setInBar(true);
  if (!barred && inBar) setInBar(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lost, onLost] = useReducer((count: number) => count + 1, 0);
  const nucleus = useRef<HTMLDivElement>(null);
  const art = useRef<HTMLSpanElement>(null);
  const { width } = place;
  const inRow = place.at !== "stage";
  const inHand = place.at === "bar";
  useMoveToRow(nucleus, art, inRow);
  const state: MarkState = {
    working,
    waiting,
    notified,
    trouble,
    // In its circle in the hand it keeps its size.
    pointing: (hovering || open) && !inHand,
    dictation,
  };
  const growth = growthFor(state);
  const box = markLayout(width, 1).canvas;
  const hit = place.hit(growth);
  const bar = barMark();
  useGlideToBar(nucleus, art, { inBar, open, lift: hit.top }, () => setInBar(false));
  // Under a finger it rests at rest, a phone's battery and its scrolling's
  // frames kept: it moves while an agent works, something waits for the
  // person, or dictation listens. With a mouse it moves as ever while the
  // person is in the window, and pauses at rest while they are in another:
  // each frame of it costs Chromium a whole frame of the page.
  const atRest = !working && !waiting && dictation === undefined;
  const here = useSyncExternalStore(hearFocus, inWindow);
  usePaintedMark(canvas, {
    palette,
    width: inBar ? bar.width : width,
    shape: shapeFor(state),
    ink: inkFor(state),
    growth,
    hidden,
    resting: finger && atRest,
    pausing: !here && atRest,
    voice,
    lost,
    onLost,
  });

  // Put away, home gives the focus to the mark; the bar gives it back where
  // it was before it opened (`useBarHolds`).
  const close = useCallback(() => {
    if (barred) focusBack.current = true;
    setOpen(false);
    if (!barred) moveFocus(button.current);
  }, [barred, focusBack]);
  const handOver = useCallback(() => {
    if (!barred) return close();
    focusBack.current = false;
    releaseWorkspace();
    setOpen(false);
  }, [barred, close, releaseWorkspace, focusBack]);
  const putAway = useEffectEvent(close);
  // The page's Back reads it as it is when Back comes, and opens it as the mark does.
  const isShown = useEffectEvent(() => open);
  useEffect(() => {
    if (!control) return;
    control.current = {
      shown: () => isShown(),
      show: () => {
        automatic.current = false;
        noteFocus();
        setOpen(true);
      },
      close: () => {
        automatic.current = false;
        putAway();
      },
    };
    return () => {
      control.current = null;
    };
  }, [control, noteFocus]);
  // The command key tapped twice opens its menu from anywhere in the window,
  // and closes it again; while it is out of sight, it isn't there to open.
  useEffect(() => {
    if (hidden || !menu) return;
    return listenForDoubleTap(window, command.key, () => {
      if (open) return close();
      // Not behind a dialog over all of Matter, a confirmation's or another's.
      if (heldByDialog(document.activeElement, { bar: true })) return;
      automatic.current = false;
      noteFocus();
      setOpen(true);
    });
  }, [command, open, close, hidden, menu, noteFocus]);
  // While open: a press elsewhere closes it, and so does Escape anywhere
  // while nothing opened over it.
  // Filling the page it is home, the page's root: Escape closes it, the page's Back never does.
  // The bar's field takes Escape itself: it goes back from a row's actions first.
  // In the hand with no window to go back to, home stays.
  const leave = () => (inHand && empty ? undefined : close());
  useEscapeLayer(leave, open && !barred, undefined, { root: fills });
  useEffect(() => {
    // Home is the page: what lies over it, a card that arrived, is no press elsewhere.
    if (!open || fills) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || button.current?.contains(target)) return;
      // The bar is gone before this press's mousedown, which would move the
      // focus to what lay under it: it goes back where it was instead.
      if (barred) {
        const keep = (press: MouseEvent) => press.preventDefault();
        document.addEventListener("mousedown", keep, { capture: true, once: true });
        setTimeout(() => document.removeEventListener("mousedown", keep, true));
      }
      close();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, fills, close, barred]);
  // Opened, its first item that can be pressed takes the focus; shown for an
  // empty screen, only a focus nothing holds, so one a card gave back to the
  // mark stays there.
  useEffect(() => {
    // The bar's field takes it as it opens.
    if (!open || barred) return;
    const held = document.activeElement;
    if (!automatic.current || !held || held === document.body)
      moveFocus(
        panel.current?.querySelector<HTMLElement>(
          inHand ? '[role="menuitem"]:not(:disabled, [aria-disabled="true"])' : '[role="menuitem"]',
        ),
      );
  }, [open, barred, inHand]);
  // Every arrow moves: the menu is rows, an item alone or the items a
  // `data-menu-row` holds side by side.
  const onMenuKey = (event: KeyboardEvent<HTMLElement>) => {
    // Taken already: by the field (Tab asking Matter), or by a menu open over
    // the bar, whose letters move in it.
    if (event.isDefaultPrevented()) return;
    // Tab goes round inside the bar, which holds the keys while it is open.
    if (barred && event.key === "Tab") {
      const stops = tabStops(event.currentTarget);
      if (document.activeElement === (event.shiftKey ? stops[0] : stops.at(-1))) {
        event.preventDefault();
        (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
      }
      return;
    }
    // The search field, home's or the bar's, has its own keys.
    if (event.target instanceof HTMLInputElement) return;
    // A letter typed anywhere in the menu goes to the search field, home's or
    // the bar's, as it is typed; the space bar still presses the focused item.
    const letter =
      event.key.length === 1 &&
      event.key !== " " &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.nativeEvent.isComposing;
    if (letter) return panel.current?.querySelector("input")?.focus();
    if (!isArrow(event.key)) return;
    event.preventDefault();
    const rows: HTMLElement[][] = [];
    let last: Element | undefined;
    // In the bar, the menu under its field.
    const items = barred ? ".nucleus-menu button:not(:disabled)" : "button:not(:disabled)";
    for (const item of event.currentTarget.querySelectorAll<HTMLElement>(items)) {
      const row = item.closest("[data-menu-row]") ?? item;
      if (row === last) rows.at(-1)?.push(item);
      else rows.push([item]);
      last = row;
    }
    const row = rows.findIndex((items) => items.includes(document.activeElement as HTMLElement));
    // Up from the bar's first row is its field again.
    if (barred && row === 0 && event.key === "ArrowUp")
      return panel.current?.querySelector("input")?.focus();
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
  const held = inHand &&
    menu &&
    onHold && {
      onTouchStart: (event: ReactTouchEvent<HTMLElement>) => holdFrom(event, onHold),
      // A phone's own answer to a long press, which would come over the windows.
      onContextMenu: (event: { preventDefault(): void }) => event.preventDefault(),
    };
  // The bar closes only as it is put away: a press on what takes no focus in
  // it (its padding, a heading) gives the focus back to its field, and
  // another app taking the keyboard leaves it as it was.
  const onBarBlur = (event: FocusEvent<HTMLElement>) => {
    if (event.relatedTarget) return;
    const bar = panel.current;
    setTimeout(() => {
      if (bar?.isConnected && document.activeElement === document.body)
        bar.querySelector<HTMLElement>("input")?.focus();
    });
  };

  return (
    <>
      <div
        ref={nucleus}
        className="nucleus"
        data-place={place.at}
        data-bar={inBar || undefined}
        // In the hand its circle is the bar's own, placed by its styles.
        style={
          inHand
            ? undefined
            : {
                width: box.width,
                height: box.height,
                // It starts where the pointer's room does, the art drawn from its
                // canvas's top above or below: the room's edge, its focus ring's, is
                // then one offset on the page. At a page zoom each offset is snapped
                // to a layout unit, and two added could put the ring a fraction
                // outside the row.
                top: place.canvas.top + hit.top,
                // On the stage, centred across: by its left alone, so the art over
                // the bar, fixed, is placed by the page and not by this box.
                left: place.canvas.left ?? `calc(50% - ${box.width / 2}px)`,
              }
        }
      >
        <span
          ref={art}
          className="nucleus-art"
          aria-hidden="true"
          data-bar={inBar || undefined}
          style={
            inBar
              ? {
                  width: bar.canvas.width,
                  height: bar.canvas.height,
                  top: `calc(var(--matter-bar-top) - ${bar.above}px)`,
                  left: `calc(50% - ${bar.canvas.width / 2}px)`,
                }
              : inHand
                ? {
                    top: `calc(50% + ${place.canvas.top}px)`,
                    left: `calc(50% + ${place.canvas.left}px)`,
                  }
                : { top: -hit.top }
          }
        >
          <canvas
            key={lost}
            ref={canvas}
            style={inBar ? bar.canvas : { width: box.width, height: box.height }}
          />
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
            aria-haspopup={menu ? (barred ? "dialog" : "menu") : undefined}
            aria-expanded={menu ? open : undefined}
            // Out of sight, the keyboard doesn't reach it either.
            tabIndex={hidden ? -1 : undefined}
            style={inHand ? undefined : { top: 0, width: hit.width, height: hit.height }}
            {...held}
            onPointerEnter={() => setHovering(true)}
            onPointerLeave={() => setHovering(false)}
            // Where the focus is before the press gives it to the mark.
            onPointerDown={() => {
              if (!open) noteFocus();
            }}
            onClick={() => {
              automatic.current = false;
              if (!menu) return;
              if (open) return leave();
              noteFocus();
              setOpen(true);
            }}
          />
        </Tooltip>
        {/* Over the bar, the bar's own button says the updates. */}
        {updates && !hidden && !inBar && (
          <span
            className="nucleus-updates-dot"
            aria-hidden="true"
            style={inHand ? undefined : { top: `calc(50% - ${hit.top}px)`, right: place.dotInset }}
          />
        )}
      </div>
      {open && barred && (
        <>
          {/* What is open dims behind it; an empty stage has nothing to dim. */}
          {!empty && <div className="bar-scrim" aria-hidden="true" />}
          <div
            ref={panel as RefObject<HTMLDivElement | null>}
            className="bar matter-glass"
            role="dialog"
            aria-modal="true"
            aria-label="Open or ask Matter"
            data-matter-bar=""
            onKeyDown={onMenuKey}
            onBlur={onBarBlur}
            onInput={() => {
              automatic.current = false;
            }}
          >
            {children(close, handOver)}
          </div>
        </>
      )}
      {open && !barred && (
        // The menu itself is inside, beside what a menu can't hold, such as a search field.
        <fieldset
          ref={panel as RefObject<HTMLFieldSetElement | null>}
          tabIndex={-1}
          className="nucleus-panel matter-glass"
          data-fills=""
          onKeyDown={onMenuKey}
        >
          {children(close, handOver)}
        </fieldset>
      )}
    </>
  );
}

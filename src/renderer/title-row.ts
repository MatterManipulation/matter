import type { Appearance } from "../sdk/appearance.ts";
import type { WindowRect } from "../sdk/windows.ts";
import { STAGE_PADDING } from "./window-layout.ts";

/** The height of every window's header. */
export const WINDOW_HEADER_HEIGHT = 36;
/** The band for the system's buttons and Matter's mark. Tiled headers use
 * it only when every top-row header fits whole; otherwise it stays a clear
 * strip above all windows, as it does for Floating. */
export const TITLE_ROW_HEIGHT = STAGE_PADDING + WINDOW_HEADER_HEIGHT;
/** The middle of the top row's headers, which the lights and the mark sit on. */
export const TITLE_ROW_MIDDLE = STAGE_PADDING + WINDOW_HEADER_HEIGHT / 2;
/** The part of the title row the headers and the mark are centred in: under
 * the stage's margin, a header's height; in compact, the whole row, which is
 * the head of the window in front. */
export const rowBand = (compact: boolean) =>
  compact
    ? { top: 0, height: TITLE_ROW_HEIGHT }
    : { top: STAGE_PADDING, height: WINDOW_HEADER_HEIGHT };
/** A Mac's traffic lights, in points from the window's top left: where
 * Electron puts the first (`trafficLightPosition`), how far the three reach
 * (each 14 pt, 23 pt apart on macOS 26, measured from a screenshot), and how tall. */
const MAC_LIGHTS = { x: 16, width: 60, height: 14 } as const;
/** The space between what sits in the row and the next thing in it. */
const ROW_GAP = 10;
/** Clear space between a header's controls and an end overlay; its hairline sits inside it. */
export const ROW_SYSTEM_GAP = 16;

/** Compact density is a whole-window zoom, so every quark scales with the shell. */
export const pageZoom = (density: Appearance["density"]) => (density === "compact" ? 0.9 : 1);

/** Where Electron puts a Mac's traffic lights, in points: centred on the top
 * row's headers as the page's zoom draws them. */
export const macLightsPosition = (zoom: number) => ({
  x: MAC_LIGHTS.x,
  y: Math.round(TITLE_ROW_MIDDLE * zoom - MAC_LIGHTS.height / 2),
});

/** Keep the overlay at the row's height. Centring its icons needs 60 px,
 * whose native hit area takes presses below the row; the 6 px offset stays. */
export const systemButtonsHeight = (zoom: number) => Math.round(TITLE_ROW_HEIGHT * zoom);

/** The part of the title row clear of what the system draws in it, in CSS
 * pixels from the window's left edge. */
export interface TitleRowRoom {
  left: number;
  right: number;
}

/** The title row's room in a window `width` CSS pixels wide: past a Mac's
 * traffic lights (none in native full screen), or the overlay's title bar
 * area elsewhere, which leaves out the system's buttons at whichever end it
 * draws them (the whole row while it shows none). */
export function titleRowRoom(
  width: number,
  system:
    | { mac: true; zoom: number; fullScreen: boolean }
    | { mac: false; area: { x: number; width: number } | null },
): TitleRowRoom {
  if (system.mac)
    return {
      left: system.fullScreen
        ? 0
        : Math.min(width, (MAC_LIGHTS.x + MAC_LIGHTS.width) / system.zoom),
      right: width,
    };
  const { area } = system;
  if (!area || area.width <= 0) return { left: 0, right: width };
  return { left: Math.max(0, area.x), right: Math.min(width, area.x + area.width) };
}

/** Where Matter's mark starts in the row: past what the system draws at the
 * row's start, or where a window's header starts its title where it draws
 * none; in compact, the row's own inset, as there is no margin. */
export const rowMarkLeft = (room: TitleRowRoom, compact: boolean) =>
  room.left > 0 ? room.left + ROW_GAP : compact ? COMPACT_ROW_INSET : STAGE_PADDING + 14;
/** How far the compact row keeps what it holds from the page's sides. */
const COMPACT_ROW_INSET = 12;

/** The part of the row a window's header may use, in CSS pixels from the
 * window's left edge: from past what sits at the row's start (the lights, the
 * mark, ending at `taken`) to short of the system's
 * buttons at its end. */
export const rowEnds = (room: TitleRowRoom, taken: number, width: number) => ({
  start: Math.max(room.left, taken) + ROW_GAP,
  end: room.right - (room.right < width ? ROW_SYSTEM_GAP : 0),
});
export type RowEnds = ReturnType<typeof rowEnds>;

/** How far a window's header keeps its title and controls in from each side,
 * when its header is in the title row: clear of what the row holds at its
 * ends. None for a header lower down, which nothing of the row covers. */
export function headerInsets(
  rect: WindowRect,
  ends: RowEnds,
): { start: number; end: number } | undefined {
  if (rect.y >= TITLE_ROW_HEIGHT) return undefined;
  return {
    start: Math.max(0, ends.start - rect.x),
    end: Math.max(0, rect.x + rect.width - ends.end),
  };
}

/** Ten 24 px buttons (sidebar, Back, right panel, three quark actions and
 * four window controls), a 16 px title, ten 2 px gaps and 8 px end padding.
 * Back and the right panel stay in the budget too: 240 + 16 + 20 + 8 = 284. */
export const HEADER_ROOM_MIN = 284;
/** What a header led by its own Close, Minimize and Focus (`buttonsFirst`,
 * `.floating-window-own`) needs beyond `HEADER_ROOM_MIN`, which counts those
 * buttons already: the group's 10 px after it and -6 px before it, and the
 * 6 px a sidebar toggle or back arrow after it no longer pulls in. */
export const LEADING_BUTTONS_EXTRA = 10;
/** Decide from the hypothetical in-row layout, never the drawn rectangles:
 * every top header fits in the row, or all keep below it. */
export function fitTitleRow(
  tiled: boolean,
  hypothetical: readonly WindowRect[],
  bare: RowEnds,
  buttonsFirst = false,
) {
  const least = HEADER_ROOM_MIN + (buttonsFirst ? LEADING_BUTTONS_EXTRA : 0);
  const top = hypothetical.filter((rect) => rect.y < TITLE_ROW_HEIGHT);
  const headers =
    tiled &&
    top.length > 0 &&
    top.every((rect) => {
      const inset = headerInsets(rect, bare);
      return rect.width - (inset?.start ?? 0) - (inset?.end ?? 0) >= least;
    });
  return { headers, topInset: headers ? STAGE_PADDING : TITLE_ROW_HEIGHT, bare };
}
export type TitleRowFit = ReturnType<typeof fitTitleRow>;

/** The least a compact window's pill keeps under a finger, beside the mark:
 * the list's glyph, the title's first words, the computer's icon and the room
 * round them. */
const PILL_LEAST = 232;

/** How wide the mark's shapes may be in compact: what the row leaves past its
 * start and the pill at its least. */
export const compactMarkRoom = (room: TitleRowRoom) =>
  room.right - rowMarkLeft(room, true) - ROW_GAP - PILL_LEAST;

/** Compact, the one window's head is a pill in the title row. */
export const fitCompactRow = (bare: RowEnds): TitleRowFit => ({
  headers: true,
  topInset: 0,
  bare,
});

/** The small bar at its widest (waiting.css), and with a question's two rows. */
const CARD = { width: 560, height: 84 } as const;
/** What a header keeps at each end: its title's first words, its buttons. */
const HEADER_END = 220;
/** Where the small bar starts in compact, over the row. */
export const COMPACT_CARD_TOP = 2;

/** How far down the page the small bar starts, centred across: in the title
 * row's middle, over a header only where that header keeps its title and its
 * buttons beside it, and otherwise under every header it would cover, or
 * under what the row itself holds at its ends (`row`). */
export function cardTop(windows: readonly WindowRect[], row: RowEnds, width: number): number {
  const left = (width - CARD.width) / 2;
  const right = left + CARD.width;
  const inRow = left >= row.start && right <= row.end;
  const top = inRow ? STAGE_PADDING - 1 : TITLE_ROW_HEIGHT + 6;
  const covered = windows.filter(
    (rect) =>
      rect.y < top + CARD.height &&
      rect.x < right &&
      rect.x + rect.width > left &&
      (rect.x + HEADER_END > left || rect.x + rect.width - HEADER_END < right),
  );
  return Math.max(top, ...covered.map((rect) => rect.y + WINDOW_HEADER_HEIGHT + 6));
}

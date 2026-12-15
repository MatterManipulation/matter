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
/** The middle of that band, which the mark and what stands beside it sit on. */
export const rowMiddle = (compact: boolean) => {
  const band = rowBand(compact);
  return band.top + band.height / 2;
};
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

/** How far across the row the mark reaches before a header starts: on a Mac
 * its shapes at rest (`mark.end`), unchanged; off a Mac, where Close leads
 * the header right after it, at least its canvas's end less `ROW_GAP` so
 * larger mark sizes still keep the updates dot clear of Close. */
export const rowMarkTaken = (mark: { end: number; canvasEnd: number }, buttonsFirst: boolean) =>
  buttonsFirst ? Math.max(mark.end, mark.canvasEnd - ROW_GAP) : mark.end;

/** The part of the row a window's header may use, in CSS pixels from the
 * window's left edge: from past what sits at the row's start (the lights, the
 * mark and what stands beside it, ending at `taken`) to short of the system's
 * buttons at its end. */
export const rowEnds = (room: TitleRowRoom, taken: number, width: number) => ({
  start: Math.max(room.left, taken) + ROW_GAP,
  end: room.right - (room.right < width ? ROW_SYSTEM_GAP : 0),
});
export type RowEnds = ReturnType<typeof rowEnds>;

/** Reserve only what is in the row. A card hanging below it has no width here. */
export const rowWithChip = (bare: RowEnds, width: number): RowEnds => ({
  ...bare,
  start: bare.start + (width > 0 ? width + ROW_GAP : 0),
});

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
 * buttons already: beside the mark its 10 px after it and 4 px before it
 * (keeping Close clear of the mark's updates dot), and the 6 px a sidebar
 * toggle or back arrow after it no longer pulls in. */
export const LEADING_BUTTONS_EXTRA = 20;
/** A 14 px sign, two 8 px insets and its two 1 px borders. */
export const ROW_CHIP_SIGN = 32;
/** Room for words beside the request counter, Previous/Next and Later.
 * Below this budget the chip keeps its sign and full tooltip. */
export const ROW_CHIP_WORDS_MIN = 224;

/** Decide from the hypothetical in-row layout, never the drawn rectangles:
 * every top header fits with the chip at its sign, or all keep below the row.
 * What the chip may use then comes from the first header's remaining room. */
export function fitTitleRow(
  tiled: boolean,
  hypothetical: readonly WindowRect[],
  bare: RowEnds,
  buttonsFirst = false,
) {
  const least = HEADER_ROOM_MIN + (buttonsFirst ? LEADING_BUTTONS_EXTRA : 0);
  const top = hypothetical.filter((rect) => rect.y < TITLE_ROW_HEIGHT);
  const roomIn = (rect: WindowRect, ends: RowEnds) => {
    const inset = headerInsets(rect, ends);
    return rect.width - (inset?.start ?? 0) - (inset?.end ?? 0);
  };
  const sign = { ...bare, start: bare.start + ROW_CHIP_SIGN + ROW_GAP };
  const headers = tiled && top.length > 0 && top.every((rect) => roomIn(rect, sign) >= least);
  const first = top.reduce<WindowRect | undefined>(
    (left, rect) => (!left || rect.x < left.x ? rect : left),
    undefined,
  );
  const budget = headers && first ? roomIn(first, bare) - least - ROW_GAP : bare.end - bare.start;
  const width = Math.max(ROW_CHIP_SIGN, budget);
  const words = width >= ROW_CHIP_WORDS_MIN;
  const chipWidth = words ? width : ROW_CHIP_SIGN;
  return {
    headers,
    topInset: headers ? STAGE_PADDING : TITLE_ROW_HEIGHT,
    bare,
    chip: { maxWidth: chipWidth, words },
  };
}
export type TitleRowFit = ReturnType<typeof fitTitleRow>;

/** The least a compact window's pill keeps under a finger, beside the mark and
 * an ask's sign: the list's glyph, the title's first words, the computer's
 * icon and the room round them. */
const PILL_LEAST = 232;

/** How wide the mark's shapes may be in compact: what the row leaves past its
 * start, an ask's sign and the pill at its least. */
export const compactMarkRoom = (room: TitleRowRoom) =>
  room.right - rowMarkLeft(room, true) - ROW_GAP - ROW_CHIP_SIGN - ROW_GAP - PILL_LEAST;

/** Compact, the one window's head is a pill in the title row: the chip beside
 * the mark has what the pill's least leaves, which on a phone is its sign. */
export function fitCompactRow(bare: RowEnds): TitleRowFit {
  const width = Math.max(ROW_CHIP_SIGN, bare.end - bare.start - PILL_LEAST - ROW_GAP);
  const words = width >= ROW_CHIP_WORDS_MIN;
  return {
    headers: true,
    topInset: 0,
    bare,
    chip: { maxWidth: words ? width : ROW_CHIP_SIGN, words },
  };
}

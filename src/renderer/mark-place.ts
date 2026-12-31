import { MARK_SIZE } from "../sdk/appearance.ts";
import type { SeatPlace } from "./mark-seat.ts";
import {
  markFoot,
  markHit,
  markLayout,
  STAGE_MARK_DROP,
  STAGE_MARK_WIDTH,
} from "./nucleus-streams.ts";
import {
  COMPACT_CARD_TOP,
  compactMarkRoom,
  rowBand,
  TITLE_ROW_HEIGHT,
  type TitleRowRoom,
  WINDOW_HEADER_HEIGHT,
} from "./title-row.ts";

/** Where Matter's mark is drawn, in CSS pixels on the page: on the stage, top
 * centre, while the first open holds the screen; in the hand, in a circle at
 * the start of the bar at the page's foot; in the title row, at its start and
 * as wide as Settings says, everywhere else. */
export interface MarkPlace {
  at: "stage" | "row" | "bar" | "card";
  width: number;
  /** Its canvas's top left; on the stage, its top, centred across; in the bar,
   * from the middle of its circle, which the page's styles place (nucleus.css). */
  canvas: { left: number | null; top: number };
  /** The pointer's room on the canvas, for a growth, centred across it. */
  hit(growth: number): { top: number; width: number; height: number };
  /** How far inside the canvas's right edge the updates dot sits, so its right
   * edge aligns with the mark's own end (`end`) at every mark size. */
  dotInset: number;
  /** Where the first open's cards start under it; in the hand, the small bar's
   * under a window's head. */
  drop: number;
}

/** How wide the mark is drawn in the row: as Settings says, but in compact
 * only while the fullest head still fits beside it (`compactMarkRoom`), and
 * past that the widest that does. The setting keeps its value. */
export function shownMarkWidth(size: number, room: TitleRowRoom, compact: boolean): number {
  if (!compact) return size;
  const most = compactMarkRoom(room);
  let width = size;
  while (width > MARK_SIZE.min && markLayout(width, 1).extent.width > most) width -= 1;
  return width;
}

/** The mark on the stage, hanging from the top centre of the page. */
export function stageMark(): MarkPlace & { middle: number } {
  const { canvas, extent, centre } = markLayout(STAGE_MARK_WIDTH, 1);
  return {
    at: "stage",
    width: STAGE_MARK_WIDTH,
    canvas: { left: null, top: 0 },
    hit: (growth) => markHit(STAGE_MARK_WIDTH, growth, TITLE_ROW_HEIGHT),
    dotInset: Math.round((canvas.width - extent.width) / 2),
    drop: STAGE_MARK_DROP,
    /** How far down the page its shapes' middle is. */
    middle: centre.y,
  };
}

/** The mark in the title row, `width` wide (`MARK_SIZE`), its shapes starting at `left`: their extent at
 * rest centred on the middle of the row's band (`rowBand`), the canvas's
 * spare room overflowing the row unseen. Pointed at, it grows outward and
 * downward from there. */
export function rowMark(
  left: number,
  width: number,
  compact: boolean,
): MarkPlace & {
  /** Its shapes' middle on the page. */
  middle: { x: number; y: number };
  /** Where its shapes end across at rest, which what stands beside it starts after. */
  end: number;
} {
  const band = rowBand(compact);
  const middle = band.top + band.height / 2;
  const { canvas, extent, centre, unit } = markLayout(width, 1);
  // The shapes' middle sits a little under the centre the layout gives,
  // which centres them on the row.
  const top = Math.round(middle - (centre.y + unit * 0.04));
  const canvasLeft = Math.round(left - (canvas.width - extent.width) / 2);
  const end = left + extent.width;
  const canvasEnd = canvasLeft + canvas.width;
  return {
    at: "row",
    width,
    canvas: { left: canvasLeft, top },
    // The whole header's height, as wide as the shapes.
    hit: (growth) => ({
      top: band.top - top,
      width: markLayout(width, growth).extent.width,
      height: band.height,
    }),
    dotInset: canvasEnd - end,
    middle: { x: left + extent.width / 2, y: middle },
    // Under the row, and under its shapes grown at their largest.
    drop: Math.max(TITLE_ROW_HEIGHT + 6, Math.round(top + markFoot(width) + 6)),
    end,
  };
}

/** How wide the mark is drawn in the hand: its shapes 46 px across, clear of
 * its circle's edge even on its side, where that is 44 (`--matter-bar`). */
const HAND_MARK_WIDTH = 43;
/** The bar in the hand, as the page's styles draw it (`--matter-bar`, dock.css):
 * how far it keeps from the page's sides and foot, and how tall it is upright. */
const HAND_BAR = { side: 12, foot: 8, height: 52 } as const;
/** How far down the page a window's head reaches in the hand: a list's, the taller. */
const HAND_HEAD = 56;

/** The middle of the mark's circle in the hand, from the page's left. */
export const HAND_MARK_MIDDLE = HAND_BAR.side + HAND_BAR.height / 2;
/** Under this a page gives its window's head and the mark away (compact.css). */
const HEADLESS_PAGE = 180;

/** Where the small bar starts in the hand, on a page `height` tall: under the
 * window's head, or, over home or with no head to keep clear of, at the top. */
export function handCardTop(height: number, home: boolean): number {
  if (height < HEADLESS_PAGE) return COMPACT_CARD_TOP;
  return home ? HAND_BAR.foot : HAND_HEAD + HAND_BAR.foot;
}

/** The mark in the hand, in the bar at the foot of a page `height` tall. */
export function handMark(height: number): MarkPlace & { middle: { x: number; y: number } } {
  const { canvas, extent, centre, unit } = markLayout(HAND_MARK_WIDTH, 1);
  return {
    at: "bar",
    width: HAND_MARK_WIDTH,
    canvas: { left: -canvas.width / 2, top: -Math.round(centre.y + unit * 0.04) },
    hit: () => ({ top: 0, width: HAND_BAR.height, height: HAND_BAR.height }),
    dotInset: Math.round((canvas.width - extent.width) / 2),
    drop: handCardTop(height, false),
    middle: {
      x: HAND_MARK_MIDDLE,
      y: height - HAND_BAR.foot - HAND_BAR.height / 2,
    },
  };
}

/** How wide the mark is drawn in a card's place for it (`.mark-card-seat`):
 * one that asks shows it as a pulsar, whose thin beam wants more of it. */
const SEAT_MARK_WIDTH = { asks: 54, tells: 38 } as const;

/** The mark in the place a card keeps for it, its shapes centred on it: as
 * tall to a press as the card's head. */
export function seatMark(seat: SeatPlace): MarkPlace {
  const width = SEAT_MARK_WIDTH[seat.asks ? "asks" : "tells"];
  const { canvas, extent, centre, unit } = markLayout(width, 1);
  const top = Math.round(seat.y - (centre.y + unit * 0.04));
  return {
    at: "card",
    width,
    canvas: { left: Math.round(seat.x - canvas.width / 2), top },
    hit: (growth) => ({
      top: seat.y - WINDOW_HEADER_HEIGHT / 2 - top,
      width: markLayout(width, growth).extent.width,
      height: WINDOW_HEADER_HEIGHT,
    }),
    dotInset: Math.round((canvas.width - extent.width) / 2),
    drop: seat.y + WINDOW_HEADER_HEIGHT / 2,
  };
}

/** How wide the mark is drawn over the bar: its shapes, grown, about 245 px
 * across, as the drawing has them (Screens, "bar-open"). */
const BAR_MARK_WIDTH = 176;

/** The mark over the open bar, centred across: its canvas, and how far above
 * the bar's top (`--matter-bar-top`, nucleus.css) that canvas starts, so its
 * shapes grown at their largest end a little over the bar. */
export function barMark(): {
  width: number;
  canvas: { width: number; height: number };
  above: number;
} {
  const { canvas } = markLayout(BAR_MARK_WIDTH, 1);
  return {
    width: BAR_MARK_WIDTH,
    canvas,
    above: Math.round(markFoot(BAR_MARK_WIDTH) + 26),
  };
}

/** How far the mark leans as it warps (`useWarp`), in CSS pixels, to the
 * right: `out` of the spot it leaves, and `into` the one it opens at, which it
 * starts that much short of. */
export interface WarpLean {
  out: number;
  into: number;
}

/** The lean from one spot to another, each its middle across the page and how
 * wide the mark is drawn there: half the mark, or a quarter of the way where
 * that is less, so it never looks like a move. */
export function warpLean(
  from: { x: number; width: number },
  to: { x: number; width: number },
): WarpLean {
  const across = to.x - from.x;
  const lean = ({ width }: { width: number }) =>
    Math.sign(across) * Math.min(width / 2, Math.abs(across) / 4);
  return { out: lean(from), into: lean(to) };
}

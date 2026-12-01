// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

/** Fewer of the person's messages than this draw no rail. */
export const RAIL_LEAST = 2;

/** The rail's ticks are this many pixels apart, until the run would outgrow
 * its room, when they close up to fit it. */
const RAIL_PITCH = 8;

/** How tall the run of ticks is: an even pitch, never taller than its room
 * leaves after the arrows above and below it. */
export const railHeight = (count: number): string =>
  `min(${Math.max(1, (count - 1) * RAIL_PITCH)}px, calc(100% - 48px))`;

/** Where a tick sits down the run, as a percentage: the first at the top, the last at the foot. */
export function railTop(index: number, count: number): number {
  if (count <= 1) return 0;
  return (Math.max(0, Math.min(index, count - 1)) / (count - 1)) * 100;
}

/** The tick nearest a pointer at `y` over a run `height` tall from `top`. */
export function railIndexAt(count: number, top: number, height: number, y: number): number {
  if (count <= 1 || height <= 0) return 0;
  const along = Math.max(0, Math.min(1, (y - top) / height));
  return Math.round(along * (count - 1));
}

/** How long a tick is drawn, as a share of its full length, by how many
 * ticks away from the pointer it is: the nearest longest. */
export function railSwell(distance: number | undefined): number {
  if (distance === 0) return 1;
  if (distance === 1) return 0.667;
  if (distance === 2) return 0.417;
  return 0.333;
}

/**
 * What the rail marks, from where each turn starts in the conversation (in
 * pixels from its top; `undefined` for one above those drawn) and the part
 * in view: the turns some of which is on screen, and the one the person is
 * at, which the arrows step from: the first whose message is on screen, else
 * the one being read.
 */
export function railReading(
  starts: readonly (number | undefined)[],
  view: { top: number; bottom: number; end: number },
): { shown: boolean[]; current: number | undefined } {
  let current: number | undefined;
  let found = false;
  const shown = starts.map((start, index) => {
    // A turn runs until the next one starts, the last one to the end.
    const end = starts[index + 1] ?? view.end;
    if (!found) {
      if (start === undefined || start < view.top) current = index;
      else {
        found = true;
        if (start < view.bottom) current = index;
      }
    }
    return start !== undefined && start < view.bottom && end > view.top;
  });
  return { shown, current };
}

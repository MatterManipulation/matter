/** CSS pixels per art pixel on a small stage, where the other sizes crop the art. */
export const SMALL_PIXEL = 3;

/** A stage with a side under this many CSS pixels is small, as Deep time's is. */
const SMALL_SIDE = 600;

/** Whether a stage is a phone's size, by its own shape. */
export const smallStage = ({ width, height }: { width: number; height: number }) =>
  Math.min(width, height) < SMALL_SIDE;

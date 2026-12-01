import type { LiveFrame } from "../sdk/live-frame.ts";
import { applyImmutable, type Op } from "./delta/index.ts";

/**
 * Reads one subscription's frames into its values: each frame's value, with
 * every row a delta didn't touch kept as the same object. A frame out of
 * order, a delta before the snapshot or an operation that doesn't apply throws:
 * what it had is no longer current, and the subscription is lost.
 */
export function frameReader() {
  let seq = -1;
  let value: unknown;
  return (frame: LiveFrame): unknown => {
    if (frame.seq !== seq + 1) throw new Error(`Frame ${frame.seq} came after ${seq}`);
    if ((frame.seq === 0) !== "value" in frame)
      throw new Error("A subscription starts with its value, once");
    seq = frame.seq;
    value = "value" in frame ? frame.value : applyImmutable(value, frame.ops as readonly Op[]);
    return value;
  };
}

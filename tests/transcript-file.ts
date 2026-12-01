import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import type { Entry, TranscriptFile } from "../src/home/transcript.ts";
import { TranscriptFileFailure } from "../src/home/transcript.ts";

/** A transcript file in memory that can refuse writes, as a full disk would;
 * `refusingWhole` refuses only a rewrite, which needs room for a second copy. */
export function memoryFile(text = "") {
  const file = {
    text,
    refusing: false,
    refusingWhole: false,
    refusingCut: false,
  };
  const value: TranscriptFile = {
    read: Stream.suspend(() => Stream.fromIterable([file.text])),
    append: Effect.fn(function* (more) {
      if (file.refusing)
        return yield* new TranscriptFileFailure({
          cause: new Error("ENOSPC: no space left on device"),
        });
      file.text += more;
    }),
    truncate: Effect.fn(function* (bytes) {
      if (file.refusingCut)
        return yield* new TranscriptFileFailure({ cause: new Error("EACCES: permission denied") });
      file.text = Buffer.from(file.text).subarray(0, bytes).toString();
    }),
    replace: Effect.fn(function* (pieces) {
      const whole = [...pieces].join("");
      if (file.refusing || file.refusingWhole)
        return yield* new TranscriptFileFailure({
          cause: new Error("ENOSPC: no space left on device"),
        });
      file.text = whole;
    }),
  };
  return { file, value };
}

export const line = (entry: Entry) => `${JSON.stringify(entry)}\n`;

/** A write the disk refused: the person reads that the conversation wasn't
 * saved, and what the disk said is the report. */
export const WRITE_FAILED = {
  code: "TRANSCRIPT_WRITE_FAILED",
  message: expect.not.stringContaining("ENOSPC"),
  detail: { report: expect.stringContaining("ENOSPC") },
};

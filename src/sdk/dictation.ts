import type { DictationKeyChoice } from "./dictation-schema.ts";
import type { Problem } from "./problems.ts";

export type { DictationKeyChoice, RecordingFailure } from "./dictation-schema.ts";

/** The longest a take records: at this, it writes what it heard. */
export const DICTATION_MAX_SECONDS = 300;
/** The rate the window records at and the engine reads. */
export const DICTATION_SAMPLE_RATE = 16_000;
/** While a take listens, the card shows what the engine makes of its last
 * this many seconds, read again about once a second. */
export const DICTATION_PREVIEW_SECONDS = 20;
/** The speech model's size, which the first hold asks to download, and as people read it. */
export const DICTATION_MODEL_BYTES = 486_280_096;
export const DICTATION_MODEL_MEGABYTES = Math.round(DICTATION_MODEL_BYTES / 1_000_000);

/** The failure of a microphone the system refused: its settings are the way on. */
export const MICROPHONE_REFUSED = "DICTATION_MICROPHONE_REFUSED";

/** Which Option (Alt off a Mac) dictates, or none. */
export const DICTATION_KEYS = ["either", "left", "right", "off"] as const;

/** The speech model on this machine. */
export type DictationModel =
  | { kind: "absent" }
  | { kind: "downloading"; received: number }
  | { kind: "present" }
  | { kind: "failed"; problem: Problem };

/** What the card at the focused field shows. A take is one recording, from
 * the press that starts it to its write. */
export type DictationCard =
  | { kind: "none" }
  /** The model as it stands, after a hold that needed it: an offer to
   * download it, its download, or that it is ready. */
  | { kind: "model" }
  /** The window records while it shows this take. `handsFree`: a double-tap
   * started it, and the next press of the key writes. `heard`: the words so
   * far, as the last preview read them; the field gets the final text. */
  | { kind: "listening"; take: string; handsFree: boolean; heard?: string }
  | { kind: "writing"; take: string }
  /** A moment's word about a take that wrote nothing. */
  | { kind: "note"; note: "heard-nothing" | "secret-field" }
  /** What was heard, which the field may not have taken: `moved`, focus left
   * the field it started in; `refused`, the field took no text; `interrupted`,
   * a shortcut or leaving Matter ended the take; `unanswered`, the field's
   * page didn't say, so it may have gone in. The window offers to copy it. */
  | {
      kind: "unwritten";
      text: string;
      why: "moved" | "refused" | "interrupted" | "unanswered";
    }
  /** What stopped a take; `MICROPHONE_REFUSED` has the system's settings as its way on. */
  | { kind: "failed"; problem: Problem };

/** Dictation as main publishes it to Matter's window. `key`: the setting,
 * or why it couldn't be read, which leaves dictation off. */
export interface DictationState {
  card: DictationCard;
  model: DictationModel;
  key: { choice: DictationKeyChoice } | { problem: Problem };
  /** False once the engine said this machine has no build of it (Windows on
   * Arm): nothing offers dictation then. Unknown until it is first asked. */
  available: boolean;
}

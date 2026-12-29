import * as Schema from "effect/Schema";
import { DICTATION_KEYS } from "./dictation.ts";

/** How the window's recording failed: denied permission, no device, or another failure. */
export const recordingFailureSchema = Schema.Literals(["denied", "no-device", "failed"]);
export type RecordingFailure = typeof recordingFailureSchema.Type;
export const dictationKeySchema = Schema.Literals(DICTATION_KEYS);
export type DictationKeyChoice = typeof dictationKeySchema.Type;

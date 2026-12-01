import type { Answers } from "../door/dispatch.ts";
import type { Dictation } from "./dictation.ts";
import type { DictationDesk } from "./dictation-desk.ts";

/** Dictation's requests from Matter's window: the mic and the microphone's
 * settings are the desk's, which knows the field the person is in; the rest
 * the server's. */
export function registerDictationIpc(
  answer: Answers<never>["answer"],
  dictation: Dictation["Service"],
  desk: DictationDesk["Service"],
) {
  answer("matter.dictation.snapshot", () => dictation.view);
  answer("matter.dictation.download", () => dictation.downloadModel);
  answer("matter.dictation.cancelDownload", () => dictation.cancelDownload);
  answer("matter.dictation.removeModel", () => dictation.removeModel);
  answer("matter.dictation.setKey", (key) => dictation.setKey(key));
  answer("matter.dictation.dismiss", () => dictation.dismiss);
  answer("matter.dictation.toggle", () => desk.toggle);
  // A system that won't open them is unexpected, as it always was.
  answer("matter.dictation.openMicrophoneSettings", () => desk.microphoneSettings);
  answer("matter.dictation.recorded", (take, pcm) => dictation.recorded(take, pcm));
  answer("matter.dictation.preview", (take, pcm) => dictation.preview(take, pcm));
  answer("matter.dictation.recordingFailed", (take, why) => dictation.recordingFailed(take, why));
}

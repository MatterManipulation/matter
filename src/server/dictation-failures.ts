// Every way dictation fails, each with its code and words, one class each.
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { MICROPHONE_REFUSED } from "../sdk/dictation.ts";

/** No build of the speech library for this system. */
export class DictationUnavailable extends matterFailure<DictationUnavailable>()(
  "DICTATION_UNAVAILABLE",
  { message: "Dictation doesn't work on this computer." },
) {}

export class EngineFailed extends matterFailure<EngineFailed>()("DICTATION_ENGINE_FAILED", {
  fields: { report: Schema.String },
  message: "Dictation couldn't start on this computer.",
  // The speech library's prebuilt Windows build needs Microsoft's C++
  // runtime 14.40 or newer, which not every Windows has.
  guidance: () =>
    process.platform === "win32"
      ? "Install Microsoft's latest Visual C++ Redistributable (x64) from aka.ms/vs/17/release/vc_redist.x64.exe, then hold the key again."
      : undefined,
  agentGuidance: "Matter's log has what the speech engine said.",
}) {}

export class EngineStopped extends matterFailure<EngineStopped>()("DICTATION_ENGINE_STOPPED", {
  fields: { report: Schema.String },
  message: "Dictation stopped unexpectedly.",
  guidance: "Hold the key again to start it.",
}) {}

export class NotMadeOut extends matterFailure<NotMadeOut>()("DICTATION_FAILED", {
  fields: { report: Schema.String },
  message: "Dictation couldn't make out the recording.",
}) {}

export class NotRecorded extends matterFailure<NotRecorded>()("DICTATION_NOT_RECORDED", {
  message: "Matter didn't get the recording.",
  guidance: "Hold the key again.",
}) {}

export class NoMicrophone extends matterFailure<NoMicrophone>()("DICTATION_NO_MICROPHONE", {
  fields: { device: Schema.Literals(["missing", "unopened"]) },
  message: ({ device }) =>
    device === "missing" ? "No microphone found." : "The microphone couldn't be opened.",
  guidance: "Check that one is connected and on, then hold the key again.",
}) {}

export class MicrophoneRefused extends matterFailure<MicrophoneRefused>()(MICROPHONE_REFUSED, {
  message: "Matter isn't allowed to use the microphone.",
  guidance: () =>
    process.platform === "win32"
      ? "Allow it in Settings → Privacy & security → Microphone, then hold the key again."
      : process.platform === "darwin"
        ? "Allow it in System Settings → Privacy & Security → Microphone, then hold the key again."
        : "Allow Matter to use the microphone in your system's sound or privacy settings, then hold the key again.",
}) {}

export class ModelUnreadable extends matterFailure<ModelUnreadable>()(
  "DICTATION_MODEL_UNREADABLE",
  {
    fields: { report: Schema.String },
    message: "The speech model can't be read.",
    guidance: "Remove it in Settings → Dictation and download it again.",
  },
) {}

export class DownloadFailed extends matterFailure<DownloadFailed>()("DICTATION_DOWNLOAD_FAILED", {
  fields: { report: Schema.String },
  message: "The speech model couldn't be downloaded",
  guidance: "Check the connection and try again.",
}) {}

/** The disk refused the model as it arrived: full, or for another reason. */
export class ModelUnsaved extends matterFailure<ModelUnsaved>()("DICTATION_MODEL_UNSAVED", {
  fields: { report: Schema.String },
  message: "The speech model couldn't be saved",
  guidance: "Check there is enough free disk space, then try again.",
}) {}

/** The engine that may hold the model open couldn't be verified gone: the
 * model stays, as removing a file in use could leave half of it. */
export class EngineNotStopped extends matterFailure<EngineNotStopped>()(
  "DICTATION_ENGINE_NOT_STOPPED",
  {
    fields: { report: Schema.String },
    message: "The speech engine couldn't be stopped, so the model wasn't removed.",
    guidance: "Restart Matter, then remove the model again.",
  },
) {}

/** How the engine fails a caller. */
export type EngineFailure = DictationUnavailable | EngineFailed | EngineStopped;

import { type Platform, platformOf } from "../platforms.ts";

/** Pushes to main at most this often: the conversation paints at this rate anyway. */
export const EMIT_MS = 100;
/** How long a quark's agent stays connected with nothing to do: an engine
 * process each would otherwise pile up, one per conversation. */
export const REST_MS = 10 * 60_000;

export const platform: Platform =
  platformOf(process.platform, process.arch) ??
  (() => {
    throw new Error(`Matter's agent doesn't run on ${process.platform}-${process.arch}`);
  })();
// The engines and their sign-ins run as themselves, never as Electron's Node.
const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
export const env = inherited;
/** The same, as an engine's launch takes it: only the variables that are set. */
export const engineEnv: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [[name, value]])),
);

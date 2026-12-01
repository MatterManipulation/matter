import * as Duration from "effect/Duration";
import * as Option from "effect/Option";

/** A quark's limits. Queue time counts toward a call's deadline. Long-lived work
 * returns its identity promptly and reports progress through its service's state. */
export const QUARK_LIMITS = {
  activationMs: 10_000,
  /** A call's deadline unless its method or tool declares its own; a state
   * with an input has as long to open. */
  callMs: 30_000,
  /** The most states with an input a run has open at once, each input one. */
  follows: 64,
  /** The longest deadline a method or tool may declare (`timeoutMs`, `within`): an hour. */
  callMaxMs: 3_600_000,
  /** The most a call's result may be, as JSON bytes; a subscription's snapshot isn't one. */
  resultBytes: 4_194_304,
  /** The most an agent's tool answer may be in text: more fills its context to
   * no use, and clients set larger answers aside (Claude Code, past about 50 KB).
   * A card tool's structured result counts toward it, as the agent reads it
   * too; its images count only toward `resultBytes`. */
  agentResultBytes: 65_536,
  /** The most pictures a call's result may attach; each counts toward `resultBytes`. */
  images: 8,
  /** The most of a call's input and result, together as JSON, that its card
   * keeps; past it the card says it was too large, and the agent's answer is
   * unchanged. */
  cardDataBytes: 32_768,
  /** Commands one quark holds at once (`Processes.command`). */
  commands: 32,
  /** PTYs one quark holds at once (`Processes.pty`), apart from its commands:
   * protects memory: each helper uses about 50 MB besides its program. */
  ptys: 32,
  /** A PTY's size, in character cells each way. */
  ptyCells: { min: 1, max: 1_000 },
  /** Output a PTY holds ahead of the quark's reads; past it the program waits.
   * Its input has no number: it takes one write at a time. */
  ptyOutputAheadBytes: 131_072,
  /** The most code points of a call's line (`describe`); a longer one is cut. */
  describedMax: 120,
} as const;

/** The host's own times and queues, which no quark is written against: Matter
 * tunes them as it needs. */
export const HOST_LIMITS = {
  /** How long Matter waits for an engine's options. */
  agentOptionsMs: 60_000,
  /** How long Matter waits for a tool's `describe` of a call before its
   * approval goes on without the line. The approval never waits on it. */
  describeMs: 2_000,
  /** How long a quark's secret request waits for Matter's answer. */
  secretRequestMs: 10_000,
  /** The most secret requests of one quark waiting at once. */
  pendingSecretRequests: 32,
  /** How long a stopping process has before it is ended. */
  shutdownMs: 5_000,
} as const;

/** A call's deadline: what its method or tool declares (`timeoutMs`,
 * `within`), else the default. */
export const deadlineOf = (declared: number | undefined): number => declared ?? QUARK_LIMITS.callMs;

/** A method's declared deadline in whole milliseconds, up to the hour a call
 * may run: what its manifest records, and so what the host and `startQuark`
 * apply (`deadlineOf`). Throws for one past it, which the build refuses. */
export function timeoutMs(timeout: Duration.Input, what: string): number {
  const ms = Option.getOrUndefined(Option.map(Duration.fromInput(timeout), Duration.toMillis));
  if (ms === undefined || !Number.isInteger(ms) || ms < 1 || ms > QUARK_LIMITS.callMaxMs)
    throw new Error(
      `${what}'s timeout is whole milliseconds up to an hour (${QUARK_LIMITS.callMaxMs} ms): ${JSON.stringify(timeout)} ${ms === undefined ? "isn't a duration" : `is ${ms} ms`}`,
    );
  return ms;
}

/** The most text one field of a message between Matter's processes carries;
 * a longer one fails its message whole. */
export const WIRE_TEXT_MAX = 8_000;

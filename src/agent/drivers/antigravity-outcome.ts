// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/acp/AntigravityTurnOutcome.ts
import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { TurnEnd } from "./engine.ts";

/**
 * Antigravity reports quota exhaustion via `stopReason: "refusal"` or an error
 * step hidden behind an ordinary `end_turn`. Its native session database
 * (`<profile>/conversations/<sessionId>.db`) records each turn's steps, so
 * Matter reads only steps added during the current prompt, read-only, from
 * this session's own unlinked database. Without that evidence, a typed
 * `refusal` still fails the turn as a usage limit.
 */

/** CORTEX_STEP_TYPE_ERROR_MESSAGE in the native trajectory. */
const ERROR_STEP_TYPE = 17;
/** The error text leads the payload; a Go stack trace follows it. */
const MAX_ERROR_PAYLOAD_BYTES = 16_384;
/** A conversation's ID, which names a database file: never a path. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The Go harness's rendering of a Google API error. */
const API_ERROR =
  /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
/** Antigravity 1.5 with a Google account writes "STATUS (code NNN): message". */
const STATUS_ERROR = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u;
const QUOTA_EXHAUSTED = /\breason:QUOTA_EXHAUSTED\b/;

/** Structured Go-rendered proto fields on Google API error details. */
const RESET_TIMESTAMP = /\bquotaResetTimeStamp:([^\s\]]+)/;
const RESET_DELAY = /\bquotaResetDelay:((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]])/;
/** `google.rpc.RetryInfo`, which rate limits carry instead of a quota reset. */
const RETRY_DELAY = /\bretryDelay:((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]])/;

/**
 * Prose heuristic for Antigravity 1.5 error notices that state the reset delay
 * only in message text (e.g. `"... Resets in 4m42s."`), used only when the
 * structured `quotaResetTimeStamp`, `quotaResetDelay` and `RetryInfo.retryDelay`
 * fields are absent.
 */
const PROSE_RESETS_IN_HEURISTIC =
  /\bResets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?!\w|\.\d)/;

const GO_DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;
const GO_DURATION_UNIT_MS: Readonly<Record<string, number>> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

export interface NativeStep {
  readonly type: number;
  readonly payload: Uint8Array | null;
}

export interface ResetReading {
  readonly resetsAt: number;
  readonly source: "structured" | "heuristic";
}

export interface QuotaFailure {
  readonly end: Extract<TurnEnd, { outcome: "failed" }>;
  readonly resetSource?: "structured" | "heuristic";
}

function goDurationMs(delay: string): number {
  let delayMs = 0;
  for (const [, amount, unit] of delay.matchAll(GO_DURATION_PART))
    delayMs += Number(amount) * (GO_DURATION_UNIT_MS[unit ?? ""] ?? 0);
  return delayMs;
}

/** Prose heuristic fallback when Antigravity 1.5 omits structured reset fields. */
export function proseResetDelayHeuristic(text: string): number | undefined {
  const delay = PROSE_RESETS_IN_HEURISTIC.exec(text)?.[1];
  if (delay === undefined) return undefined;
  const delayMs = goDurationMs(delay);
  return delayMs > 0 ? delayMs : undefined;
}

/**
 * Reads a quota reset time (epoch ms) from a native error step payload.
 * Structured proto fields (`quotaResetTimeStamp`, `quotaResetDelay`,
 * `RetryInfo.retryDelay`) take precedence over the `proseResetDelayHeuristic`.
 */
export function parseResetAt(text: string, nowMs: number | undefined): ResetReading | undefined {
  const timestamp = RESET_TIMESTAMP.exec(text)?.[1];
  if (timestamp !== undefined) {
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) return { resetsAt: parsed, source: "structured" };
  }
  if (nowMs === undefined) return undefined;
  const structuredDelay = RESET_DELAY.exec(text)?.[1] ?? RETRY_DELAY.exec(text)?.[1];
  if (structuredDelay !== undefined) {
    const delayMs = goDurationMs(structuredDelay);
    if (delayMs > 0) return { resetsAt: nowMs + delayMs, source: "structured" };
  }
  const heuristicMs = proseResetDelayHeuristic(text);
  if (heuristicMs !== undefined) return { resetsAt: nowMs + heuristicMs, source: "heuristic" };
  return undefined;
}

/** Reorders `STATUS_ERROR` capture groups to `API_ERROR`'s: [whole, httpStatus, message, status]. */
function statusError(text: string) {
  const match = STATUS_ERROR.exec(text);
  return match === null ? null : ([match[0], match[2], match[3], match[1]] as const);
}

/**
 * Classifies an Antigravity turn's quota / 429 / `RESOURCE_EXHAUSTED` outcome
 * from its ACP `stopReason` and the last native step added during the prompt.
 */
export function classifyQuotaOutcome(
  stopReason: string,
  step: NativeStep | undefined,
  nowMs: number | undefined,
): QuotaFailure | undefined {
  if (stopReason === "cancelled") return undefined;
  const errorText =
    step?.type === ERROR_STEP_TYPE
      ? new TextDecoder().decode(step.payload ?? new Uint8Array())
      : undefined;
  if (errorText === undefined && stopReason !== "refusal") return undefined;
  const text = errorText ?? "";
  const apiError = API_ERROR.exec(text) ?? statusError(text);
  const quota = stopReason === "refusal" || QUOTA_EXHAUSTED.test(text);
  const rateLimited =
    apiError !== null && (apiError[1] === "429" || apiError[3] === "RESOURCE_EXHAUSTED");
  if (!quota && !rateLimited) return undefined;
  const reset = parseResetAt(text, nowMs);
  const report = apiError
    ? `${apiError[3] ?? ""} (${apiError[1] ?? ""}): ${(apiError[2] ?? "").trim()}`
    : stopReason === "refusal"
      ? "Antigravity stopped with refusal (quota exhausted)"
      : "Antigravity stopped with QUOTA_EXHAUSTED";
  return {
    end: {
      outcome: "failed",
      cause: "usageLimit",
      ...(reset ? { resetsAt: reset.resetsAt } : {}),
      report,
    },
    ...(reset ? { resetSource: reset.source } : {}),
  };
}

const read = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => "unreadable" as const }).pipe(
    Effect.orElseSucceed(() => undefined),
  );

/** Proves `path` exists with the expected type and is not a symlink. */
async function unlinked(
  path: string,
  kind: "directory" | "file",
): Promise<{ readonly path: string; readonly info: Stats } | undefined> {
  const info = await lstat(path).catch(() => undefined);
  if (
    info === undefined ||
    info.isSymbolicLink() ||
    (kind === "file" ? !info.isFile() : !info.isDirectory())
  )
    return undefined;
  const resolved = await realpath(path).catch(() => undefined);
  return resolved === undefined ? undefined : { path: resolved, info };
}

/** Proves `<conversationsDir>/<sessionId>.db` is an unlinked file directly inside an unlinked directory. */
async function ownedDatabase(
  conversationsDir: string,
  fileName: string,
): Promise<{ readonly path: string; readonly info: Stats } | undefined> {
  const dir = await unlinked(conversationsDir, "directory");
  if (dir === undefined) return undefined;
  const target = join(dir.path, fileName);
  const file = await unlinked(target, "file");
  if (file === undefined || file.path !== target) return undefined;
  return file;
}

const readSteps = <A>(file: string, query: (database: DatabaseSync) => A) =>
  Effect.try({
    try: () => {
      const database = new DatabaseSync(file, { readOnly: true });
      try {
        database.exec("PRAGMA busy_timeout = 100");
        const hasSteps =
          database
            .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'")
            .get() !== undefined;
        return hasSteps ? query(database) : undefined;
      } finally {
        database.close();
      }
    },
    catch: () => "unreadable" as const,
  }).pipe(Effect.orElseSucceed(() => undefined));

const lastStepIndex = (database: DatabaseSync): number => {
  const row = database.prepare("SELECT max(idx) AS idx FROM steps").get() as
    | { idx?: unknown }
    | undefined;
  return typeof row?.idx === "number" ? row.idx : -1;
};

const lastStepAfter =
  (index: number) =>
  (database: DatabaseSync): NativeStep | undefined => {
    const row = database
      .prepare(
        `SELECT step_type AS type, substr(step_payload, 1, ?) AS payload
         FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1`,
      )
      .get(MAX_ERROR_PAYLOAD_BYTES, index) as { type?: unknown; payload?: unknown } | undefined;
    if (typeof row?.type !== "number") return undefined;
    return {
      type: row.type,
      payload: row.payload instanceof Uint8Array ? row.payload : null,
    };
  };

export type OutcomeCheck = (
  stopReason: string,
) => Effect.Effect<Extract<TurnEnd, { outcome: "failed" }> | undefined>;

/**
 * Snapshots the last step index of `sessionId`'s native SQLite database before
 * `session/prompt`, and returns a check to run when the prompt answers.
 * Only steps added during this prompt, in the same unlinked database file, are
 * read; when the database is absent, linked or unreadable, a typed `refusal`
 * still fails the turn as a usage limit.
 */
export const watchPromptOutcome = Effect.fn("Antigravity.watchPromptOutcome")(function* (
  conversationsDir: string,
  sessionId: string,
): Effect.fn.Return<OutcomeCheck> {
  const finish = (stopReason: string, step: NativeStep | undefined) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const classified = classifyQuotaOutcome(stopReason, step, nowMs);
      if (classified?.resetSource === "heuristic")
        yield* Effect.logDebug(
          "Antigravity quota reset time read via prose Resets in heuristic (no structured reset field)",
        );
      return classified?.end;
    });
  const typedOnly: OutcomeCheck = (stopReason) => finish(stopReason, undefined);
  if (!SESSION_ID.test(sessionId)) return typedOnly;
  const fileName = `${sessionId}.db`;
  const dir = yield* read(() => unlinked(conversationsDir, "directory"));
  if (dir === undefined) {
    const dirPresent = yield* read(() => lstat(conversationsDir));
    // A path that exists but isn't an unlinked directory is a symlink or foreign entry.
    if (dirPresent !== undefined) return typedOnly;
  }
  const existing =
    dir === undefined ? undefined : yield* read(() => ownedDatabase(dir.path, fileName));
  if (dir !== undefined && existing === undefined) {
    const filePresent = yield* read(() => lstat(join(dir.path, fileName)));
    // Exists as a symlink or non-file: refuse to read it.
    if (filePresent !== undefined) return typedOnly;
  }
  const startIndex =
    existing === undefined
      ? -1
      : yield* readSteps(existing.path, lastStepIndex).pipe(
          Effect.map((index) => index ?? undefined),
        );
  if (existing !== undefined && startIndex === undefined) return typedOnly;
  const baseline = startIndex ?? -1;
  return Effect.fn("Antigravity.checkPromptOutcome")(function* (stopReason: string) {
    const after = yield* read(() => ownedDatabase(conversationsDir, fileName));
    const sameFile =
      after !== undefined &&
      (existing === undefined ||
        (after.info.dev === existing.info.dev && after.info.ino === existing.info.ino));
    const last = sameFile ? yield* readSteps(after.path, lastStepAfter(baseline)) : undefined;
    return yield* finish(stopReason, last);
  });
});

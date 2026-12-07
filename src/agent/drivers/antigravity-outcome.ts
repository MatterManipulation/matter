// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/server/src/provider/acp/AntigravityTurnOutcome.ts
import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { TurnEnd } from "./engine.ts";

/**
 * Antigravity reports upstream API failures via `stopReason: "refusal"` or an
 * error step hidden behind an ordinary `end_turn`. Its native session database
 * (`<profile>/conversations/<sessionId>.db`) records each turn's steps, so
 * Matter reads only steps added during the current prompt, read-only, from
 * this session's own unlinked database. Without that evidence, a typed
 * `refusal` still fails the turn as a usage limit.
 */

/** CORTEX_STEP_TYPE_ERROR_MESSAGE in the native trajectory. */
const ERROR_STEP_TYPE = 17;
/** CORTEX_STEP_TYPE_PLANNER_RESPONSE: the model answered within this turn. */
const PLANNER_RESPONSE_STEP_TYPE = 15;
/** The error text leads the payload; a Go stack trace follows it. */
const MAX_ERROR_PAYLOAD_BYTES = 16_384;
/** A conversation's ID, which names a database file: never a path. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The Go harness's rendering of a Google API error. */
const API_ERROR =
  /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
/** Antigravity 1.5 with a Google account writes "STATUS (code NNN): message". */
const STATUS_ERROR = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u;
/** Details arrive as a Go map (`reason:QUOTA_EXHAUSTED`) or HTTP JSON (`"reason": "QUOTA_EXHAUSTED"`). */
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
/** Claude rejects a saved thinking block without a valid signature; every later
 * prompt on that session fails the same way until a fresh session starts. */
const INVALID_THINKING_SIGNATURE =
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/;
/** Newer Antigravity builds attach the HTTP JSON body to the error step. */
const ERROR_JSON_START = /\{\s*"error"\s*:/g;

const decodeJsonApiError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.Number,
        message: Schema.optionalKey(Schema.String),
        status: Schema.optionalKey(Schema.String),
      }),
    }),
  ),
);
const decodeVerificationError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.Literal(403),
        status: Schema.Literal("PERMISSION_DENIED"),
        details: Schema.Array(Schema.Unknown),
      }),
    }),
  ),
);
const decodeVerificationErrorInfo = Schema.decodeUnknownOption(
  Schema.Struct({
    "@type": Schema.Literal("type.googleapis.com/google.rpc.ErrorInfo"),
    domain: Schema.Literal("cloudcode-pa.googleapis.com"),
    reason: Schema.Literal("VALIDATION_REQUIRED"),
    metadata: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ validation_url: Schema.optionalKey(Schema.Unknown) })),
    ),
  }),
);

/** Structured Go-rendered proto or JSON fields on Google API error details. */
const RESET_TIMESTAMP = /\bquotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)/;
const RESET_DELAY =
  /\bquotaResetDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}])/;
/** `google.rpc.RetryInfo`, which rate limits carry instead of a quota reset. */
const RETRY_DELAY =
  /\bretryDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}])/;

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
  readonly reachedModel?: boolean;
}

export interface ResetReading {
  readonly resetsAt: number;
  readonly source: "structured" | "heuristic";
}

export interface OutcomeFailure {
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
 * Structured proto/JSON fields (`quotaResetTimeStamp`, `quotaResetDelay`,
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

/** Extracts an API error tuple from a raw JSON `{"error": {...}}` payload. */
function jsonApiError(text: string) {
  for (const match of text.matchAll(ERROR_JSON_START)) {
    const json = balancedJsonObject(text, match.index);
    if (json === undefined) continue;
    const parsed = Option.getOrUndefined(decodeJsonApiError(json));
    if (parsed !== undefined) {
      return [
        json,
        String(parsed.error.code),
        parsed.error.message ?? "",
        parsed.error.status ?? "",
      ] as const;
    }
  }
  return null;
}

function balancedJsonObject(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

function safeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function verificationErrorInfo(text: string) {
  for (const match of text.matchAll(ERROR_JSON_START)) {
    const json = balancedJsonObject(text, match.index);
    if (json === undefined) continue;
    const response = Option.getOrUndefined(decodeVerificationError(json));
    if (response === undefined) continue;
    for (const detail of response.error.details) {
      const info = Option.getOrUndefined(decodeVerificationErrorInfo(detail));
      if (info !== undefined) return info;
    }
  }
  return undefined;
}

/**
 * Classifies an Antigravity turn's upstream failure (quota/429, corrupted
 * thinking signature, Google account verification, overload, 404/5xx, or other
 * API error step) from its ACP `stopReason` and the last native step added
 * during the prompt.
 */
export function classifyOutcome(
  stopReason: string,
  step: NativeStep | undefined,
  nowMs: number | undefined,
): OutcomeFailure | undefined {
  if (stopReason === "cancelled") return undefined;
  const errorText =
    step?.type === ERROR_STEP_TYPE
      ? new TextDecoder().decode(step.payload ?? new Uint8Array())
      : undefined;
  if (errorText === undefined && stopReason !== "refusal") return undefined;
  const text = errorText ?? "";
  const apiError = API_ERROR.exec(text) ?? statusError(text) ?? jsonApiError(text);
  const snippet = text
    .replace(/\p{Cc}+/gu, " ")
    .trim()
    .slice(0, 240);
  const report = apiError
    ? `${apiError[3] ?? ""} (${apiError[1] ?? ""}): ${(apiError[2] ?? "").trim()}`
    : stopReason === "refusal"
      ? "Antigravity stopped with refusal (quota exhausted)"
      : snippet || "Antigravity stopped with an error step";

  // Corrupted Claude thinking signature in saved session: reset to fresh session.
  // Checked before generic `stopReason === "refusal"` so explicit evidence wins.
  if (INVALID_THINKING_SIGNATURE.test(text)) {
    return {
      end: {
        outcome: "failed",
        sessionBroken: true,
        said: "Antigravity's saved conversation can no longer be sent to the model. The next message starts a fresh Antigravity session with this thread's context",
        report,
      },
    };
  }

  // Google account validation required (403 PERMISSION_DENIED with ErrorInfo).
  const verification = verificationErrorInfo(text);
  if (verification !== undefined) {
    const url = safeHttpsUrl(verification.metadata?.validation_url);
    return {
      end: {
        outcome: "failed",
        said: url
          ? `Verify your Google account (${url}), then send again`
          : "Verify your Google account, then send again",
        report,
      },
    };
  }

  // Quota exhaustion / 429 / RESOURCE_EXHAUSTED (or generic refusal fallback).
  const quota = stopReason === "refusal" || QUOTA_EXHAUSTED.test(text);
  const rateLimited =
    apiError !== null && (apiError[1] === "429" || apiError[3] === "RESOURCE_EXHAUSTED");
  if (quota || rateLimited) {
    const reset = parseResetAt(text, nowMs);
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

  if (apiError === null) {
    return { end: { outcome: "failed", report } };
  }

  const [, httpStatus, , status] = apiError;
  const upperStatus = (status ?? "").toUpperCase();
  if (httpStatus === "401" || upperStatus === "UNAUTHENTICATED") {
    return { end: { outcome: "failed", cause: "signedOut", report } };
  }
  if (httpStatus === "403" || upperStatus === "PERMISSION_DENIED") {
    return { end: { outcome: "failed", model: true, denied: true, report } };
  }
  if (
    httpStatus === "529" ||
    httpStatus === "503" ||
    upperStatus === "UNAVAILABLE" ||
    upperStatus === "OVERLOADED"
  ) {
    return { end: { outcome: "failed", cause: "overloaded", report } };
  }
  if (httpStatus === "404") {
    return {
      end: {
        outcome: "failed",
        model: true,
        ...(step?.reachedModel ? {} : { denied: true as const }),
        report,
      },
    };
  }
  if (Number(httpStatus) >= 500) {
    return { end: { outcome: "failed", model: true, report } };
  }
  // Never put raw API error prose into `TurnEnd.said`; keep it in `report` for logs.
  return { end: { outcome: "failed", report } };
}

/** Classifies a raw JSON-RPC prompt error message using the same outcome rules. */
export function classifyErrorText(
  text: string,
  nowMs: number | undefined,
): OutcomeFailure | undefined {
  if (!text.trim()) return undefined;
  return classifyOutcome(
    "error",
    { type: ERROR_STEP_TYPE, payload: new TextEncoder().encode(text) },
    nowMs,
  );
}

export const classifyQuotaOutcome = classifyOutcome;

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
    const reachedModel =
      database
        .prepare("SELECT 1 FROM steps WHERE idx > ? AND step_type = ? LIMIT 1")
        .get(index, PLANNER_RESPONSE_STEP_TYPE) !== undefined;
    return {
      type: row.type,
      payload: row.payload instanceof Uint8Array ? row.payload : null,
      reachedModel,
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
      const classified = classifyOutcome(stopReason, step, nowMs);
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

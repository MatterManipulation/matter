import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import type {
  AgentQuota as QuotaReading,
  AgentQuotaWindow as QuotaWindow,
} from "../sdk/agent-state.ts";

export type { QuotaReading, QuotaWindow };

// Upstream payloads strip unknown keys (the decoder default), as before.
const fraction = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const epochSeconds = Schema.Finite.check(Schema.isGreaterThan(0));

type Names = Pick<QuotaWindow, "label" | "short" | "scope">;

// Claude Code's `rate_limit_info`. `unifiedWindows` isn't in the SDK's
// public types, so each window is checked on its own, and the reading falls
// back to the one representative limit when it is absent.
const claudeStatus = Schema.Literals(["allowed", "allowed_warning", "rejected"]);
const claudeInfo = Schema.Struct({
  status: claudeStatus,
  resetsAt: Schema.optional(epochSeconds),
  rateLimitType: Schema.optional(Schema.String),
  /** Fraction of the window used, 0–1. */
  utilization: Schema.optional(fraction),
  overageStatus: Schema.optional(claudeStatus),
  isUsingOverage: Schema.optional(Schema.Boolean),
  unifiedWindows: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
// An assistant frame's API error, which carries the reading of the limit that
// refused it; not in the SDK's public types.
const claudeErrorParams = Schema.Struct({
  api_error_params: Schema.Struct({ rate_limit_info: Schema.Unknown }),
});
const claudeWindowSchema = Schema.Struct({
  utilization: fraction,
  resetsAt: Schema.optional(epochSeconds),
});

const CLAUDE_WINDOWS: Record<string, Names> = {
  five_hour: { label: "5-hour", short: "5h", scope: "plan" },
  seven_day: { label: "7-day", short: "7d", scope: "plan" },
  seven_day_opus: { label: "7-day Opus", short: "7d Opus", scope: "other" },
  seven_day_sonnet: { label: "7-day Sonnet", short: "7d Sonnet", scope: "other" },
  seven_day_overage_included: { label: "7-day with extra usage", short: "7d+", scope: "other" },
};

/** One of Claude Code's windows; one it has no names for here goes by its id. */
function claudeWindow(id: string, utilization: number, resetsAt?: number): QuotaWindow {
  const spelled = id.replaceAll("_", " ");
  return {
    id,
    ...(CLAUDE_WINDOWS[id] ?? { label: spelled, short: spelled, scope: "other" }),
    usedPercent: Math.min(100, utilization * 100),
    ...(resetsAt === undefined ? {} : { resetsAt: resetsAt * 1000 }),
  };
}

/** Claude Code's `rate_limit_info`; undefined when it isn't one. */
export function claudeQuota(value: unknown): QuotaReading | undefined {
  const parsed = Schema.decodeUnknownResult(claudeInfo)(value);
  if (!Result.isSuccess(parsed)) return undefined;
  const info = parsed.success;
  const windows: QuotaWindow[] = [];
  for (const [id, raw] of Object.entries(info.unifiedWindows ?? {})) {
    const window = Schema.decodeUnknownResult(claudeWindowSchema)(raw);
    if (Result.isSuccess(window))
      windows.push(claudeWindow(id, window.success.utilization, window.success.resetsAt));
  }
  if (windows.length === 0 && info.rateLimitType !== undefined && info.utilization !== undefined)
    windows.push(claudeWindow(info.rateLimitType, info.utilization, info.resetsAt));
  const extraCovers = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning";
  return {
    state:
      info.status === "allowed"
        ? "ok"
        : info.status === "rejected" && !extraCovers
          ? "reached"
          : "near",
    windows,
    extraUsage: info.isUsingOverage === true,
  };
}

/** What one of Claude Code's readings says of the limit it is about: which
 * (`rateLimitType`, where it names one), whether it refuses requests now
 * (rejected, with no extra usage covering it), and its reset; undefined
 * when it isn't a reading. */
function claudeReading(
  value: unknown,
): { type?: string; refuses: boolean; resetsAt?: number } | undefined {
  const parsed = Schema.decodeUnknownResult(claudeInfo)(value);
  if (!Result.isSuccess(parsed)) return undefined;
  const info = parsed.success;
  const extraCovers = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning";
  return {
    ...(info.rateLimitType === undefined ? {} : { type: info.rateLimitType }),
    refuses: info.status === "rejected" && !extraCovers,
    ...(info.resetsAt === undefined ? {} : { resetsAt: info.resetsAt * 1000 }),
  };
}

/** The limit one of Claude Code's readings is about (`rateLimitType`), and
 * whether it refuses requests now, with its reset; undefined when the reading
 * names no limit. */
export function claudeLimit(
  value: unknown,
): { type: string; refuses: boolean; resetsAt?: number } | undefined {
  const reading = claudeReading(value);
  const type = reading?.type;
  return reading && type !== undefined ? { ...reading, type } : undefined;
}

/** The limit an API error of Claude Code's says refused its request, in the
 * reading it carries (`api_error_params.rate_limit_info`), with its reset
 * where it gave one, whether or not it names the limit; undefined when it
 * carries none, or one that doesn't refuse. */
export function claudeRefusal(error: unknown): { resetsAt?: number } | undefined {
  const carried = Schema.decodeUnknownResult(claudeErrorParams)(error);
  if (!Result.isSuccess(carried)) return undefined;
  const reading = claudeReading(carried.success.api_error_params.rate_limit_info);
  if (!reading?.refuses) return undefined;
  return reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt };
}

/** When a usage limit made of these resets: the latest of theirs, since work
 * goes on only once each has; none when one of them says no reset, as none
 * is guessed. */
export function resetOfAll(resets: readonly (number | undefined)[]): number | undefined {
  if (resets.length === 0 || resets.some((reset) => reset === undefined)) return undefined;
  return Math.max(...(resets as number[]));
}

// Codex app-server `RateLimitSnapshot`s, the latest of each limit.
const codexUpdate = Schema.Struct({
  rateLimits: Schema.Array(Schema.Unknown).pipe(Schema.mutable),
});
const codexLimit = Schema.Struct({
  limitId: Schema.optional(Schema.NullOr(Schema.String)),
  limitName: Schema.optional(Schema.NullOr(Schema.String)),
  rateLimitReachedType: Schema.optional(Schema.NullOr(Schema.String)),
  primary: Schema.optional(Schema.Unknown),
  secondary: Schema.optional(Schema.Unknown),
});
type CodexLimit = typeof codexLimit.Type;
const codexLimitWindow = Schema.Struct({
  usedPercent: fraction,
  resetsAt: Schema.optional(Schema.NullOr(epochSeconds)),
  windowDurationMins: Schema.optional(
    Schema.NullOr(Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThan(0))),
  ),
});
/** The plan's own limit; any other is a model's. */
const CODEX_PLAN_LIMIT = "codex";

const MINUTES_PER_DAY = 24 * 60;

/** A window named after its length, in the largest unit that counts it whole. */
function lengthNames(minutes: number | null | undefined): Pick<QuotaWindow, "label" | "short"> {
  if (!minutes) return { label: "Limit", short: "limit" };
  const named = (count: number, unit: string, letter: string) => ({
    label: `${count}-${unit}`,
    short: `${count}${letter}`,
  });
  if (minutes % MINUTES_PER_DAY === 0) return named(minutes / MINUTES_PER_DAY, "day", "d");
  if (minutes % 60 === 0) return named(minutes / 60, "hour", "h");
  return named(minutes, "minute", "m");
}

const isPlanLimit = (limit: CodexLimit) => (limit.limitId ?? CODEX_PLAN_LIMIT) === CODEX_PLAN_LIMIT;

/** A limit's primary and secondary windows. A model's carry its name, so they
 * can't pass for the plan's. */
function codexWindows(limit: CodexLimit): QuotaWindow[] {
  const limitId = limit.limitId ?? CODEX_PLAN_LIMIT;
  const plan = isPlanLimit(limit);
  const named = plan ? "" : `${limit.limitName ?? limitId} `;
  return (["primary", "secondary"] as const).flatMap((slot): QuotaWindow[] => {
    const parsed = Schema.decodeUnknownResult(codexLimitWindow)(limit[slot]);
    if (!Result.isSuccess(parsed)) return [];
    const { usedPercent, resetsAt, windowDurationMins } = parsed.success;
    const length = lengthNames(windowDurationMins);
    return [
      {
        id: `${limitId}:${slot}`,
        label: named + length.label,
        short: named + length.short,
        scope: plan ? "plan" : "other",
        usedPercent: Math.min(100, usedPercent),
        ...(resetsAt ? { resetsAt: resetsAt * 1000 } : {}),
      },
    ];
  });
}

/** When Codex's usage limit resets, by the latest snapshot of each limit: the
 * plan's own windows used up, since only the plan's limit refuses every
 * request, and a model's limit never moves it. */
export function codexPlanReset(limits: readonly unknown[]): number | undefined {
  const plan = limits.flatMap((raw) => {
    const limit = Schema.decodeUnknownResult(codexLimit)(raw);
    return Result.isSuccess(limit) && isPlanLimit(limit.success) ? [limit.success] : [];
  });
  const used = plan.flatMap(codexWindows).filter((window) => window.usedPercent >= 100);
  return resetOfAll(used.map((window) => window.resetsAt));
}

/** Whether the plan's own limit is reached, by the latest snapshot of each
 * limit (`rateLimitReachedType`, or a window used up): what makes an HTTP 429
 * the plan's usage limit rather than too many requests for now. */
export function codexPlanReached(limits: readonly unknown[]): boolean {
  return limits.some((raw) => {
    const limit = Schema.decodeUnknownResult(codexLimit)(raw);
    return (
      Result.isSuccess(limit) &&
      isPlanLimit(limit.success) &&
      (Boolean(limit.success.rateLimitReachedType) ||
        codexWindows(limit.success).some((window) => window.usedPercent >= 100))
    );
  });
}

/** Codex's rate limits, the latest snapshot of each; undefined when they aren't readable. */
export function codexQuota(value: unknown): QuotaReading | undefined {
  const update = Schema.decodeUnknownResult(codexUpdate)(value);
  if (!Result.isSuccess(update)) return undefined;
  const limits = update.success.rateLimits.flatMap((raw) => {
    const limit = Schema.decodeUnknownResult(codexLimit)(raw);
    return Result.isSuccess(limit) ? [limit.success] : [];
  });
  if (limits.length === 0) return undefined;
  // Only the plan's own limit refuses every request.
  const reached = limits.some((limit) => isPlanLimit(limit) && Boolean(limit.rateLimitReachedType));
  return {
    state: reached ? "reached" : "ok",
    windows: limits.flatMap(codexWindows),
    extraUsage: false,
  };
}

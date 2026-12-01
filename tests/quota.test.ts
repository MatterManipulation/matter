import { expect, test } from "vitest";
import { claudeQuota, codexPlanReset, codexQuota } from "../src/agent/quota.ts";

test("Claude's rate-limit info reads as its windows, with the state its status says", () => {
  // Every window at once, as Claude Code reports them.
  const everyWindow = claudeQuota({
    unifiedWindows: {
      five_hour: { resetsAt: 1790358000, utilization: 0.16 },
      seven_day: { resetsAt: 1790715600, utilization: 0.24 },
    },
    status: "allowed",
  });
  expect(everyWindow).toEqual({
    state: "ok",
    extraUsage: false,
    windows: [
      {
        id: "five_hour",
        label: "5-hour",
        short: "5h",
        scope: "plan",
        usedPercent: 16,
        resetsAt: 1790358000000,
      },
      {
        id: "seven_day",
        label: "7-day",
        short: "7d",
        scope: "plan",
        usedPercent: 24,
        resetsAt: 1790715600000,
      },
    ],
  });

  // One representative window, refused, with no extra usage to cover it.
  const refused = claudeQuota({
    status: "rejected",
    rateLimitType: "five_hour",
    utilization: 1,
    resetsAt: 1790358000,
  });
  expect(refused).toMatchObject({
    state: "reached",
    windows: [{ id: "five_hour", usedPercent: 100 }],
  });

  // Missing use is unknown, never zero: no window.
  expect(claudeQuota({ status: "allowed_warning" })).toEqual({
    state: "near",
    windows: [],
    extraUsage: false,
  });
  expect(claudeQuota({ nothing: true })).toBeUndefined();
});

test("Codex's rate limits read as the plan's windows, and a model's are named apart", () => {
  const plan = {
    limitId: "codex",
    primary: { usedPercent: 34, windowDurationMins: 300, resetsAt: 1790358000 },
    secondary: { usedPercent: 12, windowDurationMins: 10080 },
  };
  // A model's limit that is reached still leaves the plan's requests going.
  const model = {
    limitId: "gpt-x",
    limitName: "GPT-X",
    rateLimitReachedType: "x",
    primary: { usedPercent: 90, windowDurationMins: 10080 },
  };
  const reading = codexQuota({ rateLimits: [plan, model] });
  expect(reading).toEqual({
    state: "ok",
    extraUsage: false,
    windows: [
      {
        id: "codex:primary",
        label: "5-hour",
        short: "5h",
        scope: "plan",
        usedPercent: 34,
        resetsAt: 1790358000000,
      },
      { id: "codex:secondary", label: "7-day", short: "7d", scope: "plan", usedPercent: 12 },
      {
        id: "gpt-x:primary",
        label: "GPT-X 7-day",
        short: "GPT-X 7d",
        scope: "other",
        usedPercent: 90,
      },
    ],
  });

  // A limit with no id is the plan's.
  const planReached = codexQuota({
    rateLimits: [{ rateLimitReachedType: "primary", primary: { usedPercent: 100 } }],
  });
  expect(planReached?.state).toBe("reached");
  expect(codexQuota({ rateLimits: [] })).toBeUndefined();
});

test("Codex's usage limit resets when the plan's own used-up windows do: a model's limit never moves it", () => {
  const window = (usedPercent: number, resetsAt?: number) => ({
    usedPercent,
    windowDurationMins: 300,
    ...(resetsAt === undefined ? {} : { resetsAt }),
  });
  const plan = (primary: unknown, secondary: unknown) => ({
    limitId: "codex",
    rateLimitReachedType: "rate_limit_reached",
    primary,
    secondary,
  });
  const model = { limitId: "gpt-5-mini", limitName: "GPT-5 mini", primary: window(100) };
  expect(codexPlanReset([plan(window(100, 2_000), window(40, 9_000)), model])).toBe(2_000_000);
  expect(codexPlanReset([plan(window(100, 2_000), window(100, 9_000)), model])).toBe(9_000_000);
  // A used-up plan window that says no reset: none is guessed.
  expect(codexPlanReset([plan(window(100, 2_000), window(100))])).toBeUndefined();
  // Only a model's limit used up: the plan's limit says nothing of when it resets.
  expect(codexPlanReset([model])).toBeUndefined();
});

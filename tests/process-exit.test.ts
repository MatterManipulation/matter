import { afterEach, expect, test, vi } from "vitest";
import { waitForExit } from "../src/process-exit.ts";

afterEach(() => vi.useRealTimers());

test.each(["live", "unreadable", "hung"])(
  "a %s process table fails within the stop deadline and last look's bound",
  async (table) => {
    vi.useFakeTimers();
    let observations = 0;
    let signal: AbortSignal | undefined;
    const stopped = waitForExit("test group", (probeSignal) => {
      signal = probeSignal;
      observations += 1;
      if (table === "unreadable") throw new Error("EAGAIN");
      if (table === "hung") return new Promise<boolean>(() => {});
      return false;
    });
    const failed = expect(stopped).rejects.toMatchObject({ code: "PROCESS_STOP_FAILED" });
    await vi.advanceTimersByTimeAsync(7_000);
    await failed;
    expect(signal?.aborted).toBe(true);
    expect(observations).toBeLessThan(30);
    const atDeadline = observations;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(observations).toBe(atDeadline);
  },
);

test("a late look past the deadline succeeds when the last look confirms exit", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const stopped = waitForExit("test group", (signal) => {
    signals.push(signal);
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => resolve(true), signals.length === 1 ? 5_100 : 100);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("Probe aborted"));
      });
    });
  });
  const verified = stopped.then(
    () => ({ verified: true }),
    (error: unknown) => ({ error }),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(signals).toHaveLength(2);
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(await verified).toEqual({ verified: true });
  expect(signals[1]?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test("a last look that still sees the group fails with the original deadline's failure", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const stopped = waitForExit(
    "test group",
    (signal) => {
      signals.push(signal);
      return signals.length === 1 ? new Promise<boolean>(() => {}) : false;
    },
    50,
  );
  const failed = expect(stopped).rejects.toMatchObject({
    code: "PROCESS_STOP_FAILED",
    subject: "test group",
    timeoutMs: 50,
    message: "Matter couldn't confirm that a program stopped.",
    guidance: "Restart Matter before starting this quark again.",
    agentGuidance:
      "Restart Matter before starting this quark again.\nCouldn't verify test group exited within 50 ms.",
  });
  await vi.advanceTimersByTimeAsync(50);
  await failed;
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal.aborted)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test("a hung last look fails after its own bound and aborts the pending probe", async () => {
  vi.useFakeTimers();
  const aborted: AbortSignal[] = [];
  const signals: AbortSignal[] = [];
  let settled = false;
  const stopped = waitForExit("test group", (signal) => {
    signals.push(signal);
    return new Promise<boolean>((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        aborted.push(signal);
        reject(new Error("Probe aborted"));
      });
    });
  }).finally(() => {
    settled = true;
  });
  const failed = stopped.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(settled).toBe(false);
  expect(signals).toHaveLength(2);
  expect(aborted).toEqual([signals[0]]);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  const failure = await failed;
  expect(failure).toMatchObject({ code: "PROCESS_STOP_FAILED", timeoutMs: 5_000 });
  expect(failure).not.toHaveProperty("reason");
  expect(aborted).toEqual(signals);
  expect(vi.getTimerCount()).toBe(0);
});

test("a failed last look is not proof of exit and retains its reason", async () => {
  vi.useFakeTimers();
  let observations = 0;
  const stopped = waitForExit("test group", () => {
    if (++observations === 1) return new Promise<boolean>(() => {});
    throw new Error("Last look refused");
  });
  const failed = stopped.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await failed).toMatchObject({
    code: "PROCESS_STOP_FAILED",
    timeoutMs: 5_000,
    reason: "Last look refused",
  });
  expect(observations).toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

test("a transient observation failure is retried until exit is verified", async () => {
  vi.useFakeTimers();
  let table: "unreadable" | "live" | "exited" = "unreadable";
  let settled = false;
  const stopped = waitForExit("test group", () => {
    if (table === "unreadable") throw new Error("EAGAIN");
    return table === "exited";
  }).then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  table = "live";
  await vi.advanceTimersByTimeAsync(500);
  expect(settled).toBe(false);
  table = "exited";
  await vi.advanceTimersByTimeAsync(250);
  await stopped;
});

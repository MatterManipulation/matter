import { setTimeout as delay } from "node:timers/promises";
import * as Schema from "effect/Schema";
import { matterFailure } from "./sdk/coded-error.ts";
import { HOST_LIMITS } from "./sdk/limits.ts";

const LAST_LOOK_MS = 2_000;

/** A process whose exit Matter couldn't see in time: `reason`, what its
 * last look failed with, where it failed. */
class ExitUnverified extends matterFailure<ExitUnverified>()("PROCESS_STOP_FAILED", {
  fields: {
    subject: Schema.String,
    timeoutMs: Schema.Number,
    reason: Schema.optionalKey(Schema.String),
  },
  unsent: ["subject", "timeoutMs", "reason"],
  message: "Matter couldn't confirm that a program stopped.",
  guidance: "Restart Matter before starting this quark again.",
  agentGuidance: ({ subject, timeoutMs, reason }) =>
    `Restart Matter before starting this quark again.\nCouldn't verify ${subject} exited within ${timeoutMs} ms${reason === undefined ? "." : `: ${reason}`}`,
}) {}

/** A failed observation is retried too, but never treated as proof of exit.
 * After the deadline, one last look has its own bound; abort ends a pending ps. */
export async function waitForExit(
  subject: string,
  exited: (signal: AbortSignal) => boolean | Promise<boolean>,
  timeoutMs: number = HOST_LIMITS.shutdownMs,
): Promise<void> {
  let last: unknown;
  const wait = async (limitMs: number, once: boolean) => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
        controller.abort();
      }, limitMs);
    });
    const poll = async () => {
      for (let backoff = 10; !controller.signal.aborted; backoff = Math.min(250, backoff * 2)) {
        try {
          if (await exited(controller.signal)) return true;
        } catch (error) {
          if (!controller.signal.aborted) last = error;
        }
        if (once) return false;
        await delay(backoff, undefined, { signal: controller.signal });
      }
      return false;
    };
    try {
      return await Promise.race([poll(), deadline]);
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
  if ((await wait(timeoutMs, false)) || (await wait(LAST_LOOK_MS, true))) return;
  throw new ExitUnverified({
    subject,
    timeoutMs,
    ...(last instanceof Error ? { reason: last.message } : {}),
  });
}

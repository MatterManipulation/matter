import type { FromAgent } from "./protocol.ts";

/** How long a failing process waits for main to have its report. */
const REPORT_MS = 1_000;
/** The most of a failure's text and stack main is sent. */
const REPORT_CHARS = 8_000;

/** A failure nothing caught ends the agent process, as in any Node program;
 * main hears what it was first, so its log keeps the stack and the window
 * names it. The process ends once the report is sent, or after a second. */
export function reportCrashes(): void {
  const crash = (error: unknown) => {
    const exit = () => process.exit(1);
    setTimeout(exit, REPORT_MS).unref();
    if (!process.connected || !process.send) return exit();
    process.send({ type: "crashed", ...thrown(error) } satisfies FromAgent, exit);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}

/** What a thrown value says, from a reporter that can't itself throw. */
function thrown(error: unknown): { error: string; stack?: string } {
  try {
    if (error instanceof Error)
      return {
        error: error.message.slice(0, REPORT_CHARS),
        ...(typeof error.stack === "string" ? { stack: error.stack.slice(0, REPORT_CHARS) } : {}),
      };
    return { error: String(error).slice(0, REPORT_CHARS) };
  } catch {
    return { error: "A value that can't be shown as text" };
  }
}

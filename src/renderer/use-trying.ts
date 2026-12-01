import { useShownWait, WAIT_SHOWN_AFTER_MS } from "../ui/shown-wait.ts";
import type { ComputerFacts } from "./shell/computers.ts";

/** A try a computer's place says is under way: one the person asked for,
 * one its reach began by itself, or none. */
export type ShownTry = "asked" | "itself" | false;

/**
 * Which try a computer's place says is under way now, by the timing rule,
 * from its record's facts: a try the person asked for (a Try now, wherever
 * pressed) at once, also one already in its delay; one its reach began by
 * itself only once it has lasted the rule's delay, so a try that fails
 * sooner changes no word; and either held its minimum once said, as the kind
 * it was. Each place that draws a computer (`present`) passes it. Between
 * tries nothing is said of the next: when it comes is the reach's alone.
 */
export function useTrying(facts: Pick<ComputerFacts, "trying" | "asked"> | undefined): ShownTry {
  const now = facts?.trying ? (facts.asked ? "asked" : "itself") : null;
  return useShownWait(now, facts?.asked ? 0 : WAIT_SHOWN_AFTER_MS) ?? false;
}

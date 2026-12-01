import type { Entry } from "../home/transcript.ts";
import { FIRST_OPEN_GREETING_ID } from "../sdk/first-open-greeting.ts";

/** The greeting is one turn of its own. Its failure is never context for a later request. */
export function greetingState(
  entries: readonly Entry[],
):
  | { kind: "not-greeted" | "running" | "greeted" | "person-first" }
  | { kind: "failed"; turn: string } {
  const greeting = entries.find(
    (entry) => entry.kind === "matter" && entry.id === FIRST_OPEN_GREETING_ID,
  );
  if (greeting?.kind !== "matter")
    return {
      kind: entries.some((entry) => entry.kind === "user") ? "person-first" : "not-greeted",
    };
  const delivery = greeting.delivery;
  if (
    delivery.state === "rejected" ||
    delivery.state === "dropped" ||
    delivery.state === "unknown" ||
    delivery.state === "returning"
  )
    return { kind: "failed", turn: FIRST_OPEN_GREETING_ID };
  if (!("turn" in delivery)) return { kind: "running" };
  const end = entries.find((entry) => entry.kind === "turn" && entry.id === delivery.turn);
  if (end?.kind !== "turn") return { kind: "running" };
  return end.outcome === "completed" ? { kind: "greeted" } : { kind: "failed", turn: end.id };
}

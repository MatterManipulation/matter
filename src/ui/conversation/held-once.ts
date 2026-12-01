import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import type { Part } from "./flow-types.ts";

/** The items a part of a reply brought: a call's answer's, or a card row's. */
function heldBy(part: Part): readonly GluonRef[] {
  if (part.kind === "tool") return part.call.gluons ?? [];
  if (part.kind === "card") return part.row.gluons ?? [];
  return [];
}

/** `part` bringing only `kept`: none leaves it a step like any other. */
function bringing(part: Part, kept: readonly GluonRef[]): Part {
  if (part.kind === "tool") {
    const { gluons: _all, ...call } = part.call;
    return { ...part, call: kept.length ? { ...call, gluons: [...kept] } : call };
  }
  if (part.kind === "card") {
    const { gluons: _all, ...row } = part.row;
    return { ...part, row: kept.length ? { ...row, gluons: [...kept] } : row };
  }
  return part;
}

/**
 * One reply's parts with each item its calls brought drawn once, under the
 * last call that brought it: a thread started, waited on, read and renamed
 * is one card, where it was last used. The earlier calls keep their own
 * line, with no card, and fold as any step does. A subagent's work is drawn
 * once by the same rule, apart from the reply that started it.
 */
export function heldOnce(parts: readonly Part[]): Part[] {
  const last = new Map<string, number>();
  parts.forEach((part, at) => {
    for (const gluon of heldBy(part)) last.set(gluonKey(gluon), at);
  });
  return parts.map((whole, at) => {
    const part =
      whole.kind === "tool" && whole.work.length ? { ...whole, work: heldOnce(whole.work) } : whole;
    const held = heldBy(part);
    if (!held.length) return part;
    const seen = new Set<string>();
    const kept = held.filter((gluon) => {
      const key = gluonKey(gluon);
      if (last.get(key) !== at || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return kept.length === held.length ? part : bringing(part, kept);
  });
}

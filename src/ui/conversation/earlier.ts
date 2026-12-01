import { createContext } from "react";
import type { EarlierPart } from "./conversation-store.ts";
import type { Part, Row } from "./flow-types.ts";

/** The part of a conversation's journal before what its page holds, and how
 * to read it: whether it came, or, with `through`, whether that entry is held
 * once as many as it takes did. None when the page holds it whole. */
export interface EarlierRead extends EarlierPart {
  load(through?: string): Promise<boolean>;
}
export const NONE: ReadonlySet<string> = new Set();
export const EarlierContext = createContext<EarlierRead | undefined>(undefined);

/** What isn't held yet of a subagent's own work: some where its call came
 * before what is held. */
export const earlierOf = (call: string, earlier: EarlierRead | undefined) =>
  earlier?.older.has(call) ? { ...earlier, older: NONE } : undefined;

/** The rows without those of entries kept from before what is held, which
 * draw with their part. */
export function rowsHeld(rows: readonly Row[], older: ReadonlySet<string>): readonly Row[] {
  if (older.size === 0) return rows;
  const held = (part: Part): boolean =>
    part.kind === "tools"
      ? part.parts.some(held)
      : part.kind === "subagents"
        ? part.calls.some(held)
        : !older.has(part.key);
  return rows.filter(
    (row) =>
      !older.has(row.key) ||
      (row.kind === "agent" && (row.parts.some(held) || row.fold?.steps.some(held) === true)),
  );
}

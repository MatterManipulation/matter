// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { AgentEntry as Entry } from "../../sdk/agent-entries.ts";
import { firstLine } from "../../sdk/turn-answer.ts";
import type { Part } from "./flow-types.ts";

/** A running answer's one line in Zen: the last line of what it says, or else
 * of what it thinks. */
export function zenLine(parts: readonly Part[], thinking: string | undefined): string | undefined {
  const said = parts.findLast((part) => part.kind === "text");
  return (said?.kind === "text" && lastLine(said.text)) || thinking;
}

/** What a line of free words says as one line: its last, in plain words. */
const lastLine = (text: string): string =>
  firstLine(
    text
      .trim()
      .split("\n")
      .findLast((line) => line.trim()) ?? "",
  );

/** Long paths in a one-line status, by their files' names: what the person
 * reads there is which file, and a path cut at the line's end would lose it.
 * What's written stays whole for the row's hover and its work. */
export const shortPaths = (line: string): string =>
  line.replace(
    /(?<![:/\\\w.@+-])(?:[A-Za-z]:|~|\.{1,2}|[\w.@+-]+)?(?:[\\/][\w.@+-]+){2,}/g,
    (path) => path.split(/[\\/]/).at(-1) ?? path,
  );

/** What the agent thinks now, as its status says it: its latest thought in
 * `turn`. The step it is on has its own line just above, and its words are in
 * the chat already. */
export function agentThinking(entries: readonly Entry[], turn: string | null): string | undefined {
  for (const entry of entries.toReversed()) {
    if (entry.kind === "start" && entry.turn === turn) return undefined;
    if (entry.kind === "thought" && !entry.parent && entry.turn === turn)
      return lastLine(entry.text) || undefined;
  }
  return undefined;
}

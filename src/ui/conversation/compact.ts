import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { ENGINE_CACHE_MS } from "../../sdk/agents.ts";

/** A context over this many tokens is worth compacting before it is read again whole. */
const COMPACT_SUGGESTED_TOKENS = 200_000;

/** Whether to suggest compacting before the person's next message: the
 * context is over 200k tokens, no turn is running, and its last turn ended
 * over an hour ago, with no compaction since, so the engine may read all of it
 * again at full cost. A running turn has no record yet, and its engine has just
 * read the context. Matter can't see the cache, so this is a "may", never a
 * "will". */
export function suggestsCompact(
  context: number | undefined,
  entries: readonly AgentEntry[],
  running: boolean,
  now: number,
): boolean {
  if (running || context === undefined || context <= COMPACT_SUGGESTED_TOKENS) return false;
  const last = entries.findLast((entry) => entry.kind === "turn" || entry.kind === "compaction");
  return last?.kind === "turn" && now - last.at > ENGINE_CACHE_MS;
}

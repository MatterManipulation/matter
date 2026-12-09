import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { ENGINE_CACHE_MS } from "../../sdk/agents.ts";
import { COMPACT_SUGGESTED_TOKENS } from "../../sdk/preferences.ts";

/** Whether to suggest compacting before the person's next message: the
 * context is at least 200K tokens, no turn is running, and either the engine's
 * exact prompt cache has expired (`cacheExpiresAt`) or its last turn ended
 * over an hour ago, with no compaction since. */
export function suggestsCompact(
  context: number | undefined,
  entries: readonly AgentEntry[],
  running: boolean,
  now: number,
  cacheExpiresAt?: number,
): boolean {
  if (running || context === undefined || context < COMPACT_SUGGESTED_TOKENS) return false;
  const last = entries.findLast((entry) => entry.kind === "turn" || entry.kind === "compaction");
  if (last?.kind !== "turn") return false;
  return cacheExpiresAt !== undefined ? now >= cacheExpiresAt : now - last.at > ENGINE_CACHE_MS;
}

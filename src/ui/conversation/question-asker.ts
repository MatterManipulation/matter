import { createContext } from "react";
import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { agentEngineName } from "../../sdk/agents.ts";

/** The original journal stays available while a helper projects its own view. */
export const QuestionJournal = createContext<readonly AgentEntry[] | undefined>(undefined);

/** Who asked, from the originating call's own title, never from an ID or a
 * second stored name. Projected answers keep their original record identity. */
export function questionAsker(
  question: { id: string; call?: string; parent?: string },
  entries: readonly AgentEntry[],
): string | undefined {
  const source = entries.find((entry) => entry.id === question.id) ?? question;
  const calls = new Map(
    entries.flatMap((entry) => (entry.kind === "tool" ? [[entry.id, entry] as const] : [])),
  );
  let id = "parent" in source && source.parent ? source.parent : question.call;
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const call = calls.get(id);
    if (!call) return undefined;
    if (call.subagent) {
      const title = call.subagent.description ?? call.title;
      return call.subagent.runs
        ? `${agentEngineName(call.subagent.runs.engine)} · ${title}`
        : title;
    }
    id = call.parent;
  }
  return undefined;
}

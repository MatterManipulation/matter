import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { MatterReport } from "../home/transcript.ts";
import type { EndedTask } from "../sdk/agent-entries.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import { codedFailureIn } from "../sdk/mcp-results.ts";
import { firstLine } from "../sdk/turn-answer.ts";
import type { Task } from "./tasks.ts";

/** What Matter tells its agent when one of its tasks ends: Matter's report,
 * with the call's answer as data inside it, never as the person's words, and
 * the task's end as the person reads it. */
export function taskReport(task: Task): MatterReport {
  const what = `task ${task.id} (${task.owner.title}: ${task.tool})`;
  const ending =
    task.status === "done"
      ? "finished; its result follows"
      : task.status === "declined"
        ? "was declined by the person; their answer follows"
        : "failed; its answer follows";
  const parts = (task.result?.content ?? []).map((part) =>
    part.type === "text" ? part.text : `[${part.type} left out: ${MATTER_TOOLS.task} gives it]`,
  );
  // A result can be structured alone, with nothing in its content.
  if (task.result?.structuredContent && !parts.some((part) => part.trim()))
    parts.push(JSON.stringify(task.result.structuredContent));
  return {
    // One report per task, so a report sent again is known as the same one.
    id: `matter:${task.id}`,
    text: `Matter: ${what} ${ending}.`,
    ...(parts.length ? { data: parts.join("\n\n") } : {}),
    task: endedTask(task),
  };
}

/** How a task told of ended: a failure with why, when its call said. */
function endedTask(task: Task): EndedTask {
  const about = { id: task.id, owner: { ...task.owner }, tool: task.tool };
  switch (task.status) {
    case "done": {
      const card = task.shown && "card" in task.shown ? task.shown.card : undefined;
      const gluons = task.shown && "gluons" in task.shown ? task.shown.gluons : undefined;
      return { ...about, status: "done", ...(card ? { card } : {}), ...(gluons ? { gluons } : {}) };
    }
    case "declined":
      return { ...about, status: "declined" };
    default: {
      const said = task.result && (codedFailureIn(task.result)?.message ?? textOf(task.result));
      return { ...about, status: "failed", ...(said ? { reason: firstLine(said) } : {}) };
    }
  }
}

/** A call's first text, when it answered with one. */
function textOf(result: CallToolResult): string | undefined {
  const first = result.content[0];
  return first?.type === "text" && first.text.trim() ? first.text : undefined;
}

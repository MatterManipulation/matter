import { isToolKind, TOOL_KIND_TITLES } from "./agent-tool-kinds.ts";
import { mcpStepName } from "./matter-names.ts";

// What a conversation's working line says it does now, wherever that is read:
// its own work row and the line under a helper's name in its parent's list.

/** A step as the working line reads it. */
export interface WorkingStep {
  title: string;
  toolKind?: string | undefined;
  input?: string | undefined;
  mcp?: { server: string; tool: string } | undefined;
}

/** A step's name without a quark's own title for it: an MCP tool by the name
 * Matter gives it (`mcpStepName`), whatever its engine named the call; a bare
 * kind by the kind's title; anything else as its engine titled it. */
export const stepName = (step: Pick<WorkingStep, "title" | "mcp">): string =>
  step.mcp
    ? mcpStepName(step.mcp)
    : isToolKind(step.title)
      ? TOOL_KIND_TITLES[step.title]
      : step.title;

/** The working line: the step in hand by `label`, its name, or "Thinking"
 * between steps. A command its engine titled with the command itself reads as
 * running it, by its first line ("Running npm test"); any other step in its
 * own words, which already say what it does ("Run the tests"). */
export function workingLine(step: WorkingStep | undefined, label: string | undefined): string {
  if (step === undefined || label === undefined) return "Thinking";
  return step.toolKind === "execute" && step.input !== undefined && label === step.input
    ? `Running ${oneLine(label)}`
    : label;
}

/** A script's first line, and that more follows. */
function oneLine(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim());
  const [first = ""] = lines;
  return lines.length > 1 ? `${first.trim()} …` : first.trim();
}

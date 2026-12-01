// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import type { EndedTask } from "../../sdk/agent-entries.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import type { StepGroup } from "./flow-types.ts";
import { outcomeOf, type QuarkTools, type StepOwner, stepOf } from "./tool-steps.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** A tool of Matter's endpoint, a quark's or Matter's own, by the name
 * Matter serves it under, as a step names it. */
export const servedStep = (tool: string) => ({
  title: tool,
  mcp: { server: MATTER_SERVER, tool },
});

/** A tool of Matter's endpoint as a task's line and a card's row name it:
 * whose it is and which, by their titles ("Terminal · Propose a command"). */
export function servedLine(
  call: { owner: { title: string }; tool: string },
  quarkTools?: QuarkTools,
): string {
  return `${call.owner.title} · ${stepOf(servedStep(call.tool), quarkTools).label}`;
}

/** A task that ended, as the person reads it: whose tool it ran and which,
 * by their titles, and how it ended. The agent reads Matter's own words for
 * it, with the task's ID. */
export function taskLine(task: EndedTask, quarkTools?: QuarkTools): string {
  const what = servedLine(task, quarkTools);
  switch (task.status) {
    case "done":
      return `${what} · Done`;
    case "declined":
      return `${what} was declined`;
    case "cancelled":
      return `${what} was cancelled`;
    case "failed":
      return task.reason ? `${what} failed: ${task.reason}` : `${what} failed`;
  }
}

/** A run's steps alike, as one row says them: whose they are and what they
 * do, the calls themselves, and the sign they share. */
export interface WorkGroup extends StepGroup {
  key: string;
  calls: ToolEntry[];
  owner: StepOwner;
  kind: ToolEntry["toolKind"];
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const times = (count: number) => (count === 1 ? "once" : `${count} times`);

/** The engine's own calls of a kind, said as what was done. */
const KIND_DONE: Partial<Record<NonNullable<ToolEntry["toolKind"]>, (count: number) => string>> = {
  read: (count) => `Read ${plural(count, "file", "files")}`,
  edit: (count) => `Changed ${plural(count, "file", "files")}`,
  delete: (count) => `Deleted ${plural(count, "file", "files")}`,
  move: (count) => `Moved ${plural(count, "file", "files")}`,
  search: (count) => `Searched ${times(count)}`,
  execute: (count) => `Ran ${plural(count, "command", "commands")}`,
  fetch: (count) => `Used the web ${times(count)}`,
  switch_mode: (count) => `Switched mode ${times(count)}`,
};

/** How many files edits changed: each path once, and an edit naming none as one. */
function filesChanged(calls: readonly ToolEntry[]): number {
  const paths = new Set<string>();
  let unnamed = 0;
  for (const call of calls) {
    const named = [
      ...(call.diffs ?? []).map((diff) => diff.path),
      ...(call.locations ?? []).map((location) => location.path),
    ];
    if (named.length === 0) unnamed += 1;
    for (const path of named) paths.add(path);
  }
  return paths.size + unnamed;
}

/**
 * A run of calls as the rows it reads as, in the order each first came: the
 * engine's own by what they did ("Ran 3 commands", "Changed 2 files", each
 * file once), and an MCP tool's by whose it is, Matter's as Matter's, a
 * quark's under its title and another server's under its name, by its tool's
 * title where that is the only one ("Add a task ×2"). Each says how many failed and how many the person declined.
 */
export function workGroups(calls: readonly ToolEntry[], quarkTools?: QuarkTools): WorkGroup[] {
  const groups = new Map<
    string,
    { owner: StepOwner; kind: ToolEntry["toolKind"]; labels: Set<string>; calls: ToolEntry[] }
  >();
  for (const call of calls) {
    const { label, owner } = stepOf(call, quarkTools);
    const kind = call.toolKind;
    const key =
      owner.kind === "engine"
        ? `kind:${kind && KIND_DONE[kind] ? kind : "other"}`
        : owner.kind === "matter"
          ? "matter"
          : owner.kind === "quark"
            ? `quark:${owner.quark}`
            : `server:${owner.server}`;
    const group = groups.get(key) ?? { owner, kind, labels: new Set(), calls: [] };
    group.labels.add(label);
    group.calls.push(call);
    groups.set(key, group);
  }
  return [...groups].map(([key, { owner, kind, labels, calls }]) => {
    const count = calls.length;
    const done = key.startsWith("kind:") ? kind && KIND_DONE[kind] : undefined;
    const whose =
      owner.kind === "matter"
        ? "Matter"
        : owner.kind === "quark"
          ? owner.quark
          : owner.kind === "server"
            ? owner.server
            : undefined;
    const [only] = labels;
    const text = done
      ? done(kind === "edit" ? filesChanged(calls) : count)
      : labels.size === 1 && only !== undefined
        ? `${only}${count === 1 ? "" : ` ×${count}`}`
        : `Used ${plural(count, `${whose ?? ""} tool`.trim(), `${whose ?? ""} tools`.trim())}`;
    const outcomes = calls.map(outcomeOf);
    return {
      key,
      text,
      count,
      calls,
      owner,
      kind,
      failed: outcomes.filter((outcome) => outcome === "failed").length,
      declined: outcomes.filter((outcome) => outcome === "declined").length,
    };
  });
}

/** Steps said as one sentence: the two largest groups as they came, then
 * how many steps more. A group with no words (declines alone) adds none. */
export function workSentence(all: readonly StepGroup[]): string {
  const groups = all.filter((group) => group.text);
  const named = groups
    .map((group, index) => ({ group, index }))
    .sort((a, b) => b.group.count - a.group.count || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index)
    .map(({ group }) => group);
  const rest = groups
    .filter((group) => !named.includes(group))
    .reduce((sum, group) => sum + group.count, 0);
  const said = [
    ...named.map((group) => group.text),
    ...(rest ? [`took ${plural(rest, "other step", "other steps")}`] : []),
  ].map((text, index) => (index === 0 ? text : text.charAt(0).toLowerCase() + text.slice(1)));
  return said.length < 3
    ? said.join(" and ")
    : `${said.slice(0, -1).join(", ")} and ${said.at(-1)}`;
}

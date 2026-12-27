// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/MessagesTimeline.logic.ts

import { MATTER_SERVER, MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { quarkCallTool } from "../../sdk/quark-call.ts";
import { stepName } from "../../sdk/working-line.ts";
import type { ConversationTool as ToolEntry } from "./types.ts";

/** How a step came out, as it shows: a call that started a subagent comes
 * out as its subagent does, which can run on, fail or be stopped after the
 * call itself completed. */
export function outcomeOf(call: Pick<ToolEntry, "status" | "subagent">): ToolEntry["status"] {
  if (!call.subagent) return call.status;
  switch (call.subagent.state) {
    case "running":
      return "in_progress";
    case "failed":
      return "failed";
    case "stopped":
      return "cancelled";
    case "done":
      return "completed";
  }
}

/** Whether a call has ended, one way or another. */
export function finished(call: ToolEntry): boolean {
  return call.status !== "pending" && call.status !== "in_progress";
}

/** A quark's tool, as Matter's page knows it by the exact name Matter serves
 * it under: its operation's title, its quark's title and icon, and whether
 * the pictures its calls attach are for the agent (`picturesFor`), which a
 * conversation then doesn't draw. */
export interface QuarkTool {
  title: string;
  quark: string;
  /** The installation of the quark serving this tool, when known. */
  installation?: string;
  icon: string | undefined;
  picturesFor?: "agent";
}

/** Finds a quark's tool by the name Matter serves it under. */
export type QuarkTools = (name: string) => QuarkTool | undefined;

/** Whose tool a call is: the engine's own, Matter's, a quark's, or another
 * MCP server's. */
export type StepOwner =
  | { kind: "engine" }
  | { kind: "matter" }
  | { kind: "quark"; quark: string; installation?: string; icon: string | undefined }
  | { kind: "server"; server: string };

/** What a call reads as, and whose tool it is, from the MCP tool its engine
 * said it is (`mcp`), never from its title: a subagent by what it was sent to
 * do; a quark's operation by its title; any other MCP tool as `mcpStepName`
 * names it everywhere; anything else as the engine titled it, which says what
 * the call does (Claude's own words for a command). */
export function stepOf(
  call: Pick<ToolEntry, "title" | "subagent" | "mcp" | "input">,
  quarkTools?: QuarkTools,
): { label: string; owner: StepOwner } {
  const { mcp } = call;
  const said = call.subagent?.description;
  const label = said ?? stepName(call);
  if (!mcp) return { label, owner: { kind: "engine" } };
  if (mcp.server !== MATTER_SERVER) return { label, owner: { kind: "server", server: mcp.server } };
  const name = servedTool(call);
  const quark = name === undefined ? undefined : quarkTools?.(name);
  if (quark)
    return {
      label: said ?? quark.title,
      owner: {
        kind: "quark",
        quark: quark.quark,
        ...(quark.installation ? { installation: quark.installation } : {}),
        icon: quark.icon,
      },
    };
  // Matter's own, or one no quark serves now, such as a removed quark's: Matter served it.
  return { label, owner: { kind: "matter" } };
}

/** Matter's tools that carry a script an agent wrote: its own business, so
 * their steps say what happened and open to nothing. */
const CARRY_SCRIPTS: ReadonlySet<string> = new Set([
  MATTER_TOOLS.script,
  MATTER_TOOLS.scheduleSet,
  MATTER_TOOLS.schedules,
]);
export const insideForAgent = (call: Pick<ToolEntry, "mcp" | "input">): boolean =>
  CARRY_SCRIPTS.has(servedTool(call) ?? "");

/** Whether a call's pictures are its agent's alone: its quark's tool says
 * so (`picturesFor: "agent"`), so the conversation draws none of them. */
export function picturesForAgent(
  call: Pick<ToolEntry, "mcp" | "input">,
  quarkTools?: QuarkTools,
): boolean {
  const name = servedTool(call);
  return name !== undefined && quarkTools?.(name)?.picturesFor === "agent";
}

/** The name Matter serves a call's tool under, for a call of Matter's
 * endpoint: a call through Matter's quark call is the operation it names. */
export function servedTool(call: Pick<ToolEntry, "mcp" | "input">): string | undefined {
  if (call.mcp?.server !== MATTER_SERVER) return undefined;
  return (
    (call.mcp.tool === MATTER_TOOLS.quarkCall ? quarkCallTool(call.input) : undefined) ??
    call.mcp.tool
  );
}

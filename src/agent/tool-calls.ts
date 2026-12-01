import { createHash } from "node:crypto";
import { ENTRY_ID_LIMIT, SUBAGENT_LINE_LIMIT, type ToolEntry } from "../home/transcript.ts";
import { isToolKind, TOOL_KIND_TITLES } from "../sdk/agent-tool-kinds.ts";
import type { ToolImage } from "../sdk/images.ts";
import { APP_RESULT_LIMIT } from "../sdk/mcp-apps.ts";
import type { ToolReport } from "./drivers/engine.ts";
import type { EngineId } from "./engines.ts";

/** A tool call's input and output are each capped in the transcript. */
export const TOOL_TEXT_LIMIT = 16_384;
const LOCATION_LIMIT = 16;
/** An edit's diff keeps at most this much of each side, and this many files. */
const DIFF_TEXT_LIMIT = 32_768;
const DIFF_LIMIT = 8;

/** Tool call ids are unique only within a session. Keep stored ids that fit;
 * a longer session uses all 256 bits of SHA-256 (64 hex characters). */
export function toolEntryId(sessionId: string, toolCallId: string): string {
  const id = `${sessionId}:${toolCallId}`;
  return [...id].length <= ENTRY_ID_LIMIT
    ? id
    : `${createHash("sha256").update(sessionId).digest("hex")}:${toolCallId}`;
}

/** A record's engine call, only when this session produces that exact id. */
export function toolCallId(sessionId: string, entryId: string): string | undefined {
  const prefix = `${sessionId}:`;
  const call = entryId.slice(entryId.startsWith(prefix) ? prefix.length : entryId.indexOf(":") + 1);
  return toolEntryId(sessionId, call) === entryId ? call : undefined;
}

/** The record of what one of Matter's calls (`UnderCall.id`) shows as a row
 * of its own: one for each call, whatever it shows next. */
export function cardRowId(call: string): string {
  return `card:${call}`;
}

/** Where a call new to the transcript belongs. */
interface NewCall {
  id: string;
  turn: string | null;
  parent?: string;
  /** When it first reported. */
  at: number;
  engine: EngineId;
  /** The engine's session it reports in now. */
  session: string;
}

/** A driver's report once its pictures are kept: the copies' records. */
export type KeptReport = Omit<ToolReport, "images"> & { images?: ToolImage[] };

/**
 * A driver's report applied to what the transcript has. Each field the report
 * carries replaces the last; one it leaves out keeps its value. What the
 * transcript keeps of it is capped: input and output by `TOOL_TEXT_LIMIT`,
 * with their whole length counted, and an edit too large to keep whole isn't
 * kept at all, since a cut side would read as removed.
 */
export function applyToolReport(
  previous: ToolEntry | undefined,
  report: KeptReport,
  call: NewCall,
): ToolEntry {
  const next: ToolEntry = previous
    ? { ...previous }
    : {
        kind: "tool",
        id: call.id,
        at: call.at,
        turn: call.turn,
        ...(call.parent ? { parent: call.parent } : {}),
        title: TOOL_KIND_TITLES[report.toolKind ?? "other"],
        status: "pending",
        engine: call.engine,
      };
  if (report.title)
    next.title = isToolKind(report.title) ? TOOL_KIND_TITLES[report.title] : report.title;
  if (report.status) next.status = report.status;
  if (report.toolKind) next.toolKind = report.toolKind;
  if (report.mcp) next.mcp = { server: report.mcp.server, tool: report.mcp.tool };
  if (report.images?.length) next.images = report.images;
  if (report.input !== undefined) {
    next.input = cap(report.input);
    next.inputChars = report.input.length;
  }
  if (report.output !== undefined) Object.assign(next, keptOutput(report.output));
  if (report.locations)
    next.locations = report.locations.slice(0, LOCATION_LIMIT).map((location) => ({
      path: location.path,
      ...(typeof location.line === "number" ? { line: location.line } : {}),
    }));
  // An app keeps the call's result for itself, whole and within its cap, and
  // the session it was reported in, the one its document opens through.
  const app = report.app
    ? {
        server: report.app.server,
        digest: report.app.digest,
        resource: report.app.resource,
        session: call.session,
      }
    : previous?.app;
  if (app) {
    const result = report.result ?? previous?.app?.result;
    const kept = result !== undefined && JSON.stringify(result).length <= APP_RESULT_LIMIT;
    next.app = {
      server: app.server,
      digest: app.digest,
      resource: app.resource,
      session: app.session,
      ...(kept ? { result } : {}),
    };
  }
  if (report.diffs) {
    const diffs = report.diffs
      .filter(
        (diff) =>
          diff.after.length <= DIFF_TEXT_LIMIT && (diff.before?.length ?? 0) <= DIFF_TEXT_LIMIT,
      )
      .slice(0, DIFF_LIMIT);
    if (diffs.length) next.diffs = diffs;
    else delete next.diffs;
  }
  return next;
}

/** More of a running command's output, after what came before; past the cap,
 * a chunk only counts. */
export function appendToolOutput(entry: ToolEntry, chunk: string): ToolEntry {
  const kept = entry.outputChars ?? 0;
  return {
    ...entry,
    ...(kept <= TOOL_TEXT_LIMIT ? { output: cap(`${entry.output ?? ""}${chunk}`) } : {}),
    outputChars: kept + chunk.length,
  };
}

/** A call's output as the transcript keeps it: capped, its whole length counted. */
export function keptOutput(text: string): { output: string; outputChars: number } {
  return { output: cap(text), outputChars: text.length };
}

/** A subagent's description or latest line, within what the transcript keeps of one. */
export function subagentLine(text: string): string {
  return text.length > SUBAGENT_LINE_LIMIT ? `${text.slice(0, SUBAGENT_LINE_LIMIT - 1)}…` : text;
}

function cap(text: string): string {
  return text.length > TOOL_TEXT_LIMIT ? `${text.slice(0, TOOL_TEXT_LIMIT - 1)}…` : text;
}

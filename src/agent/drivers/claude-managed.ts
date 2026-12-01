import { stat } from "node:fs/promises";
import * as Effect from "effect/Effect";

/** Where Claude Code reads an organisation's MCP policy on `platform`, as
 * its documentation names the path (code.claude.com/docs/en/managed-mcp). */
export function managedMcpFile(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-mcp.json";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-mcp.json";
  return "/etc/claude-code/managed-mcp.json";
}

/** Whether `file` is there: one that can't be read but exists still counts,
 * as Claude Code reads it as its organisation's policy. */
export const isThere = (file: string): Effect.Effect<boolean> =>
  Effect.promise(() =>
    stat(file).then(
      () => true,
      (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR",
    ),
  );

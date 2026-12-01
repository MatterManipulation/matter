// Where Claude Code reads an organisation's MCP policy (`managed-mcp.json`),
// per platform, as its documentation names the path
// (code.claude.com/docs/en/managed-mcp): its presence is what makes a read
// of Claude's choices leave MCP servers to that policy.
import { expect, test } from "vitest";
import { managedMcpFile } from "../src/agent/drivers/claude-managed.ts";

test("an organisation's MCP policy is read at its system path on each platform", () => {
  expect(managedMcpFile("darwin")).toBe("/Library/Application Support/ClaudeCode/managed-mcp.json");
  expect(managedMcpFile("linux")).toBe("/etc/claude-code/managed-mcp.json");
  expect(managedMcpFile("win32")).toBe("C:\\Program Files\\ClaudeCode\\managed-mcp.json");
});

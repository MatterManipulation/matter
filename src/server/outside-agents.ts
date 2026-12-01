import { launcherLine, launcherWords } from "../sdk/build/launcher-line.ts";
import type { ConnectCommand } from "../sdk/desktop.ts";

/** How each outside agent adds Matter: a command that starts `<home>/bin/matter mcp`,
 * which the client keeps in place of an address. */
export function connectCommands(home: string, platform: NodeJS.Platform): ConnectCommand[] {
  const [command, ...args] = launcherWords(home, platform);
  const line = launcherLine(home, platform);
  return [
    { client: "Claude Code", text: `claude mcp add --scope user matter -- ${line}` },
    { client: "Codex", text: `codex mcp add matter -- ${line}` },
    {
      client: "Any MCP client",
      text: JSON.stringify({ mcpServers: { matter: { command, args } } }, null, 2),
    },
  ];
}

import type { ServerIdentity } from "../../sdk/mcp-apps.ts";
import { parse } from "./codex-decode.ts";
import * as codex from "./codex-schemas.ts";
import { identityOf, reachedBy } from "./mcp-apps.ts";

/** Where Codex's configuration layer declares a server, as the person reads it. */
function declaredIn(layer: unknown): string | undefined {
  const parsed = parse(codex.configLayer, layer);
  if (!parsed.success) return undefined;
  switch (parsed.data.type) {
    case "user":
      return "your config.toml";
    case "project":
      return parsed.data.dotCodexFolder ?? "the project's .codex";
    case "system":
      return "the system's config.toml";
    case "sessionFlags":
      return "this session";
    default:
      return "your organization's settings";
  }
}

/** Which server Codex says `server` is, in a thread working in `folder`: its
 * plugin and web origin, and, when the folder's configuration declares it,
 * the layer it came from, the directory a command runs in (its own, or the
 * folder) and how it is reached, without its environment or headers. */
export function codexServerIdentity(
  server: { name: string; pluginId?: string | null; httpOrigin?: string | null },
  setup: codex.McpServersConfig,
  folder: string,
): ServerIdentity {
  const declared = setup.config.mcp_servers?.[server.name];
  const key = `mcp_servers.${server.name}.`;
  const layer = (setup.origins[`${key}url`] ?? setup.origins[`${key}command`])?.name ?? null;
  return identityOf(
    {
      plugin: server.pluginId ?? null,
      origin: server.httpOrigin ?? null,
      layer,
      directory: declared?.command ? (declared.cwd ?? folder) : null,
      reached: declared
        ? {
            command: declared.command ?? null,
            args: declared.args ?? [],
            url: declared.url ?? null,
          }
        : null,
    },
    {
      declared: server.pluginId
        ? `plugin ${server.pluginId}`
        : (declaredIn(layer) ?? "Codex's configuration"),
      reached: reachedBy({
        url: declared?.url ?? server.httpOrigin ?? null,
        command: declared?.command ?? null,
      }),
    },
  );
}

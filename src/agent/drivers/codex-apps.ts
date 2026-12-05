import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { JsonValue } from "../../sdk/json.ts";
import { parse } from "./codex-decode.ts";
import * as codex from "./codex-schemas.ts";
import { codexServerIdentity } from "./codex-server-identity.ts";
import { AppUnavailable, type CallFailure, type McpApp, type McpApps } from "./engine.ts";
import type { JsonRpcPeer } from "./json-rpc.ts";
import {
  appCatalogue,
  appDocument,
  appUnavailable,
  type Listing,
  type ServerState,
  toolResult,
  untilStarted,
} from "./mcp-apps.ts";

const title = Schema.String.check(Schema.makeFilter<string>((value) => [...value].length > 0));
const annotatedTitle = Schema.Struct({ title });
const readOnlyHint = Schema.Struct({ readOnlyHint: Schema.Literal(true) });
const keyOf = (server: string, tool: string) => `${server}\u0000${tool}`;

/** Codex's MCP servers through the shared catalogue: Codex lists them a page
 * at a time, and says when a server's startup changed (`updated`). */
export function codexApps(
  peer: JsonRpcPeer,
  folder: string,
  thread: () => string,
  fork: (effect: Effect.Effect<void>) => void,
) {
  const listeners = new Set<() => void>();
  const updated = Effect.sync(() => {
    for (const changed of listeners) changed();
  });
  const list = Effect.fn("CodexApps.list")(
    function* () {
      const setup = yield* peer.request(
        "config/read",
        { includeLayers: false, cwd: folder },
        codex.mcpServersConfig,
      );
      const listing: Listing = { tools: [], servers: new Map() };
      let cursor: string | null = null;
      do {
        const page: typeof codex.mcpServersPage.Type = yield* peer.request(
          "mcpServerStatus/list",
          { threadId: thread(), detail: "toolsAndAuthOnly", ...(cursor ? { cursor } : {}) },
          codex.mcpServersPage,
        );
        for (const server of page.data) {
          listing.servers.set(server.name, codexServerIdentity(server, setup, folder));
          for (const tool of Object.values(server.tools)) {
            if (!tool) continue;
            const meta = parse(annotatedTitle, tool.annotations).data;
            const name = parse(title, tool.title).data ?? meta?.title;
            listing.tools.push({
              key: keyOf(server.name, tool.name),
              server: server.name,
              name: tool.name,
              ...(name ? { title: name } : {}),
              meta: tool._meta,
              readOnly: parse(readOnlyHint, tool.annotations).success,
            });
          }
        }
        cursor = page.nextCursor;
      } while (cursor);
      return listing;
    },
    Effect.mapError(
      (cause) =>
        new AppUnavailable({ message: "The engine couldn't list its MCP servers.", cause }),
    ),
  );
  const catalogue = appCatalogue(list, fork);
  /** Whether `server` runs, as Codex lists it now. */
  const serverState = Effect.fn("CodexApps.serverState")(function* (
    server: string,
  ): Effect.fn.Return<ServerState, CallFailure> {
    const page = yield* peer.request(
      "mcpServerStatus/list",
      { threadId: thread(), detail: "toolsAndAuthOnly", serverName: server },
      codex.mcpServersPage,
    );
    const listed = page.data.find((each) => each.name === server);
    if (!listed) return { stopped: "Codex doesn't list it" };
    const status = listed.runtimeStatus;
    // `notStarted` is a server Codex starts on its first use (0.172's lazy
    // stdio startup, on by default): a read starts it and waits for it.
    if (status === undefined || status === "connected" || status === "notStarted") return "started";
    if (status === null || status === "starting") return "starting";
    return { stopped: status };
  });
  const starts = (changed: () => void) => {
    listeners.add(changed);
    return () => listeners.delete(changed);
  };
  const apps: McpApps = {
    serverIdentity: catalogue.identity,
    readResource: Effect.fn("CodexApps.readResource")(function* (server, uri) {
      yield* untilStarted(server, () => serverState(server), starts);
      const answer = yield* peer.request(
        "mcpServer/resource/read",
        { threadId: thread(), server, uri },
        Schema.Unknown,
      );
      return yield* Effect.try({ try: () => appDocument(answer, uri), catch: appUnavailable });
    }),
    callTool: Effect.fn("CodexApps.callTool")(function* (server, digest, name, args, allow) {
      yield* catalogue.authorize(server, digest, name, allow);
      return (yield* peer.request(
        "mcpServer/tool/call",
        { threadId: thread(), server, tool: name, arguments: args },
        toolResult,
      )) as JsonValue;
    }),
  };
  return {
    apps,
    read: catalogue.read,
    updated,
    appOf: (server: string, tool: string, found: (app: McpApp) => void) =>
      catalogue.appOf(keyOf(server, tool), found),
  };
}

import { createHash } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Connector, ConnectorAction, ConnectorList } from "../../contract/integrations.ts";
import type { JsonValue } from "../../sdk/json.ts";
import { FOLLOW_BACKOFF } from "../follow-pace.ts";
import { parse } from "./codex-decode.ts";
import * as codex from "./codex-schemas.ts";
import { connectorCalls, type ListedConnectorTool } from "./connector-calls.ts";
import {
  type CallFailure,
  type ConnectorCalls,
  EngineRefused,
  EngineUnreadable,
} from "./engine.ts";
import type { JsonRpcPeer } from "./json-rpc.ts";
import { toolResult } from "./mcp-apps.ts";

/** Only Codex's ChatGPT setup route for this exact app, with no tracking
 * or credentials. A missing link leaves the directory itself available. */
const setup = /^https:\/\/chatgpt\.com\/apps\/[\w-]+\/([\w-]+)$/;

/** The app server supplies either a built-in ChatGPT image or a signed
 * directory asset. Leave other origins and arbitrary paths alone. */
export function appIcon(assets: unknown, logo: unknown) {
  const icons = Option.getOrUndefined(codex.readAppIcons(assets));
  for (const value of [icons?.["256_square"], icons?.["256_circle"], icons?.original, logo]) {
    if (typeof value !== "string" || value.length > 2048) continue;
    if (/^(?:https:\/\/chatgpt\.com)?\/images\/ecosystem\/apps\/[\w-]+\/icon\.png$/.test(value))
      return new URL(value, "https://chatgpt.com").href;
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.hash) continue;
    if (
      (url.origin === "https://files.openai.com" && url.pathname === "/content") ||
      (url.origin === "https://chatgpt.com" && url.pathname === "/backend-api/estuary/content")
    )
      return url.href;
  }
}

/** Who a list is for. One email can hold a personal account and a workspace,
 * whose directories differ. */
const accountOf = Effect.fn("Codex.accountOf")(function* (peer: JsonRpcPeer) {
  const { account } = yield* peer.request("account/read", {}, codex.accountRead);
  if (account?.type !== "chatgpt") return undefined;
  const { email, planType, workspaceName } = account;
  if (!email) return {};
  return {
    accountEmail: email,
    account: createHash("sha256")
      .update([email, planType, workspaceName].map((part) => part ?? "").join("\0"))
      .digest("base64url"),
  };
});

/** The names, descriptions and logos of exactly `ids`. */
const detailsOf = (peer: JsonRpcPeer, ids: readonly string[]) =>
  peer.request("app/read", { appIds: ids, includeTools: false }, codex.appDetails).pipe(
    Effect.map(({ apps }) =>
      apps.map(({ iconUrl, iconUrlDark, ...app }) => ({
        ...app,
        icon: appIcon(undefined, iconUrl) ?? appIcon(undefined, iconUrlDark),
      })),
    ),
  );

/** Fresh logo links by app: the directory's are signed and expire. */
export const codexLogos = (peer: JsonRpcPeer, ids: readonly string[]) =>
  detailsOf(peer, ids).pipe(
    Effect.map((apps) =>
      Object.fromEntries(apps.flatMap(({ id, icon }) => (icon ? [[id, icon]] : []))),
    ),
  );

export const codexIntegrations = Effect.fn("Codex.integrations")(function* (
  peer: JsonRpcPeer,
): Effect.fn.Return<ConnectorList, CallFailure> {
  const account = yield* accountOf(peer);
  if (!account) return { signedOut: true, items: [] };
  const { apps } = yield* peer.request(
    "app/installed",
    { forceRefresh: true },
    codex.installedApps,
  );
  // Only this says what is connected. Some private apps appear nowhere else.
  const items = new Map<string, Connector>();
  for (const { id, runtimeName, enabled, callable } of apps) {
    items.set(id, {
      id,
      name: runtimeName || id,
      ...(account.accountEmail ? { switchable: true } : {}),
      state: !enabled ? "disabled" : callable ? "ready" : "enabled",
    });
  }
  // The full catalogue can take minutes. Read names and icons for installed
  // IDs only. Keep the runtime snapshot even if this optional call stalls.
  yield* Effect.gen(function* () {
    const ids = [...items.keys()];
    for (let i = 0; i < ids.length; i += 100) {
      for (const app of yield* detailsOf(peer, ids.slice(i, i + 100))) {
        const { id, name, description, icon, pluginDisplayNames: plugins } = app;
        const item = items.get(id);
        if (!item) continue;
        items.set(id, {
          ...item,
          name: name.trim() || item.name,
          ...(description?.trim() ? { description: description.trim() } : {}),
          ...(icon ? { icon } : {}),
          ...(plugins?.length ? { plugins } : {}),
        });
      }
    }
  }).pipe(
    Effect.timeout("3 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  return { ...account, items: [...items.values()] };
});

/** Codex's own server for the account's apps: every connector's tools. Its
 * other servers are this computer's, and one may mark a tool that runs any
 * code read-only (`node_repl`), so none of theirs is listed. */
const APPS_SERVER = "codex_apps";
const START_LOOKS = 15;
const appMeta = Schema.Struct({ connector_name: Schema.NonEmptyString });
const readOnly = Schema.Struct({ readOnlyHint: Schema.Literal(true) });
const threadStarted = Schema.Struct({ thread: Schema.Struct({ id: Schema.String }) });

/** The account's connectors in a thread no one prompts, which Codex keeps nowhere. */
export const codexConnectors = Effect.fn("Codex.connectors")(function* (
  peer: JsonRpcPeer,
  folder: string,
): Effect.fn.Return<ConnectorCalls, CallFailure> {
  const { thread } = yield* peer.request(
    "thread/start",
    { cwd: folder, ephemeral: true, approvalPolicy: "never", sandbox: "read-only" },
    threadStarted,
  );
  // Codex's own is in no configuration: one that is, is someone else's by its name.
  const { config } = yield* peer.request(
    "config/read",
    { includeLayers: false, cwd: folder },
    codex.mcpServersConfig,
  );
  if (config.mcp_servers?.[APPS_SERVER])
    return yield* new EngineRefused({
      message: `Codex's settings name an MCP server ${APPS_SERVER}, which is Codex's own name`,
    });
  const read = Effect.gen(function* () {
    let starting = false;
    const tools: ListedConnectorTool<string>[] = [];
    let cursor: string | null = null;
    do {
      const page: typeof codex.mcpServersPage.Type = yield* peer.request(
        "mcpServerStatus/list",
        {
          threadId: thread.id,
          detail: "toolsAndAuthOnly",
          serverName: APPS_SERVER,
          ...(cursor ? { cursor } : {}),
        },
        codex.mcpServersPage,
      );
      for (const server of page.data) {
        if (server.name !== APPS_SERVER || server.pluginId) continue;
        // Null is one still starting, as `CodexApps.serverState` reads it.
        starting =
          server.runtimeStatus === null ||
          server.runtimeStatus === "starting" ||
          server.runtimeStatus === "notStarted";
        for (const tool of Object.values(server.tools)) {
          const app = parse(appMeta, tool?._meta).data;
          if (!tool || !app || !parse(readOnly, tool.annotations).success) continue;
          tools.push({
            connector: app.connector_name,
            name: tool.name,
            ...(typeof tool.description === "string" ? { description: tool.description } : {}),
            ...(tool.inputSchema == null ? {} : { takes: tool.inputSchema as JsonValue }),
            ...(tool.outputSchema == null ? {} : { gives: tool.outputSchema as JsonValue }),
            key: tool.name,
          });
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return { tools, starting };
  });
  // Still starting with none listed yet, they read as gone: it waits a little.
  const list = Effect.gen(function* () {
    let now = yield* read;
    for (let looks = 0; now.starting && !now.tools.length && looks < START_LOOKS; looks++) {
      yield* Effect.sleep("1 second");
      now = yield* read;
    }
    return now.tools;
  });
  return connectorCalls(list, (tool, input) =>
    peer.request(
      "mcpServer/tool/call",
      { threadId: thread.id, server: APPS_SERVER, tool, arguments: input },
      toolResult,
    ),
  );
});

/** Every app the account could add. It says nothing about which are connected:
 * `codexIntegrations` reads that, and it decides. */
export const codexDirectory = Effect.fn("Codex.directory")(function* (
  peer: JsonRpcPeer,
): Effect.fn.Return<ConnectorList, CallFailure> {
  const account = yield* accountOf(peer);
  if (!account) return { signedOut: true, items: [] };
  const items = new Map<string, Connector>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    // Codex sometimes answers this slow read with an internal error, and the
    // same read then works. Ask once more before saying it failed.
    const page: typeof codex.appPage.Type = yield* peer
      .request("app/list", { cursor, limit: 6000, forceRefetch: false }, codex.appPage)
      .pipe(
        Effect.retry({
          times: 1,
          while: (error) => error instanceof EngineRefused,
          schedule: FOLLOW_BACKOFF,
        }),
      );
    for (const app of page.data) {
      const { id, name, description, installUrl } = app;
      const icon = appIcon(app.iconAssets, app.logoUrl);
      items.set(id, {
        id,
        name,
        state: "available",
        ...(icon ? { icon } : {}),
        ...(description ? { description } : {}),
        ...(installUrl && setup.exec(installUrl)?.[1] === id ? { url: installUrl } : {}),
      });
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor))
      return yield* Effect.fail(
        new EngineUnreadable({ message: "Codex repeated a connector page" }),
      );
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { ...account, items: [...items.values()] };
});

/** Writes one of the person's Codex settings. */
export const writeSetting = (peer: JsonRpcPeer, keyPath: string, value: boolean) =>
  peer.request(
    "config/value/write",
    { keyPath, value, mergeStrategy: "upsert" },
    Schema.Struct({ status: Schema.Literal("ok") }),
  );

/** Codex owns this setting across chats. Check the account and installed ID
 * again before writing. A directory entry alone never authorizes a change. */
export const setCodexIntegration = Effect.fn("Codex.setIntegration")(function* (
  peer: JsonRpcPeer,
  action: Exclude<ConnectorAction, { marketplace: string }>,
) {
  const { account } = yield* peer.request("account/read", {}, codex.accountRead);
  if (account?.type !== "chatgpt" || account.email !== action.accountEmail)
    return yield* new EngineRefused({ message: "The Codex account changed." });
  const { apps } = yield* peer.request(
    "app/installed",
    { forceRefresh: true },
    codex.installedApps,
  );
  if (
    !apps.some((app) => app.id === action.name && app.enabled === (action.kind === "disable-app"))
  )
    return yield* new EngineRefused({ message: "The connector list changed." });
  yield* writeSetting(peer, `apps."${action.name}".enabled`, action.kind === "enable-app");
});

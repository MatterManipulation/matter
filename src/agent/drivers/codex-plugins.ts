import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  type Connector,
  type ConnectorAction,
  type ConnectorList,
  validPluginName,
} from "../../contract/integrations.ts";
import { appIcon } from "./codex-integrations.ts";
import * as codex from "./codex-schemas.ts";
import { type CallFailure, EngineRefused } from "./engine.ts";
import type { JsonRpcPeer } from "./json-rpc.ts";

type Market = (typeof codex.pluginMarkets.Type.marketplaces)[number];
type Plugin = Market["plugins"][number];
const builtIn = new Set(["openai-bundled", "openai-bundled-alpha", "openai-primary-runtime"]);

const markets = (peer: JsonRpcPeer, directory: boolean) =>
  directory
    ? peer.request("plugin/list", { forceRefetch: false }, codex.pluginMarkets)
    : peer.request("plugin/installed", {}, codex.pluginMarkets);

function options(market: Market, plugin: Plugin) {
  const local = market.path !== null && ["local", "git", "npm"].includes(plugin.source.type);
  const remote = market.path === null && plugin.source.type === "remote";
  const allowed =
    (local || remote) &&
    plugin.installPolicy === "AVAILABLE" &&
    plugin.availability === "AVAILABLE";
  return {
    install: !plugin.installed && allowed,
    toggle: plugin.installed && allowed,
    remove: plugin.installed && allowed && local && !builtIn.has(market.name),
    remote,
  };
}

/** The installed response is small even when the full marketplace is tens
 * of MB. Keep only display fields and the two names Codex needs for edits. */
export const codexPlugins = Effect.fn("Codex.plugins")(function* (
  peer: JsonRpcPeer,
  directory: boolean,
): Effect.fn.Return<ConnectorList, CallFailure> {
  const reply = yield* markets(peer, directory);
  const rows = new Map<string, Connector>();
  const repeated = new Set<string>();
  for (const market of reply.marketplaces) {
    for (const plugin of market.plugins) {
      if (plugin.id !== `${plugin.name}@${market.name}` || (!directory && !plugin.installed))
        continue;
      const { install, remove, toggle, remote } = options(market, plugin);
      if (!plugin.installed && !install) continue;
      // A repeated name in one marketplace cannot unambiguously identify
      // an install. Installed entries have their own authoritative lookup.
      const existing = rows.get(plugin.id);
      if (existing) {
        if (existing.state !== "available") continue;
        if (!plugin.installed) repeated.add(plugin.id);
      }
      const info = plugin.interface;
      const description = info?.shortDescription?.trim();
      const icon = appIcon(undefined, info?.logoUrl) ?? appIcon(undefined, info?.logoDarkUrl);
      rows.set(plugin.id, {
        id: plugin.name,
        marketplace: market.name,
        name: info?.displayName?.trim() || plugin.name,
        ...(description ? { description } : {}),
        ...(icon ? { icon } : {}),
        state: plugin.installed ? (plugin.enabled ? "enabled" : "disabled") : "available",
        ...(toggle ? { switchable: true } : {}),
        ...(remove ? { removable: true } : {}),
        ...(install && remote ? { accountInstall: true } : {}),
      });
    }
  }
  for (const id of repeated) if (rows.get(id)?.state === "available") rows.delete(id);
  return {
    items: [...rows.values()],
    ...(reply.marketplaceLoadErrors.length ? { directoryUnavailable: true } : {}),
  };
});

const changed = () =>
  new EngineRefused({ message: "The plugin list changed. Refresh and try again." });

/** Re-resolve the exact selection in this process immediately before the
 * change. A window cannot submit a path or turn a local install into a remote one. */
export const setCodexPlugin = Effect.fn("Codex.setPlugin")(function* (
  peer: JsonRpcPeer,
  action: Extract<ConnectorAction, { marketplace: string }>,
) {
  if (
    action.engine !== "codex" ||
    !validPluginName(action.name) ||
    !validPluginName(action.marketplace)
  )
    return yield* changed();
  const id = `${action.name}@${action.marketplace}`;
  const reply = yield* markets(peer, action.kind === "install");
  const matches = reply.marketplaces.flatMap((market) =>
    market.plugins
      .filter(
        (plugin) =>
          plugin.id === id || (market.name === action.marketplace && plugin.name === action.name),
      )
      .map((plugin) => ({ market, plugin })),
  );
  const target = matches[0];
  if (
    !target ||
    matches.length !== 1 ||
    target.market.name !== action.marketplace ||
    target.plugin.name !== action.name ||
    target.plugin.id !== id
  )
    return yield* changed();
  const { market, plugin } = target;
  const { install, toggle, remove, remote } = options(market, plugin);
  if (action.kind === "install") {
    if (!install || !!action.accountInstall !== remote) return yield* changed();
    yield* peer.request(
      "plugin/install",
      {
        pluginName: plugin.name,
        ...(remote ? { remoteMarketplaceName: market.name } : { marketplacePath: market.path }),
      },
      codex.done,
    );
  } else if (action.kind === "uninstall") {
    if (!remove) return yield* changed();
    yield* peer.request("plugin/uninstall", { pluginId: id }, codex.done);
  } else {
    if (!toggle || plugin.enabled !== (action.kind === "disable")) return yield* changed();
    yield* peer.request(
      "config/value/write",
      {
        keyPath: `plugins."${id}".enabled`,
        value: action.kind === "enable",
        mergeStrategy: "upsert",
      },
      Schema.Struct({ status: Schema.Literal("ok") }),
    );
  }
});

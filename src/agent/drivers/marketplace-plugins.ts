import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { type Connector, validPluginName } from "../../contract/integrations.ts";
import { command, type PluginProgram } from "./connector-command.ts";
import { type EngineLauncher, EngineRefused } from "./engine.ts";

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

const availableEntry = Schema.Struct({
  pluginId: Schema.NonEmptyString,
  marketplaceName: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  displayName: optionalText,
  label: optionalText,
  description: optionalText,
  installPolicy: optionalText,
});

const claudeInstalledEntry = Schema.Struct({
  id: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  scope: optionalText,
  /** Only on a marketplace install, never on a plugin from a skills folder. */
  installedAt: optionalText,
  displayName: optionalText,
  label: optionalText,
  description: optionalText,
});

const decodeClaudeAvailable = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      installed: Schema.Array(claudeInstalledEntry),
      available: Schema.Array(availableEntry),
    }),
  ),
);

const decodeClaudeInstalled = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(claudeInstalledEntry)),
);

const cleanText = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : undefined;
};

const labelOf = (entry: { readonly displayName?: string | null; readonly label?: string | null }) =>
  cleanText(entry.displayName) ?? cleanText(entry.label);

const exactTarget = (pluginId: string, name: string, marketplace: string) =>
  !name.includes("@") && !marketplace.includes("@") && pluginId === `${name}@${marketplace}`;

function splitPluginId(value: string) {
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@") || at === value.length - 1) return undefined;
  return { id: value.slice(0, at), marketplace: value.slice(at + 1) };
}

const unreadable = () =>
  new EngineRefused({
    message: `Claude couldn’t list its plugins. Check its version in Settings → Providers.`,
  });

const keyOf = (id: string, marketplace: string) => `${id}\0${marketplace}`;

type Shown = Pick<Connector, "id" | "marketplace" | "name" | "description">;
type InstalledPlugin = Connector & { readonly marketplace: string };

/** What a listed plugin shows, installed or not. */
const shown = (
  entry: Parameters<typeof labelOf>[0] & { readonly description?: string | null },
  id: string,
  marketplace: string,
) => {
  const description = cleanText(entry.description);
  return {
    id,
    marketplace,
    name: labelOf(entry) ?? id,
    ...(description ? { description } : {}),
  };
};

/** One plugin listed twice: the first's own words, else the second's. */
const merged = (first: Shown, second: Shown): Shown => {
  const description = first.description ?? second.description;
  return {
    id: first.id,
    ...(first.marketplace ? { marketplace: first.marketplace } : {}),
    name: first.name !== first.id ? first.name : second.name,
    ...(description ? { description } : {}),
  };
};

const claudeInstalled = (
  entries: readonly (typeof claudeInstalledEntry.Type)[],
): InstalledPlugin[] =>
  entries.flatMap((entry) => {
    const parsed = splitPluginId(entry.id);
    if (!parsed) return [];
    const own =
      entry.scope === "user" && validPluginName(parsed.id) && validPluginName(parsed.marketplace);
    return {
      ...shown(entry, parsed.id, parsed.marketplace),
      state: entry.enabled ? "enabled" : "disabled",
      ...(own ? { switchable: true } : {}),
      ...(own && entry.installedAt ? { removable: true } : {}),
    };
  });

const readSnapshot = Effect.fn("Integrations.readPlugins")(function* (
  program: PluginProgram,
  available: boolean,
) {
  const args = available
    ? (["plugin", "list", "--available", "--json"] as const)
    : (["plugin", "list", "--json"] as const);
  const { code, stdout } = yield* command(program, args);
  if (code !== 0) return yield* unreadable();
  const fail = () => unreadable();
  if (available) {
    const data = yield* decodeClaudeAvailable(stdout).pipe(Effect.mapError(fail));
    return {
      installed: claudeInstalled(data.installed),
      available: data.available,
    };
  }
  const data = yield* decodeClaudeInstalled(stdout).pipe(Effect.mapError(fail));
  return { installed: claudeInstalled(data), available: [] };
});

/** Lists Claude CLI marketplace plugins as Connector rows, separate
 * from hosted account connectors. Set `available` to `false` for the quick
 * installed-only snapshot. */
export const marketplacePlugins = Effect.fn("Integrations.marketplacePlugins")(function* (
  program: PluginProgram,
  available = true,
): Effect.fn.Return<readonly Connector[], EngineRefused, EngineLauncher | Scope.Scope> {
  const snapshot = yield* readSnapshot(program, available);
  const rows = new Map<string, Connector>();

  for (const item of snapshot.installed) {
    const key = keyOf(item.id, item.marketplace);
    const existing = rows.get(key);
    // Multiple installed scopes for the same plugin cannot be changed unambiguously.
    rows.set(
      key,
      existing
        ? {
            ...merged(existing, item),
            state: existing.state === "enabled" ? "enabled" : item.state,
          }
        : item,
    );
  }

  for (const entry of snapshot.available) {
    if (!exactTarget(entry.pluginId, entry.name, entry.marketplaceName)) continue;
    const key = keyOf(entry.name, entry.marketplaceName);
    const item = shown(entry, entry.name, entry.marketplaceName);
    const existing = rows.get(key);
    if (existing) rows.set(key, { ...existing, ...merged(existing, item) });
    else rows.set(key, { ...item, state: "available" });
  }

  return [...rows.values()];
});

/** Installs one marketplace plugin after validating its name and marketplace
 * and rechecking the fresh `--available --json` list for an exact uninstalled match. */
export const installMarketplacePlugin = Effect.fn("Integrations.installMarketplacePlugin")(
  function* (
    program: PluginProgram,
    name: string,
    marketplace: string,
  ): Effect.fn.Return<void, EngineRefused, EngineLauncher | Scope.Scope> {
    if (!validPluginName(name) || !validPluginName(marketplace))
      return yield* new EngineRefused({ message: "The plugin name isn’t valid." });

    const targetId = `${name}@${marketplace}`;
    const snapshot = yield* readSnapshot(program, true);

    if (snapshot.installed.some((item) => item.id === name && item.marketplace === marketplace))
      return yield* new EngineRefused({
        message: "The plugin list changed. Refresh and try again.",
      });

    const related = snapshot.available.filter(
      (item) =>
        item.pluginId === targetId || (item.name === name && item.marketplaceName === marketplace),
    );
    const exact = related.filter(
      (item) =>
        item.name === name &&
        item.marketplaceName === marketplace &&
        exactTarget(item.pluginId, item.name, item.marketplaceName) &&
        item.installPolicy !== "NOT_AVAILABLE",
    );
    if (related.length !== 1 || exact.length !== 1)
      return yield* new EngineRefused({
        message: "The plugin list changed. Refresh and try again.",
      });

    const args = ["plugin", "install", targetId, "--json"];
    const { code } = yield* command(program, args);
    if (code !== 0)
      return yield* new EngineRefused({
        message: `Claude couldn’t install this plugin. Check its marketplace and try again.`,
      });
  },
);

/** Uninstalls one plugin of the person's own after rechecking the fresh
 * installed list. Claude can still delete options and secrets on removal. */
export const uninstallMarketplacePlugin = Effect.fn("Integrations.uninstallMarketplacePlugin")(
  function* (
    program: PluginProgram,
    name: string,
    marketplace: string,
  ): Effect.fn.Return<void, EngineRefused, EngineLauncher | Scope.Scope> {
    const plugins = yield* marketplacePlugins(program, false);
    const target = plugins.find((item) => item.id === name && item.marketplace === marketplace);
    if (!target?.removable)
      return yield* new EngineRefused({
        message: "The plugin list changed. Refresh and try again.",
      });
    const targetId = `${name}@${marketplace}`;
    const args = ["plugin", "uninstall", targetId, "--scope", "user", "--keep-data", "--json"];
    const { code } = yield* command(program, args);
    if (code !== 0)
      return yield* new EngineRefused({
        message: `Claude couldn’t uninstall this plugin. Refresh to see what changed.`,
      });
  },
);

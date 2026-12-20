import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  type Connector,
  type ConnectorList,
  validPluginName,
} from "../../contract/integrations.ts";
import { pluginDetails } from "./antigravity-plugin-icon.ts";
import { type GoogleEntry, googleCatalog } from "./connector-catalog.ts";
import { command, type PluginProgram } from "./connector-command.ts";
import { EngineRefused } from "./engine.ts";

const readPlugins = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        name: Schema.NonEmptyString,
        enabled: Schema.Boolean,
        // Optional manifest with the plugin's title, description and logo.
        path: Schema.optionalKey(Schema.Unknown),
        // The marketplace it was installed from.
        source: Schema.optionalKey(Schema.Unknown),
      }),
    ),
  ),
);
const unreadable = () =>
  new EngineRefused({
    message: "Antigravity couldn't list its plugins. Check its version in Settings → Providers.",
  });

/** All of a list's icons, before encoding. Later plugins go without. */
const ICONS_MAX_BYTES = 2 * 1024 * 1024;
/** Installed plugins wait no longer than this for the public directory. */
const DIRECTORY_WITHIN = "3 seconds";

const installed = Effect.fn("Antigravity.installed")(function* (program: PluginProgram) {
  const { code, stdout } = yield* command(program, ["plugin", "list", "--json"]);
  if (code !== 0) return yield* unreadable();
  return yield* readPlugins(stdout).pipe(Effect.mapError(unreadable));
});

const MARKETPLACES: readonly unknown[] = [
  "antigravity-plugins-official",
  "antigravity-plugins-partners",
] satisfies GoogleEntry["marketplace"][];

/** Uninstall takes only a name and deletes the plugin's files: the name must
 * be one plugin's, and that one installed from a marketplace. */
function removable(plugins: Effect.Success<ReturnType<typeof installed>>, name: string) {
  const named = plugins.filter((plugin) => plugin.name === name);
  return validPluginName(name) && named.length === 1 && MARKETPLACES.includes(named[0]?.source);
}

/** Antigravity reports installed plugins, not whether their services are signed in. */
export const pluginsOf = Effect.fn("Antigravity.plugins")(function* (
  program: PluginProgram,
  directory = false,
) {
  const [plugins, catalog] = yield* Effect.all(
    [
      installed(program),
      directory
        ? googleCatalog.pipe(
            Effect.timeout(DIRECTORY_WITHIN),
            Effect.orElseSucceed(() => undefined),
          )
        : Effect.succeed([]),
    ],
    { concurrency: 2 },
  );
  const items: Connector[] = [];
  let left = ICONS_MAX_BYTES;
  for (const { name, enabled, path } of plugins) {
    const details = yield* pluginDetails(path, left);
    const icon = details?.icon;
    left -= icon?.size ?? 0;
    items.push({
      id: name,
      name: details?.name || name,
      ...(details?.description ? { description: details.description } : {}),
      state: enabled ? "enabled" : "disabled",
      ...(removable(plugins, name) ? { removable: true } : {}),
      ...(icon ? { icon: icon.url } : {}),
    });
  }
  // The CLI addresses installed plugins by name, whatever their origin.
  const names = new Set(items.map((item) => item.id));
  for (const entry of catalog ?? []) {
    if (!names.has(entry.id)) items.push({ ...entry, state: "available" });
  }
  return { items, ...(catalog ? {} : { directoryUnavailable: true }) } satisfies ConnectorList;
});

export const setPlugin = Effect.fn("Antigravity.setPlugin")(function* (
  program: PluginProgram,
  kind: "enable" | "disable" | "uninstall",
  name: string,
) {
  const plugins = yield* installed(program);
  const target = plugins.filter((plugin) => plugin.name === name);
  const ready =
    kind === "uninstall"
      ? removable(plugins, name)
      : target.length === 1 && target[0]?.enabled === (kind === "disable");
  if (!ready)
    return yield* new EngineRefused({ message: "The plugin list changed. Refresh and try again." });
  const { code } = yield* command(program, ["plugin", kind, name]);
  if (code !== 0)
    return yield* new EngineRefused({
      message: `Antigravity couldn't ${kind} this plugin. Check it in Antigravity.`,
    });
});

export const installGooglePlugin = Effect.fn("Antigravity.installPlugin")(function* (
  program: PluginProgram,
  name: string,
  marketplace: string,
) {
  const match = (yield* googleCatalog).some(
    (entry) => entry.id === name && entry.marketplace === marketplace,
  );
  if (!match || (yield* installed(program)).some((item) => item.name === name))
    return yield* new EngineRefused({ message: "The plugin list changed. Refresh and try again." });
  const { code } = yield* command(program, ["plugin", "install", `${name}@${marketplace}`]);
  if (code !== 0)
    return yield* new EngineRefused({
      message: "Antigravity couldn’t install this plugin. Check its marketplace and try again.",
    });
});

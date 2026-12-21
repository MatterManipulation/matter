import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Connector, ConnectorList } from "../../contract/integrations.ts";
import { pluginDetails } from "./antigravity-plugin-icon.ts";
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

const installed = Effect.fn("Antigravity.installed")(function* (program: PluginProgram) {
  const { code, stdout } = yield* command(program, ["plugin", "list", "--json"]);
  if (code !== 0) return yield* unreadable();
  return yield* readPlugins(stdout).pipe(Effect.mapError(unreadable));
});

/** Antigravity reports installed plugins, not whether their services are signed
 * in, and signs in to one only in its own program: Matter shows the list and
 * changes nothing in it. */
export const pluginsOf = Effect.fn("Antigravity.plugins")(function* (program: PluginProgram) {
  const items: Connector[] = [];
  let left = ICONS_MAX_BYTES;
  for (const { name, enabled, path } of yield* installed(program)) {
    const details = yield* pluginDetails(path, left);
    const icon = details?.icon;
    left -= icon?.size ?? 0;
    items.push({
      id: name,
      name: details?.name || name,
      ...(details?.description ? { description: details.description } : {}),
      state: enabled ? "enabled" : "disabled",
      ...(icon ? { icon: icon.url } : {}),
    });
  }
  return { items } satisfies ConnectorList;
});

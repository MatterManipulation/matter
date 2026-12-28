import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ConnectorTool } from "../../contract/integrations.ts";
import type { JsonValue } from "../../sdk/json.ts";
import { type CallFailure, type ConnectorCalls, EngineRefused } from "./engine.ts";
import type { toolResult } from "./mcp-apps.ts";

/** A connector's tool as its engine lists it, with what the engine calls it by. */
export interface ListedConnectorTool<Key> extends ConnectorTool {
  readonly key: Key;
}

const textBlock = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String });
const parsed = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

/** What a tool answered, as a script reads it: its structured value, else its
 * text, read as JSON where it is. One that says it failed fails. */
const scriptValue = Effect.fnUntraced(function* (tool: string, result: typeof toolResult.Type) {
  const text = result.content
    .flatMap((block) => Option.toArray(Schema.decodeUnknownOption(textBlock)(block)))
    .map((block) => block.text)
    .join("\n");
  if (result.isError)
    return yield* new EngineRefused({ message: text.slice(0, 2_000) || `${tool} failed` });
  if (result.structuredContent !== undefined) return result.structuredContent as JsonValue;
  return Option.getOrElse(parsed(text), () => text) as JsonValue;
});

/** An engine's connectors as Matter calls them: a tool is looked up as it is
 * listed now, so none that isn't there, or isn't read-only, is ever called. */
export const connectorCalls = <Key, E extends CallFailure, F>(
  list: Effect.Effect<readonly ListedConnectorTool<Key>[], E>,
  run: (key: Key, input: Record<string, JsonValue>) => Effect.Effect<typeof toolResult.Type, F>,
) => ({
  list: Effect.map(list, (tools) => tools.map(({ key: _key, ...tool }) => tool)),
  call: Effect.fn("ConnectorCalls.call")(function* (
    ...[connector, name, input]: Parameters<ConnectorCalls["call"]>
  ) {
    const tool = (yield* list).find((each) => each.connector === connector && each.name === name);
    if (!tool)
      return yield* new EngineRefused({
        message: `${connector} has no read-only tool ${name} now`,
      });
    return yield* scriptValue(name, yield* run(tool.key, input));
  }),
});

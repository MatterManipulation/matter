// The engine catalogue and session caches share the engine's advertised format.
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { AgentEngine } from "../sdk/agents.ts";
import { HomeFiles } from "./home-files.ts";

const list = <S extends Schema.Top>(item: S) => Schema.mutable(Schema.Array(item));
const valueSchema = Schema.Struct({
  value: Schema.String,
  name: Schema.String,
  description: Schema.optional(Schema.String),
});
export const advertisedSchema = Schema.Struct({
  options: list(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      current: Schema.String,
      values: list(valueSchema),
      default: Schema.optional(Schema.String),
    }),
  ),
  mode: Schema.optional(Schema.Struct({ current: Schema.String, values: list(valueSchema) })),
});

export type AdvertisedOptions = typeof advertisedSchema.Type;
const format = Schema.Struct({
  version: Schema.String.check(Schema.isMinLength(1)),
  advertised: Schema.optional(advertisedSchema),
});
const pathOf = (home: string, engine: AgentEngine) => join(home, "agent", engine, "options.json");
export const loadEngineOptions = Effect.fn("loadEngineOptions")(
  (home: string, engine: AgentEngine) =>
    HomeFiles.use((files) => files.readFile(pathOf(home, engine), format)),
);
export const saveEngineOptions = Effect.fn("saveEngineOptions")(
  (home: string, engine: AgentEngine, value: typeof format.Type) =>
    HomeFiles.use((files) => files.writeFile(pathOf(home, engine), format, value)),
);

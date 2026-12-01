import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AGENT_ACCESS, type AgentAccess } from "../sdk/agents.ts";
import { HomeFiles } from "./home-files.ts";

/** How the person chose agents work, Matter's and quarks' alike; absent until they choose. */
const formatSchema = Schema.Struct({ access: Schema.optional(Schema.Literals(AGENT_ACCESS)) });
export interface AgentSettings {
  access?: AgentAccess;
}
const pathOf = (home: string) => join(home, "agent", "settings.json");
export const loadAgentSettings = Effect.fn("loadAgentSettings")(function* (home: string) {
  const format = yield* HomeFiles.use((files) => files.readFile(pathOf(home), formatSchema));
  return format?.access ? ({ access: format.access } satisfies AgentSettings) : {};
});
export const saveAgentSettings = Effect.fn("saveAgentSettings")(
  (home: string, settings: AgentSettings) =>
    HomeFiles.use((files) =>
      files.writeFile(
        pathOf(home),
        formatSchema,
        settings.access ? { access: settings.access } : {},
      ),
    ),
);

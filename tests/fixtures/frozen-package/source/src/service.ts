import { AgentEngine, type AgentEngineChoice, defineService } from "@matter/sdk";
import * as Schema from "effect/Schema";

const offeredEngineSchema = Schema.Struct({
  id: AgentEngine,
  name: Schema.String,
  fork: Schema.Literals(["anywhere", "same-folder", "none"]) satisfies Schema.Codec<
    AgentEngineChoice["fork"]
  >,
  asksEveryTime: Schema.Boolean,
});

export const notesService = defineService("notes", {
  state: Schema.Struct({ notes: Schema.Array(Schema.String) }),
  add: {
    input: { text: Schema.String.check(Schema.isMinCodePoints(1), Schema.isMaxCodePoints(200)) },
    output: Schema.Struct({ notes: Schema.Array(Schema.String) }),
    tool: { title: "Add a note", description: "Adds a note after confirmation." },
  },
  engines: { output: Schema.Array(offeredEngineSchema) },
});

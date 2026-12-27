import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { CodedFailure } from "../../sdk/coded-error.ts";
import { MATTER_TOOLS } from "../../sdk/matter-names.ts";
import { jsonContent } from "../../sdk/mcp-results.ts";
import { SCRIPT_LIMITS } from "../script-sandbox.ts";
import { Scripts } from "../scripts.ts";
import { matterTool } from "./table.ts";

/** A script as an agent gives it, to run once or as a check. */
export const scriptField = Schema.String.check(
  Schema.isMinCodePoints(1),
  Schema.isMaxCodePoints(SCRIPT_LIMITS.text),
);

/** Matter's tool that runs an agent's script over quarks' read-only tools. */
export const scriptTools = {
  [MATTER_TOOLS.script]: matterTool<CodedFailure>()({
    description: `Run JavaScript over quarks' read-only tools: many reads in one call, only what it returns reaching you.`,
    input: Schema.Struct({
      script: scriptField.annotate({
        description: `An async function's body: \`await call("matter_code_list_threads", {})\` answers a tool's value, ${SCRIPT_LIMITS.calls} calls at most. No files, network, timers or imports.`,
      }),
      last: Schema.optionalKey(Schema.Json).annotate({
        description: "What it reads as `last`, else null.",
      }),
    }),
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: ({ script, last }, { caller }) =>
      Effect.map(
        Scripts.use((scripts) => scripts.run(script, last ?? null, caller)),
        (returned) => jsonContent(returned ?? null),
      ),
  }),
};

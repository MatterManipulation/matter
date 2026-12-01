import type { AgentEntry } from "../../sdk/agent-entries.ts";
import { MODEL_OPTION } from "../../sdk/agent-state.ts";
import { useEngineOptions } from "./engine-options.ts";
import { fromItsNextTurn } from "./Switches.tsx";

type Runs = NonNullable<NonNullable<Extract<AgentEntry, { kind: "tool" }>["subagent"]>["runs"]>;

/** The recorded model, named as the picker names it; empty while it loads. */
export function useRunsModel(runs: Runs | undefined): string {
  const catalogue = useEngineOptions(runs?.model ? runs.engine : undefined);
  const model =
    runs?.model && catalogue?.state !== "loading"
      ? ((catalogue?.state === "ready"
          ? catalogue.options.options
              .find((option) => option.id === MODEL_OPTION)
              ?.values.find((entry) => entry.value === runs.model)?.name
          : undefined) ?? runs.model)
      : undefined;
  return model ?? "";
}

/** What a subagent runs on: its model, effort and a helper's access, with
 * the one its next turn takes as its box says it, and the branch of its worktree. */
export function useRunsLine(runs: Runs | undefined): string {
  const model = useRunsModel(runs);
  return [model, runs?.effort, runs?.access, runs?.next && fromItsNextTurn(runs.next), runs?.copy]
    .filter(Boolean)
    .join(" · ");
}

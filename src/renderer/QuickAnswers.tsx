import { MenuField } from "@matter/ui";
import { useContext } from "react";
import type { EngineId } from "../agent/engines.ts";
import { DEFAULT_CHOICE } from "../sdk/agent-state.ts";
import { type LimitFallback, preference, withPreference } from "../sdk/preferences.ts";
import { modelOf, modelOptions, modelValue, NO_MODEL } from "./model-options.ts";
import { Setting, SettingsStateContext } from "./settings/Setting.tsx";
import type { AgentState, Models } from "./shell/agent.ts";

/** What Automatic runs (`QuickAnswers.on`): the engine's small-model alias, else its default. */
const AUTOMATIC =
  "Claude's Haiku, or the Codex, OpenCode, Pi or Antigravity default at its lowest effort.";

export function QuickAnswers({
  agent,
  models,
  installed,
}: {
  agent: AgentState;
  models: Partial<Record<EngineId, Models>>;
  installed: EngineId[];
}) {
  const state = useContext(SettingsStateContext);
  const listed = (engine: EngineId) => {
    const read = models[engine];
    return read?.state === "ready"
      ? read.models.filter((model) => model.value !== DEFAULT_CHOICE)
      : [];
  };
  if (!state) return null;
  const { values, apply } = state;
  const chosen = preference(values.agents ?? {}, "quickAnswers");
  const choose = (value: string, fallback: boolean) => {
    const selected = modelOf(value);
    const next =
      fallback && chosen
        ? {
            engine: chosen.engine,
            model: chosen.model,
            ...(selected ? { fallback: selected } : {}),
          }
        : selected
          ? { ...selected, ...(chosen?.fallback ? { fallback: chosen.fallback } : {}) }
          : undefined;
    apply({
      ...values,
      agents: withPreference(values.agents ?? {}, "quickAnswers", next),
    });
  };
  const signedIn = installed.filter((engine) => agent.view?.engines[engine]?.identity?.signedIn);
  const picker = (name: string, selected: LimitFallback | undefined, fallback: boolean) => (
    <MenuField
      label={name}
      value={selected ? modelValue(selected) : NO_MODEL}
      options={[
        fallback
          ? { value: NO_MODEL, label: "No fallback" }
          : { value: NO_MODEL, label: "Automatic", description: AUTOMATIC },
        ...modelOptions(signedIn, listed, selected),
      ]}
      onChange={(value) => choose(value, fallback)}
    />
  );
  return (
    <Setting id="quickAnswers">
      {(name) => (
        <div className="settings-fallback">
          {picker(name, chosen, false)}
          {chosen && picker("Quick answers fallback", chosen.fallback, true)}
        </div>
      )}
    </Setting>
  );
}

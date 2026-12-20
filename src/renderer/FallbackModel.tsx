import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, MenuField, ProblemNotice } from "@matter/ui";
import { useContext } from "react";
import { type EngineId, engineSpec } from "../agent/engines.ts";
import { preference, withPreference } from "../sdk/preferences.ts";
import type { AgentPreferences } from "../sdk/preferences-schema.ts";
import { Working } from "../ui/conversation/marks.tsx";
import { UNTIL_STARTED } from "../ui/conversation/options-codes.ts";
import { modelOf, modelOptions, modelValue, NO_MODEL } from "./model-options.ts";
import { QuickAnswers } from "./QuickAnswers.tsx";
import { Setting, SettingsStateContext } from "./settings/Setting.tsx";
import {
  engineModelsAtom,
  installedEngines,
  installedModelsAtom,
  useAgent,
} from "./shell/agent.ts";
import { useComputerId } from "./shell/connection.tsx";

/** The fallback that waits for the reset, as the preference holds it. */
const WAIT = "wait" satisfies AgentPreferences["fallback"];

/** Settings → Providers's Fallback model: who takes a conversation over when its
 * plan's usage limit is reached, from the models of each downloaded engine;
 * Wait for the reset, and it goes on by itself as the limit resets, where
 * its engine said when. */
export function FallbackModel() {
  const agent = useAgent();
  const state = useContext(SettingsStateContext);
  const registry = useContext(RegistryContext);
  // Each engine's models, read again as its sign-in or its discovery of
  // choices changes, or Try again is pressed (`engineModelsAtom`).
  const computer = useComputerId();
  const models = useAtomValue(installedModelsAtom(computer));
  const installed = installedEngines(agent.view);
  const listed = (engine: EngineId) => {
    const read = models[engine];
    return read?.state === "ready" ? read.models : [];
  };
  if (!state) return null;
  const { values, apply } = state;
  const chosen = preference(values.agents ?? {}, "fallback");
  const choose = (value: string) =>
    apply({
      ...values,
      agents: withPreference(values.agents ?? {}, "fallback", modelOf(value) ?? WAIT),
    });
  // Why an engine's models couldn't be read is the row's note, at the row's
  // width: beside the menu, a long one would squeeze the row's name.
  const failures = installed.flatMap((engine) => {
    const read = models[engine];
    return read?.state === "failed" ? [{ engine, problem: read.problem }] : [];
  });
  // One whose models are read once a conversation on it starts says so
  // plainly: nothing failed, and trying again here reads the same.
  const untilUsed = failures.filter(({ problem }) => problem.code === UNTIL_STARTED);
  const failed = failures.filter(({ problem }) => problem.code !== UNTIL_STARTED);
  return (
    <>
      <QuickAnswers agent={agent} models={models} installed={installed} />
      <Setting
        id="fallback"
        note={
          failures.length > 0 && (
            <>
              {untilUsed.map(({ engine, problem }) => (
                <div key={engine} className="settings-row-note">
                  {problem.message}
                </div>
              ))}
              {failed.map(({ engine, problem }) => (
                <div key={engine} className="settings-notice">
                  <ProblemNotice problem={problem} />
                  <Button
                    size="sm"
                    onClick={() => registry.refresh(engineModelsAtom(computer)(engine))}
                  >
                    Try again
                  </Button>
                </div>
              ))}
            </>
          )
        }
      >
        {(name) => (
          <div className="settings-fallback">
            <MenuField
              label={name}
              value={chosen === WAIT ? NO_MODEL : modelValue(chosen)}
              options={[
                { value: NO_MODEL, label: "Wait for the reset" },
                ...modelOptions(installed, listed, chosen === WAIT ? undefined : chosen),
              ]}
              onChange={choose}
            />
            {installed.map((engine) =>
              models[engine]?.state === "loading" ? (
                <Working key={engine} label={`Loading ${engineSpec(engine).title}'s models`} />
              ) : null,
            )}
          </div>
        )}
      </Setting>
    </>
  );
}

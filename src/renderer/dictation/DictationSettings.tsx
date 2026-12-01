import { Button, MenuField, ProblemNotice, SettingRow, SettingsCard } from "@matter/ui";
import { useState } from "react";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import {
  DICTATION_KEYS,
  DICTATION_MODEL_MEGABYTES,
  type DictationKeyChoice,
  type DictationState,
} from "../../sdk/dictation.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { useComputerName } from "../on-the-computer.tsx";
import { Setting } from "../settings/Setting.tsx";
import { useOnTheComputer } from "../shell/connection.tsx";
import { DownloadProgress } from "./DictationLayer.tsx";

/** Settings → Dictation: which key dictates, and the speech model. */
export function DictationSettings({
  bridge,
  state,
  platform,
}: {
  bridge: DesktopBridge["dictation"];
  state: DictationState;
  platform: NodeJS.Platform;
}) {
  const key = platform === "darwin" ? "Option" : "Alt";
  const labels: Record<DictationKeyChoice, string> = {
    either: `Either ${key} key`,
    left: `Left ${key}`,
    right: `Right ${key}`,
    off: "Off",
  };
  const [problem, setProblem] = useState<Problem | undefined>(undefined);
  const here = useOnTheComputer();
  const name = useComputerName();
  const act = (request: Promise<void>) => {
    setProblem(undefined);
    void request.catch((error: unknown) => setProblem(problemOf(error)));
  };
  const { model } = state;
  // The key, the mic and the field it writes into are the computer's.
  if (!here)
    return (
      <SettingsCard>
        <SettingRow name={`Dictation is used in Matter on ${name}.`} />
      </SettingsCard>
    );
  return (
    <>
      <SettingsCard>
        <Setting id="dictationKey">
          {(name) => (
            <MenuField
              label={name}
              value={"choice" in state.key ? state.key.choice : "off"}
              options={DICTATION_KEYS.map((value) => ({ value, label: labels[value] }))}
              onChange={(value) => act(bridge.setKey(value))}
            />
          )}
        </Setting>
        <Setting id="speechModel">
          {model.kind === "downloading" ? (
            <>
              <DownloadProgress received={model.received} />
              <Button size="sm" onClick={() => act(bridge.cancelDownload())}>
                Cancel
              </Button>
            </>
          ) : model.kind === "present" ? (
            <>
              <span className="settings-state">Downloaded</span>
              <Button size="sm" variant="danger" onClick={() => act(bridge.removeModel())}>
                Remove
              </Button>
            </>
          ) : !state.available ? (
            <span className="settings-state">Dictation doesn't work on this computer.</span>
          ) : model.kind === "failed" && model.problem.code === "DICTATION_MODEL_UNREADABLE" ? (
            // What is there can't be read: it goes before another download.
            <Button size="sm" variant="danger" onClick={() => act(bridge.removeModel())}>
              Remove the damaged model
            </Button>
          ) : (
            <>
              {model.kind === "failed" && <span className="settings-state">Not downloaded</span>}
              <Button size="sm" variant="primary" onClick={() => act(bridge.download())}>
                {model.kind === "failed"
                  ? "Try again"
                  : `Download · ${DICTATION_MODEL_MEGABYTES} MB`}
              </Button>
            </>
          )}
        </Setting>
      </SettingsCard>
      {model.kind === "failed" && <ProblemNotice problem={model.problem} />}
      {problem && <ProblemNotice problem={problem} />}
    </>
  );
}

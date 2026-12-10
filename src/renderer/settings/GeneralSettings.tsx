import { Button, ConfirmModal, MenuField, SettingsCard, Switch } from "@matter/ui";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { clockText } from "../../sdk/clock.ts";
import {
  notifyOf,
  notifyParts,
  type PreferenceValue,
  preference,
  TIME_FORMATS,
  type TimeFormat,
  type ViewPreferences,
  withPreference,
} from "../../sdk/preferences.ts";
import { useOnTheComputer } from "../shell/connection.tsx";
import { useShortcutRegistry } from "../shortcuts/use-shortcuts.tsx";
import { changedSettings, pageLabel, unknownSettings, withDefaults } from "./catalog.ts";
import { ExtraDefaults } from "./QuarkSettings.tsx";
import { PageActions, Setting, SettingsStateContext } from "./Setting.tsx";

/** An afternoon time, which reads apart in each format. */
const SAMPLE = new Date(2026, 0, 1, 16, 30);
const TIME_LABELS: Record<TimeFormat, string> = {
  system: `System (${clockText(SAMPLE, { format: "system" })})`,
  "12h": `12-hour (${clockText(SAMPLE, { format: "12h" })})`,
  "24h": `24-hour (${clockText(SAMPLE, { format: "24h" })})`,
};

/** Settings → General: Notifications and Sound, two switches over the one
 * `notify` choice and the time format on one card, its parts (`children`:
 * Shortcuts), and Restore defaults in the page's head, which puts shortcuts
 * back too. `onSound` plays the sound once, as Sound is turned on. */
export function GeneralSettings({ onSound, children }: { onSound(): void; children?: ReactNode }) {
  const state = useContext(SettingsStateContext);
  if (!state) return null;
  const { values, apply } = state;
  // Unknown while they can't be read: then no row shows its control.
  const preferences = values.view ?? {};
  const set = <Key extends keyof ViewPreferences>(key: Key, value: PreferenceValue<Key>) =>
    apply({ ...values, view: withPreference(preferences, key, value) });
  const told = notifyParts(preference(preferences, "notify"));
  return (
    <>
      <SettingsCard>
        <Setting id="notify">
          {(name) => (
            <Switch
              label={name}
              checked={told.notification}
              onChange={(notification) => set("notify", notifyOf({ ...told, notification }))}
            />
          )}
        </Setting>
        <Setting id="sound">
          {(name) => (
            <Switch
              label={name}
              checked={told.sound}
              onChange={(sound) => {
                set("notify", notifyOf({ ...told, sound }));
                if (sound) onSound();
              }}
            />
          )}
        </Setting>
        <Setting id="timeFormat">
          {(name) => (
            <MenuField
              label={name}
              value={preference(preferences, "timeFormat")}
              options={TIME_FORMATS.map((value) => ({ value, label: TIME_LABELS[value] }))}
              onChange={(format) => set("timeFormat", format)}
            />
          )}
        </Setting>
      </SettingsCard>
      {children}
      <RestoreDefaults />
    </>
  );
}

/** What the person changed and what Matter can't read, and the way to put it
 * all back once they've seen the list: shown only when there is something
 * to put back. */
function RestoreDefaults() {
  const state = useContext(SettingsStateContext);
  const extra = useContext(ExtraDefaults);
  const onTheComputer = useOnTheComputer();
  const shortcuts = useShortcutRegistry();
  const [problem, setProblem] = useState("");
  const [asking, setAsking] = useState(false);
  if (!state) return null;
  const unknown = unknownSettings(state.values, onTheComputer);
  const restored = [...changedSettings(state.values, onTheComputer), ...unknown];
  if (restored.length + extra.length === 0 && !problem) return null;
  return (
    <>
      {restored.length + extra.length > 0 && (
        <PageActions>
          <RestoreButton onPress={() => setAsking(true)} />
        </PageActions>
      )}
      {problem && (
        <p className="settings-notice" role="alert">
          {problem}
        </p>
      )}
      {asking && (
        <ConfirmModal
          title="Restore defaults?"
          body={
            <ul className="settings-restore-list">
              {extra.map((entry) => (
                <li key={entry.id}>
                  {entry.name} · {entry.owner}
                </li>
              ))}
              {restored.map((setting) => (
                <li key={setting.id}>
                  {setting.name}
                  <span>
                    {" "}
                    · {pageLabel(setting.page)}
                    {unknown.includes(setting) && ", can't be read"}
                  </span>
                </li>
              ))}
            </ul>
          }
          confirmLabel="Restore"
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            setProblem("");
            const next = withDefaults(state.values, restored);
            if (extra.some((entry) => entry.shortcuts) && next.view && shortcuts) {
              shortcuts.keepBindings([], next.view);
              next.view = undefined;
            }
            state.apply(next);
            void Promise.all(extra.map((entry) => entry.reset())).catch((error: Error) =>
              setProblem(error.message),
            );
          }}
        />
      )}
    </>
  );
}

/** Restore defaults as the page's head offers it; a search's pick of it
 * gives it the focus, as a pick gives a row. */
function RestoreButton({ onPress }: { onPress(): void }) {
  const found = useContext(SettingsStateContext)?.found;
  const at = found?.setting === "restore" ? found.at : undefined;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (at !== undefined) button.current?.focus();
  }, [at]);
  return (
    <Button ref={button} size="sm" variant="ghost" onClick={onPress}>
      Restore defaults…
    </Button>
  );
}

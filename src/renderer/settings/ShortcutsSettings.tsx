import { Button, SettingRow, SettingsCard } from "@matter/ui";
import { type ReactNode, useRef, useState } from "react";
import type { ShortcutBinding } from "../../sdk/preferences.ts";
import { type Chord, chordOf, chordProblem, shortcutLabel } from "../../sdk/shortcuts.ts";
import type { CommandKey } from "../command-key.ts";
import {
  type Bound,
  bindAll,
  type Command,
  takenFrom,
  takenLine,
  tookKeys,
} from "../shortcuts/registry.ts";
import { useShortcutRegistry } from "../shortcuts/use-shortcuts.tsx";
import { Setting } from "./Setting.tsx";

/** Settings → General → Shortcuts: every command's keys, each changed by
 * pressing new ones, and Matter's menu, which the command key tapped twice
 * opens and which can't be bound to other keys. */
export function ShortcutsSettings({
  command,
  found,
  available = true,
}: {
  command: CommandKey;
  found?: { key: string; at: number };
  available?: boolean;
}) {
  const [recording, setRecording] = useState<string>();
  const [heard, setHeard] = useState("");
  // Every binding as it was before the person's last change on this visit: Undo keeps it again.
  const [before, setBefore] = useState<readonly ShortcutBinding[]>();
  // Each row's shortcut, where the focus stays as its Undo goes.
  const shortcutButtons = useRef(new Map<string, HTMLButtonElement>());
  const bindings = useShortcutRegistry();
  if (!bindings) return null;
  const { mac } = bindings;
  const change = (command: Command, keys: readonly Chord[]) => {
    setBefore(bindings.chosen);
    bindings.rebind(command, keys);
  };
  const undo = () => {
    if (before) bindings.keepBindings(before);
    setBefore(undefined);
  };
  const was =
    before &&
    bindAll(
      bindings.bound.map(({ command }) => command),
      before,
    );
  const groups = Map.groupBy(bindings.bound, ({ command }) =>
    command.owner.kind === "matter" ? "Matter" : command.owner.installation,
  );
  const matter = groups.get("Matter") ?? [];
  groups.delete("Matter");
  const row = (bound: Bound) => {
    const { command, chords } = bound;
    const name =
      command.owner.kind === "matter" ? command.title : `${command.title} (${command.owner.title})`;
    const label = chords.map((chord) => shortcutLabel(chord, mac)).join(" / ") || "None";
    const taken = takenFrom(bound, bindings.bound, mac);
    return (
      <SettingRow
        key={command.id}
        name={command.title}
        found={found?.key === command.id ? found.at : undefined}
        note={
          taken.length > 0 && (
            <span className="shortcuts-taken">
              {taken.map((each) => takenLine(each, mac)).join(" ")}
              {was && tookKeys(command.id, bindings.bound, was, mac) && (
                <>
                  {" "}
                  <Button
                    variant="link"
                    aria-label={`Undo for ${name}`}
                    onClick={() => {
                      undo();
                      shortcutButtons.current.get(command.id)?.focus();
                    }}
                  >
                    Undo
                  </Button>
                </>
              )}
            </span>
          )
        }
      >
        <Button
          ref={(button) => {
            if (button) shortcutButtons.current.set(command.id, button);
            else shortcutButtons.current.delete(command.id);
          }}
          size="sm"
          // No keys set reads as a quiet word, not as a key.
          variant={chords.length === 0 && recording !== command.id ? "ghost" : undefined}
          className={chords.length === 0 ? "shortcut-unset" : undefined}
          disabled={!available}
          aria-label={`Change shortcut for ${name}`}
          onClick={() => {
            setRecording(command.id);
            setHeard(`Press keys for ${command.title}. Escape cancels. Backspace clears.`);
          }}
          onBlur={() => {
            setRecording(undefined);
            setHeard("");
          }}
          onKeyDown={(event) => {
            if (recording !== command.id || event.nativeEvent.isComposing || event.repeat) return;
            if (event.key === "Tab") {
              setRecording(undefined);
              setHeard("");
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") {
              setRecording(undefined);
              setHeard("Cancelled.");
              return;
            }
            if (event.key === "Backspace" || event.key === "Delete") {
              change(command, []);
              setRecording(undefined);
              setHeard("No shortcut.");
              return;
            }
            const chord = chordOf(event, mac);
            if (!chord) {
              setHeard("Press a key with its modifiers.");
              return;
            }
            const problem = chordProblem(chord);
            setHeard(problem ?? `Heard ${shortcutLabel(chord, mac)}.`);
            if (!problem) {
              change(command, [chord]);
              setRecording(undefined);
            }
          }}
        >
          {recording === command.id ? "Press keys…" : label}
        </Button>
      </SettingRow>
    );
  };
  // One card, its rows by owner, each named quietly: Matter's own go
  // unnamed while they are the only ones, as the part's heading says it.
  const group = (id: string, title: string | undefined, rows: ReactNode) => (
    <section key={id} className="matter-settings-subgroup" aria-label={title ?? "Matter"}>
      {title !== undefined && (
        <span className="matter-settings-subgroup-title" aria-hidden="true">
          {title}
        </span>
      )}
      {rows}
    </section>
  );
  return (
    <>
      <p className="shortcuts-status" role="status" aria-live="polite">
        {heard}
      </p>
      <SettingsCard>
        {group(
          "Matter",
          groups.size > 0 ? "Matter" : undefined,
          <>
            <Setting id="matterMenu">
              {/* The key pressed twice, said so: two glyphs side by side read as a chord. */}
              <span className="shortcut-twice">
                <kbd className="shortcut-keys">{command.label}</kbd> twice
              </span>
            </Setting>
            {matter.map(row)}
          </>,
        )}
        {[...groups].map(([id, rows]) =>
          group(
            id,
            rows[0]?.command.owner.kind === "quark" ? rows[0].command.owner.title : id,
            rows.map(row),
          ),
        )}
      </SettingsCard>
    </>
  );
}

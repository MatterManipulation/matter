import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { ActionMenu, useActionMenu } from "@matter/ui";
import type { ComponentProps } from "react";
import { Icon } from "../../ui/icons.tsx";
import { addedAtom } from "../shell/computers.ts";
import { connectionsAtom } from "../shell/registry.tsx";
import { settingsChosenAtom, settingsComputerAtom, settingsTargetAtom } from "../shell/settings.ts";

/** The computer Settings' head names after a page's title, where it could
 * be another (`SettingsComputer`): none with one computer, which the head
 * then doesn't name. What the page's rows say may leave its name to it. */
export function useSettingsHeadComputer() {
  const held = useAtomValue(connectionsAtom);
  const roster = useAtomValue(addedAtom);
  const on = useAtomValue(settingsComputerAtom);
  const connected = held.all.map(({ computer }) => computer);
  const connectedIds = new Set(connected.map(({ id }) => id));
  const offline = roster
    .filter(({ id }) => !connectedIds.has(id))
    .map(({ id, name, icon }) => ({ id, name, ...(icon ? { icon } : {}) }));
  const choices = [...connected, ...offline];
  const away = on !== null && !connectedIds.has(on);
  const name = choices.find(({ id }) => id === on)?.name;
  if (on === null || name === undefined || choices.length < 2) return null;
  return { on, name, away, choices, connectedIds, here: held.here?.computer.id };
}

/** The computer a page of Settings is drawn for, after its title, where it
 * could be another: the one button that changes it, opening the computers'
 * menu of those the page holds and the one chosen, this app's own marked.
 * Choosing another from a quark's page goes to that computer's Quarks: its
 * quark of the same ID is another. Nothing with one computer. */
export function SettingsComputer() {
  const named = useSettingsHeadComputer();
  const target = useAtomValue(settingsTargetAtom);
  const choose = useAtomSet(settingsChosenAtom);
  const navigate = useAtomSet(settingsTargetAtom);
  const menu = useActionMenu();
  if (named === null) return null;
  const { on, name, choices, connectedIds, here } = named;
  const pick = (id: string) => {
    choose(id);
    if (id !== on && "page" in target && target.skill) navigate({ page: "skills" });
    if (id !== on && "quark" in target) navigate({ page: "quarks" });
  };
  return (
    <>
      <SettingsComputerButton name={name} button={menu.button} />
      <ActionMenu
        menu={menu}
        label="Computer"
        groups={[
          choices.map((computer) => {
            const detail =
              computer.id === here
                ? "This computer"
                : !connectedIds.has(computer.id)
                  ? "Not connected"
                  : undefined;
            return {
              kind: "choice" as const,
              label: computer.name,
              ...(detail ? { detail } : {}),
              checked: computer.id === on,
              onSelect: () => pick(computer.id),
            };
          }),
        ]}
      />
    </>
  );
}

/** The computer's name after a page's title, as the button that opens the
 * computers' menu: the part of the head that gives way first, its name
 * shortening while the page's title stays whole (settings.css). */
export function SettingsComputerButton({
  name,
  button,
}: {
  name: string;
  button?: ComponentProps<"button">;
}) {
  return (
    <button
      type="button"
      className="settings-computer"
      aria-label={`Computer: ${name}`}
      {...button}
    >
      <span className="settings-computer-dot" aria-hidden="true">
        ·
      </span>
      <span className="settings-computer-name">{name}</span>
      <Icon name="chevronDown" />
    </button>
  );
}

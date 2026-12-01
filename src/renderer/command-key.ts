/** The key Matter's shortcuts hold, as each system's own apps do: ⌘ on a
 * Mac, Ctrl elsewhere, where the system keeps the Super key for itself. */
export interface CommandKey {
  /** `KeyboardEvent.key` when it is pressed alone. */
  key: "Meta" | "Control";
  /** Whether it was held when `event` happened. */
  held(event: { metaKey: boolean; ctrlKey: boolean }): boolean;
  /** The key alone, as a shortcut shows it. */
  label: string;
  /** It held with `key`, as a shortcut shows them. */
  with(key: string): string;
}

/** The command key on `platform`, as Node's `process.platform` names it. */
export function commandKey(platform: NodeJS.Platform): CommandKey {
  return platform === "darwin"
    ? {
        key: "Meta",
        held: (event) => event.metaKey,
        label: "⌘",
        with: (key) => `⌘ ${key}`,
      }
    : {
        key: "Control",
        held: (event) => event.ctrlKey,
        label: "Ctrl",
        with: (key) => `Ctrl+${key}`,
      };
}

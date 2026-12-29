import { keepsShellKeys } from "../palette/entries.ts";
import { type Bound, type Command, resolve } from "./registry.ts";

/** A modal dialog, by ARIA or native (`showModal`, as a full-size conversation page's). */
const MODAL = '[aria-modal="true"], dialog:modal';

/** A dialog holds the keys pressed in it, and one over all of Matter holds
 * every key; with `bar`, the mark's bar (`data-matter-bar`) holds none
 * (`worksOverBar`). */
export const heldByDialog = (
  target: Element | null,
  { bar = false }: { bar?: boolean } = {},
): boolean => {
  const holds = (modal: Element | null | undefined) =>
    modal != null && !(bar && modal.hasAttribute("data-matter-bar"));
  return (
    holds(target?.closest(MODAL)) ||
    [...document.querySelectorAll(MODAL)].some(
      (modal) => !modal.closest("[data-window-id]") && holds(modal),
    )
  );
};

/** The commands the mark's bar lets through: Matter's own, as with no window
 * shown the bar is open by itself, but Find, whose conversation is under it. */
const worksOverBar = (command: Command) =>
  command.owner.kind === "matter" && command.key !== "find";

/** Bubble phase lets the focused control keep a press before the shell sees it. */
export function listenForShortcuts(
  read: () => { candidates: readonly Bound[]; mac: boolean },
  run: (command: Command, target: EventTarget | null) => void,
): () => void {
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const target = event.target instanceof Element ? event.target : null;
    const { candidates, mac } = read();
    const command = resolve(
      event,
      candidates,
      {
        inField:
          target?.closest(
            'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
          ) != null,
        inShell: keepsShellKeys(target),
      },
      mac,
    );
    if (!command || heldByDialog(target, { bar: worksOverBar(command) })) return;
    event.preventDefault();
    if (!event.repeat) run(command, event.target);
  };
  window.addEventListener("keydown", key);
  return () => window.removeEventListener("keydown", key);
}

/** A release belongs to one registration, even when another has replaced it. */
export function windowCommands(changed: () => void) {
  const windows = new Map<string, Map<string, () => void>>();
  return {
    get: (window: string, key: string) => windows.get(window)?.get(key),
    register(window: string, key: string, run: () => void) {
      let commands = windows.get(window);
      if (!commands) {
        commands = new Map();
        windows.set(window, commands);
      }
      const lease = () => run();
      commands.set(key, lease);
      changed();
      return () => {
        if (commands.get(key) !== lease) return;
        commands.delete(key);
        if (!commands.size) windows.delete(window);
        changed();
      };
    },
  };
}

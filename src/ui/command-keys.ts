import { useContext } from "react";
import { WindowFrameContext } from "./frame.tsx";

// Apart from frame.tsx: the window's frame is the host's, and a quark reaches
// only this of it.

/** A command's keys, as `Tooltip`'s `shortcut` takes them: `label` as the
 * person reads them, `keys` as `aria-keyshortcuts` says them. */
export interface CommandKeys {
  readonly label: string;
  readonly keys: string;
}

/** The keys of `command`, a window command of the quark's (from
 * `defineCommands`), as the person bound them; none outside Matter's window
 * or where nothing runs it. */
export function useCommandKeys(
  command: { readonly key: string; readonly window: true } | undefined,
): CommandKeys | undefined {
  const frame = useContext(WindowFrameContext);
  return command ? frame?.keysOf?.(command.key) : undefined;
}

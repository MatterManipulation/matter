import { type Chord, parseShortcut, shortcutLabel } from "./shortcuts.ts";

/** The keys that open Search Matter until the person binds others: the
 * shortcut registry's default, and what `matter-quark dev` names. */
export const SEARCH_KEYS = "Mod+K";

/** `SEARCH_KEYS` as the system on `platform` writes them, as Matter's own
 * shortcuts show them: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
export const searchKeysLabel = (platform: NodeJS.Platform): string =>
  shortcutLabel(parseShortcut(SEARCH_KEYS) as Chord, platform === "darwin");

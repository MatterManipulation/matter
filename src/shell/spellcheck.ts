import type { App, Session } from "electron";

type SpellcheckSession = Pick<Session, "setSpellCheckerEnabled" | "setSpellCheckerLanguages">;

/** Disables Electron's built-in spellchecker and clears its dictionary language
 * list on `target`. Clearing the language list is required on Windows and Linux
 * because Chromium still fetches hunspell `.bdic` dictionaries for configured
 * languages even when `setSpellCheckerEnabled(false)` is set alone (no-op on macOS). */
export function disableSessionSpellcheck(target: SpellcheckSession): void {
  target.setSpellCheckerLanguages([]);
  target.setSpellCheckerEnabled(false);
}

/** Turns Electron's built-in spellchecker off for every session Matter makes
 * (the default session and every partition session a webview, popup, page or
 * recorder uses), so Chromium never downloads hunspell dictionaries. */
export function disableSpellcheck(
  host: Pick<App, "isReady" | "on">,
  defaultSession?: () => SpellcheckSession,
): void {
  host.on("session-created", (created) => {
    disableSessionSpellcheck(created);
  });
  if (host.isReady() && defaultSession) {
    disableSessionSpellcheck(defaultSession());
  }
}

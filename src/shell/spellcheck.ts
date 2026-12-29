import type { App, Session } from "electron";

/** Disables Electron's built-in spellchecker and clears its dictionary language
 * list on `target`. Clearing the language list is required on Windows and Linux
 * because Chromium still fetches hunspell `.bdic` dictionaries for configured
 * languages even when `setSpellCheckerEnabled(false)` is set alone (no-op on macOS). */
function disableSessionSpellcheck(
  target: Pick<Session, "setSpellCheckerEnabled" | "setSpellCheckerLanguages">,
): void {
  target.setSpellCheckerLanguages([]);
  target.setSpellCheckerEnabled(false);
}

/** Turns Electron's built-in spellchecker off for every session Matter makes
 * (the default session and every partition session a webview, popup, page or
 * recorder uses), so Chromium never downloads hunspell dictionaries. Called
 * before Electron is ready, as it makes no session until then. */
export function disableSpellcheck(host: Pick<App, "on">): void {
  host.on("session-created", (created) => {
    disableSessionSpellcheck(created);
  });
}

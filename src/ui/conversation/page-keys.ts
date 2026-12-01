/** How long what an opened page went back for keeps the person's keys against
 * its frame: Electron runs the frame's own focus in main, so it can land after
 * Matter's page has moved the focus on, in either order. */
export const KEYS_HELD_MS = 1_000;

/**
 * Gives the person's keys to what `focus` focuses, and keeps them there for
 * `KEYS_HELD_MS`: each time `frame`, an agent's page, takes them back
 * meanwhile, it lets them go and `focus` runs again. A press or a key of the
 * person's in Matter's page ends the hold at once; a press in the page itself
 * Matter's page can't tell from the frame's own focus, so one that soon goes
 * to what arrived. The answer ends the hold early.
 */
export function holdKeys(frame: HTMLElement | null, focus: () => void): () => void {
  focus();
  if (!frame) return () => {};
  // The frame took them: its guest has the keys, and Matter's page none.
  const taken = () => {
    if (document.activeElement !== frame) return;
    frame.blur();
    focus();
  };
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("blur", taken);
    document.removeEventListener("pointerdown", stop, true);
    document.removeEventListener("keydown", stop, true);
  };
  const timer = setTimeout(stop, KEYS_HELD_MS);
  window.addEventListener("blur", taken);
  document.addEventListener("pointerdown", stop, true);
  document.addEventListener("keydown", stop, true);
  // Taken already, before this heard it.
  taken();
  return stop;
}

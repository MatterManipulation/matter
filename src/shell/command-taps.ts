import type { WebContents } from "electron";
import { commandKey } from "../renderer/command-key.ts";
import { doubleTap } from "../renderer/double-tap.ts";
import type { PagePress } from "../sdk/shortcuts.ts";

/** The command key tapped twice in `guest`'s page, which Matter's page never
 * hears there: `tell`s it as that key alone, its own double tap (`Nucleus`).
 * The page keeps the taps. As Matter's own window has it, a press, the wheel
 * or the page losing the keyboard between the taps (a Ctrl-click) make them
 * none; so do the keys a command sends while `typing`, never the person's. */
export function watchCommandTaps(
  guest: WebContents,
  tell: (press: PagePress) => void,
  typing: () => boolean = () => false,
): void {
  const command = commandKey(process.platform).key;
  const tapped = doubleTap(command, () =>
    tell({
      key: command,
      code: `${command}Left`,
      metaKey: command === "Meta",
      ctrlKey: command === "Control",
      altKey: false,
      shiftKey: false,
    }),
  );
  guest.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" || mouse.type === "mouseWheel") tapped.reset();
  });
  guest.on("blur", tapped.reset);
  guest.on("before-input-event", (_event, input) => {
    const key = { key: input.key, repeat: input.isAutoRepeat, timeStamp: performance.now() };
    if (typing()) tapped.reset();
    else if (input.type === "keyDown") tapped.keydown(key);
    else if (input.type === "keyUp") tapped.keyup(key);
  });
}

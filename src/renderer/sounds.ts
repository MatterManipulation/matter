import finished from "./assets/sounds/finished.wav";
import needs from "./assets/sounds/needs.wav";

/** Matter's two sounds, made for it: an agent finished, and something needs
 * the person (an approval, a question, a confirmation). */
export type Sound = "finished" | "needs";
const FILES: Record<Sound, string> = { finished, needs };

/** Plays one at once. One the system won't play (no output device, say) is
 * let go: the badge, and the notification where the person chose one, still tell. */
export function playSound(sound: Sound): void {
  void new Audio(FILES[sound]).play().catch(() => {});
}

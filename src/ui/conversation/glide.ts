/** How far below the view's top a message just sent sits: halfway, so the
 * earlier talk stays above it, or higher when it wouldn't fit below that, so
 * all of it stays on screen. Never closer to the top than the margin. */
const SENT_MARGIN = 12;
export function sentMessageLead(windowHeight: number, messageHeight: number): number {
  return Math.max(
    SENT_MARGIN,
    Math.min(windowHeight / 2, windowHeight - messageHeight - SENT_MARGIN),
  );
}

/** How quickly the view eases after the conversation's end: critically
 * damped, it covers 95% of the way in about 190 ms and never passes it. */
const RATE = 25;

/** The glide toward the end over the next `seconds`: `offset` is how far the
 * view is from the end, less than zero while it trails, and `speed` how fast
 * it moves. It trails by no more than `most`: past that, the view comes up
 * at once, so the newest words never wait out of sight for long. */
export function glideStep(offset: number, speed: number, seconds: number, most: number) {
  const from = Math.max(offset, -most);
  const decay = Math.exp(-RATE * seconds);
  const pull = speed + RATE * from;
  return {
    offset: (from + pull * seconds) * decay,
    speed: (speed - RATE * pull * seconds) * decay,
  };
}

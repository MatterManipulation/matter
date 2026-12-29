/** Frames in a row with nothing moved before the page counts as at rest: a
 * change draws in one, what measured it draws in the next, and a list
 * following its end scrolls a few frames after that. */
const STILL_FRAMES = 6;

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

/** Animations and transitions under way that will end: not a spinner, nor one
 * that follows a scroll. */
const moving = () =>
  document
    .getAnimations()
    .filter(
      (each) =>
        each.playState === "running" &&
        each.timeline === document.timeline &&
        each.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY,
    );

/** Where everything that scrolls is, and how far each could go. */
const scrolled = () =>
  [...document.querySelectorAll("*")]
    .filter((each) => each.scrollHeight > each.clientHeight)
    .map((each) => `${each.scrollTop}/${each.scrollHeight}/${each.clientHeight}`)
    .join();

/** The page once a change has drawn: no animation still under way, and
 * nothing that scrolls moved or resized. A timer that changes the page later
 * isn't seen coming: wait for what it changes (`answerable`). */
export async function atRest(): Promise<void> {
  let last = "";
  let still = 0;
  while (still < STILL_FRAMES) {
    await frame();
    const animations = moving();
    if (animations.length) await Promise.allSettled(animations.map((each) => each.finished));
    const now = scrolled();
    still = animations.length || now !== last ? 0 : still + 1;
    last = now;
  }
}

/** The buttons `selector` names, once each takes a press: a card's answers
 * wait a moment as it shows, so a press meant for what was there can't answer
 * it (`useArmed`). */
export async function answerable(selector: string): Promise<void> {
  if (!document.querySelector(`${selector}:disabled`)) return;
  while (document.querySelector(`${selector}:disabled`)) await frame();
  await atRest();
}

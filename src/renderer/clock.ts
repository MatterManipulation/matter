/** The window's one animation clock: what moves on the stage, such as the
 * backdrop, steps on it, so Matter wakes 8 times a second at most, and only
 * while something is shown. The galaxy in the title bar paints on `onFrames`
 * instead. */
export const TICK_MS = 125;

type Tick = (tick: number) => void;
const listeners = new Set<Tick>();
let timer: number | undefined;

/** Ticks follow the wall clock, so a paused or throttled window shows what is
 * due now rather than catching up. */
const now = () => Math.floor(Date.now() / TICK_MS);
function step() {
  if (document.hidden) return;
  const tick = now();
  for (const listener of [...listeners]) listener(tick);
}
function sync() {
  const wanted = listeners.size > 0 && !document.hidden;
  if (wanted && timer === undefined) timer = window.setInterval(step, TICK_MS);
  if (!wanted && timer !== undefined) {
    window.clearInterval(timer);
    timer = undefined;
  }
}
let watching = false;
function watchVisibility() {
  if (watching) return;
  watching = true;
  document.addEventListener("visibilitychange", () => {
    sync();
    // Coming back shows the current frame at once, without waiting a tick.
    if (!document.hidden) step();
  });
}

/** Calls `listener` every tick until the returned function is called. The
 * interval runs only while someone listens and the window is visible. */
export function onTick(listener: Tick): () => void {
  watchVisibility();
  listeners.add(listener);
  sync();
  return () => {
    listeners.delete(listener);
    sync();
  };
}

/** The tick it is now, for a first frame drawn before the next one comes. */
export const currentTick = now;

/** How long before a frame is due its timer asks for the refresh to paint on,
 * so a refresh that lands just on time isn't missed. Short enough that no
 * common display (60 to 240 Hz) refreshes within it, so the frame never
 * paints early; a timer that fires later than this paints a refresh late. */
const SLACK_MS = 2;

/** Calls `listener` at most `fps` times a second, each on a refresh of the
 * display, until the returned function is called. A timer waits out each
 * frame and only then asks for the one refresh it paints on, so nothing wakes
 * between frames, however fast the display refreshes; nothing runs while the
 * window is hidden, and showing it paints at the next refresh. */
export function onFrames(fps: number, listener: () => void): () => void {
  let timer: number | undefined;
  let frame: number | undefined;
  let painted = Number.NEGATIVE_INFINITY;
  const ask = () => {
    timer = undefined;
    frame = requestAnimationFrame(paint);
  };
  const wait = () => {
    if (document.hidden) return;
    const due = painted + 1000 / fps - SLACK_MS - performance.now();
    timer = window.setTimeout(ask, Math.max(0, due));
  };
  const paint = () => {
    frame = undefined;
    // Not the refresh's own time: asked for late in a refresh, a frame comes at once with
    // the time that refresh began, and counting from it would paint twice as often.
    painted = performance.now();
    // The next frame's timer is set first, so `listener` can stop it.
    wait();
    listener();
  };
  const halt = () => {
    window.clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
    timer = frame = undefined;
  };
  const visibility = () => {
    halt();
    wait();
  };
  document.addEventListener("visibilitychange", visibility);
  wait();
  return () => {
    halt();
    document.removeEventListener("visibilitychange", visibility);
  };
}

/** The mark's own clock, in seconds since Matter's window loaded, to the
 * sub-millisecond: the galaxy in the title bar and the intro that becomes it
 * place their particles by it, so one hands over to the other without a jump.
 * Every time the mark is drawn or turned at comes from here: the wall clock
 * runs on through a sleep that this one doesn't, so mixing them stalls it. */
export const markNow = () => performance.now() / 1000;

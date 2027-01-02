// How a sheet moves (`sheet.tsx`), and a card at the foot of the page in the
// hand (`HandCard`): it rises, follows the finger that takes it,
// goes on at the finger's speed once let go, and sinks as it goes.

const RISE_MS = 280;
const LEAVE_MS = 200;
/** The shortest a sheet let go takes, however fast the finger was. */
const LEAST_MS = 80;
/** How long its owner has to take it away once it is flung out. */
const KEPT_MS = 100;
/** Reduced motion: it fades in and out where it stands. */
const FADE_MS = 120;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
/** Where the easing's first handle is, by which a speed is kept. */
const EASE_X = 0.32;
/** Let go past this part of its height, or faster than this, it closes. */
const FAR = 1 / 3;
const FLICK_PX_MS = 0.5;
/** The finger's speed is read from its last moves. */
const SPEED_MS = 100;

const SHEET = ".matter-sheet, .matter-modal-content, .hand-card";
const SCRIM = ".matter-sheet-scrim, .matter-dialog-backdrop-btn";
/** What takes the sheet wherever its content is scrolled to. */
const GRIP = ".matter-sheet-handle, .matter-sheet-head, .matter-confirm-title";
/** What a finger moves for itself. */
const OWN = 'input[type="range"]';
const FIELD = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** What answers on a card, or on the sheet with a card's foot. */
const ANSWERS = ".hand-card-circle, .hand-card-row, .hand-card-choice";
/** How long after a tap, or what it closed, nothing where that stood takes a press: a
 * phone's second tap comes up to half a second after the first, its click later yet. */
export const SECOND_TAP_MS = 800;

/** Keeps the place an answered card stood in from what lies under it, for `ms`: as
 * high as it was (`zIndex`), over another sheet a confirm came from. */
function keepPlace({ left, top, width, height }: DOMRect, zIndex: string, ms: number): void {
  const place = document.createElement("div");
  place.className = "hand-card-place";
  Object.assign(place.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
    zIndex,
  });
  document.body.append(place);
  setTimeout(() => place.remove(), ms);
}

const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
const animates = () =>
  typeof Element.prototype.animate === "function" && document.visibilityState === "visible";

/** The keyboard took room from the page: the field typed in, in `root`, stays in sight. */
export function showField(root: Element): void {
  const field = document.activeElement;
  if (field?.matches(FIELD) && root.contains(field)) field.scrollIntoView?.({ block: "nearest" });
}

/** A pull past where the sheet goes: ever less of it, over the sheet's `height`. */
const resisted = (pull: number, height: number) => (1 - 1 / ((pull * 0.55) / height + 1)) * height;

/** Whether a finger moving by `dy` at `target` moves `sheet`, and not what it holds. */
function takes(sheet: HTMLElement, target: Element, dy: number): boolean {
  if (target.closest(GRIP)) return true;
  if (target.closest(OWN)) return false;
  for (let at: Element | null = target; at && sheet.contains(at); at = at.parentElement) {
    if (at.scrollHeight <= at.clientHeight + 1) continue;
    if (!/auto|scroll/.test(getComputedStyle(at).overflowY)) continue;
    if (dy < 0 || at.scrollTop > 0) return false;
  }
  return true;
}

/** Moves the sheet in `root` until the returned stop, after which it sinks if
 * it has left the page: closed by its owner, it is drawn there a moment more. */
export function sheetMotion(
  root: HTMLElement,
  act: { /** No finger closes it now. */ held(): boolean; close(): void },
): () => void {
  // Read anew each time: a dialog may draw another panel in its place.
  const sheetNow = () => root.querySelector<HTMLElement>(SHEET);
  const first = sheetNow();
  // A picture or a held item opened over the page is no sheet.
  if (!first) return () => {};
  let y = 0;
  /** What moves now: the sheet, then its dim. */
  let motion: readonly Animation[] = [];
  /** A finger flung it out: nothing is left to sink. */
  let gone = false;

  /** From its place to out of sight under the page's foot. */
  const reach = (sheet: HTMLElement) => Math.max(1, root.clientHeight - sheet.offsetTop);
  const lit = (sheet: HTMLElement, at: number) => Math.max(0, Math.min(1, 1 - at / reach(sheet)));
  const put = (sheet: HTMLElement, to: number) => {
    y = to;
    sheet.style.transform = to === 0 ? "" : `translate3d(0, ${to}px, 0)`;
    const scrim = root.querySelector<HTMLElement>(SCRIM);
    if (scrim) scrim.style.opacity = to > 0 ? `${lit(sheet, to)}` : "";
  };
  /** Stops it where it is seen now. */
  const caught = (sheet: HTMLElement) => {
    if (motion.length === 0) return;
    const { transform } = getComputedStyle(sheet);
    const now = transform === "none" ? 0 : new DOMMatrix(transform).m42;
    for (const each of motion) each.cancel();
    motion = [];
    put(sheet, now);
  };
  const go = (sheet: HTMLElement, to: number, ms: number, easing: string, then?: () => void) => {
    caught(sheet);
    const from = y;
    put(sheet, to);
    if (!animates() || from === to) return then?.();
    const timing = { duration: ms, easing };
    const dim = root
      .querySelector<HTMLElement>(SCRIM)
      ?.animate([{ opacity: lit(sheet, from) }, { opacity: lit(sheet, to) }], timing);
    const run = sheet.animate(
      [{ transform: `translateY(${from}px)` }, { transform: `translateY(${to}px)` }],
      timing,
    );
    motion = dim ? [run, dim] : [run];
    run.onfinish = () => {
      motion = [];
      then?.();
    };
  };
  const fade = (from: number, to: number) =>
    root.animate([{ opacity: from }, { opacity: to }], { duration: FADE_MS });

  if (animates() && reduced()) fade(0, 1);
  else if (animates()) {
    put(first, reach(first));
    go(first, 0, RISE_MS, EASE);
  }

  let finger:
    | {
        x: number;
        y: number;
        /** Where the sheet was as the finger took it. */
        from: number;
        /** Whether it moves the sheet: not known until it moves. */
        takes: boolean | undefined;
        past: { at: number; y: number }[];
      }
    | undefined;

  const letGo = (now: number) => {
    const sheet = sheetNow();
    const held = finger;
    finger = undefined;
    if (!sheet || !held?.takes) return;
    const recent = held.past.filter(({ at }) => now - at <= SPEED_MS);
    const [start, end] = [recent[0], recent.at(-1)];
    const speed = start && end && end.at > start.at ? (end.y - start.y) / (end.at - start.at) : 0;
    const closes =
      !act.held() &&
      (speed > FLICK_PX_MS || (y > sheet.offsetHeight * FAR && speed > -FLICK_PX_MS));
    const to = closes ? reach(sheet) : 0;
    const way = to - y;
    const most = closes ? LEAVE_MS : RISE_MS;
    const ms = Math.max(
      LEAST_MS,
      Math.min(most, speed * way > 0 ? (way / speed) * (closes ? 1 : 2) : most),
    );
    // The easing starts at the finger's speed, and never past the end.
    const slope = way === 0 ? 0 : (speed * ms) / way;
    const easing = `cubic-bezier(${EASE_X}, ${Math.max(-1, Math.min(1, slope * EASE_X))}, ${closes ? "0.7, 1" : "0, 1"})`;
    if (!closes) return go(sheet, 0, reduced() ? 0 : ms, slope === 0 ? EASE : easing);
    go(sheet, to, reduced() ? 0 : ms, easing, () => {
      gone = true;
      act.close();
      // Its owner kept it: it comes back.
      setTimeout(() => {
        if (!root.isConnected) return;
        gone = false;
        go(sheet, 0, RISE_MS, EASE);
      }, KEPT_MS);
    });
  };
  const started = (event: TouchEvent) => {
    const sheet = sheetNow();
    const touch = event.touches[0];
    if (!sheet || !touch || !(event.target instanceof Node) || !sheet.contains(event.target))
      return;
    if (event.touches.length > 1) return letGo(event.timeStamp);
    const moving = motion.length > 0;
    caught(sheet);
    finger = {
      x: touch.clientX,
      y: touch.clientY,
      from: y,
      takes: moving || undefined,
      past: [],
    };
  };
  const moved = (event: TouchEvent) => {
    const sheet = sheetNow();
    const touch = event.touches[0];
    if (!finger || !sheet || !touch || finger.takes === false) return;
    if (finger.takes === undefined) {
      const [dx, dy] = [touch.clientX - finger.x, touch.clientY - finger.y];
      if (dx === 0 && dy === 0) return;
      finger.takes =
        event.cancelable &&
        Math.abs(dy) >= Math.abs(dx) &&
        takes(sheet, event.target as Element, dy);
      if (!finger.takes) return;
      // From here, so what the browser waited before it said so moves nothing.
      finger.y = touch.clientY;
    }
    if (event.cancelable) event.preventDefault();
    const to = finger.from + touch.clientY - finger.y;
    const height = sheet.offsetHeight || 1;
    put(sheet, to < 0 ? -resisted(-to, height) : act.held() ? resisted(to, height) : to);
    finger.past = [
      ...finger.past.filter(({ at }) => event.timeStamp - at <= SPEED_MS),
      { at: event.timeStamp, y: touch.clientY },
    ];
  };
  const ended = (event: TouchEvent) => letGo(event.timeStamp);
  const resized = () => showField(root);
  // The finger held on a thing to open it lifts over the sheet that rose under
  // it: that click, whose press was elsewhere, is none of the sheet's.
  let pressed = false;
  const press = () => {
    pressed = true;
  };
  /** When an answer of it was last tapped. */
  let answered = Number.NEGATIVE_INFINITY;
  const click = (event: MouseEvent) => {
    if (event.detail === 0) return;
    if (pressed) {
      if (event.target instanceof Element && event.target.closest(ANSWERS))
        answered = performance.now();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  root.addEventListener("pointerdown", press, true);
  root.addEventListener("click", click, true);
  root.addEventListener("touchstart", started, { passive: true });
  root.addEventListener("touchmove", moved, { passive: false });
  root.addEventListener("touchend", ended);
  root.addEventListener("touchcancel", ended);
  window.addEventListener("resize", resized);

  return () => {
    root.removeEventListener("pointerdown", press, true);
    root.removeEventListener("click", click, true);
    root.removeEventListener("touchstart", started);
    root.removeEventListener("touchmove", moved);
    root.removeEventListener("touchend", ended);
    root.removeEventListener("touchcancel", ended);
    window.removeEventListener("resize", resized);
    const sheet = sheetNow();
    const layer = root.parentElement;
    if (!sheet || !layer || gone) return;
    const stood = sheet.getBoundingClientRect();
    const { zIndex } = getComputedStyle(root);
    const since = performance.now() - answered;
    // A card that goes by itself, as the page draws its ask or another device answered
    // it, may go under a finger on its way to ✓.
    const itself = sheet.matches(".hand-card:not([data-away])") && sheet.querySelector(ANSWERS);
    const second = since >= SECOND_TAP_MS && itself ? SECOND_TAP_MS : SECOND_TAP_MS - since;
    if (second > 0)
      queueMicrotask(() => {
        if (!root.isConnected) keepPlace(stood, zIndex, second);
      });
    if (!animates()) return;
    caught(sheet);
    const scrolled = [sheet, ...sheet.querySelectorAll("*")].flatMap((each) =>
      each.scrollTop > 0 ? [[each, each.scrollTop] as const] : [],
    );
    const bottom = window.innerHeight - sheet.getBoundingClientRect().bottom + y;
    // React takes it from the page after this; Strict Mode leaves it there.
    queueMicrotask(() => {
      if (root.isConnected || !layer.isConnected) return;
      root.inert = true;
      root.dataset.leaving = "";
      // Under what opened as it closed: a confirm over the menu that asked it.
      layer.prepend(root);
      // There it can't see what it stands over (hand-card.css): it sinks from where it stood.
      if (sheet.matches(".hand-card")) sheet.style.bottom = `${bottom}px`;
      for (const [each, top] of scrolled) each.scrollTop = top;
      const away = () => root.remove();
      if (reduced()) fade(1, 0).finished.then(away, away);
      else go(sheet, reach(sheet), LEAVE_MS, EASE, away);
    });
  };
}

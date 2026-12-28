import { useContext, useSyncExternalStore } from "react";
import { type ClockStyle, clockText } from "../sdk/clock.ts";
import { daysSince } from "../sdk/days.ts";
import { ConversationHostContext } from "./conversation/host.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Times move on this often while something shows one. */
const TICK_MS = 30_000;

/** When something happened, said the way a person would: "just now",
 * "12 min ago", "3 h ago", "yesterday", then the date. */
export function relativeTime(at: number, now: number): string {
  const ago = Math.max(0, now - at);
  if (ago < MINUTE) return "just now";
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)} min ago`;
  if (ago < DAY) return `${Math.floor(ago / HOUR)} h ago`;
  if (daysSince(at, now) <= 1) return "yesterday";
  const date = new Date(at);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

/** When something resets, said as a time today, or a day and time later. */
export function resetTime(at: number, now: number, style: ClockStyle): string {
  const time = clockText(at, style);
  if (at - now < DAY && new Date(at).getDate() === new Date(now).getDate()) return time;
  const day = new Date(at).toLocaleDateString(undefined, { weekday: "short" });
  return `${day} ${time}`;
}

// One clock for every time shown: it runs only while something shows one and
// Matter is visible. Not the stage's clock (./clock.ts), which ticks 8 times a
// second: a time shown changes at most twice a minute.
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  now = Date.now();
  for (const listener of listeners) listener();
}

function run() {
  const wanted = listeners.size > 0 && document.visibilityState === "visible";
  if (wanted && !timer) {
    tick();
    timer = setInterval(tick, TICK_MS);
  } else if (!wanted && timer) {
    clearInterval(timer);
    timer = undefined;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) document.addEventListener("visibilitychange", run);
  run();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", run);
    run();
  };
}

/** How a conversation, or any part of Matter's page, writes clock times: as
 * the person chose, or as their language does outside Matter's page. */
export function useClockStyle(): ClockStyle {
  return { format: useContext(ConversationHostContext)?.timeFormat ?? "system" };
}

/** The time now, moving on with the shared clock. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}

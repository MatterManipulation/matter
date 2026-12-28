import { clockParts, type ScheduleRule, WEEKDAYS } from "../sdk/schedules.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The computer's own time zone, as this process reads it now. */
export const computerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/*
 * A schedule's runs are slots. A day's slot, and a one-off's, is a day and
 * time on the clock, written as the UTC instant that reads the same, with no
 * zone in it: the same slot wherever the computer is, which its run's ID
 * names. Every few hours or minutes, a slot is an instant on the schedule's grid, and
 * a reset's one slot is its instant. A schedule keeps `after`, of the
 * same kind: its runs are the slots after it.
 */

/** Whether a rule's slots are readings of the clock rather than instants. */
const onClock = (
  repeat: ScheduleRule,
): repeat is Exclude<ScheduleRule, { kind: "hours" | "minutes" | "reset" }> =>
  repeat.kind !== "hours" && repeat.kind !== "minutes" && repeat.kind !== "reset";

/** How far apart the runs of a rule on a grid are. */
const gapOf = ({ kind, every }: Extract<ScheduleRule, { kind: "hours" | "minutes" }>) =>
  every * (kind === "hours" ? HOUR : MINUTE);

/** Where the runs of a rule that takes effect at `now` start: its slots
 * after the clock's reading now, or, every few hours, its grid from now. */
export function startAt(repeat: ScheduleRule, now: number, zone: string): number {
  return onClock(repeat) ? wallAt(now, zone) : now;
}

/** A rule that runs again and again: it always has a next slot. */
export type Repeating = Exclude<ScheduleRule, { kind: "once" | "reset" }>;

/** The first slot after `after`; none once a one-off's has passed. */
export function nextSlot(repeat: Repeating, after: number): number;
export function nextSlot(repeat: ScheduleRule, after: number): number | undefined;
export function nextSlot(repeat: ScheduleRule, after: number): number | undefined {
  if (repeat.kind === "hours" || repeat.kind === "minutes") return after + gapOf(repeat);
  if (repeat.kind === "reset") return repeat.at > after ? repeat.at : undefined;
  if (repeat.kind === "once") {
    const slot = onceSlot(repeat.at);
    return slot > after ? slot : undefined;
  }
  const day = new Date(after);
  // A week on is that day again: the eighth looks past a time already gone that day.
  for (let ahead = 0; ahead <= 7; ahead++) {
    const slot = Date.UTC(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate() + ahead,
      repeat.hour,
      repeat.minute,
    );
    const weekday = WEEKDAYS[new Date(slot).getUTCDay()];
    if (weekday && repeat.days.includes(weekday) && slot > after) return slot;
  }
  throw new Error("A week holds every day");
}

/** When a slot is due by `zone`'s clock now. A day's time the clock skips,
 * as it springs forward, is due at the first moment after it; one it reads
 * twice, as it falls back, at the first. */
export function dueOf(repeat: ScheduleRule, slot: number, zone: string): number {
  return onClock(repeat) ? instantOf(slot, zone) : slot;
}

/** Whether a one-off's time has come by `zone`'s clock at `now`: it has
 * nothing left to run. A time the clock reads twice has come at the first. */
export function passed(repeat: ScheduleRule, now: number, zone: string): boolean {
  if (repeat.kind === "reset") return repeat.at <= now;
  return repeat.kind === "once" && dueOf(repeat, onceSlot(repeat.at), zone) <= now;
}

/** Where runs come after once `slot` was handled at `now`: past the slot
 * and past now, so the runs missed meanwhile, asleep or closed, were that one
 * run; every few hours, on the grid. */
export function handled(repeat: ScheduleRule, slot: number, now: number, zone: string): number {
  if (onClock(repeat)) return Math.max(slot, wallAt(now, zone));
  if (repeat.kind === "reset") return Math.max(slot, now);
  const every = gapOf(repeat);
  return slot + Math.floor(Math.max(0, now - slot) / every) * every;
}

/** A run's own ID: its schedule's and its slot, which no zone changes. The
 * same run sent again, after a crash or from another zone, has the same
 * one, which its conversation's queue keeps once. */
export function occurrenceOf(schedule: { id: string; repeat: ScheduleRule }, slot: number): string {
  const stamp = new Date(slot).toISOString();
  return `${schedule.id}@${onClock(schedule.repeat) ? stamp.slice(0, 16) : stamp}`;
}

/** When the run `occurrenceOf` stamped so was due by `zone`'s clock: a stamp
 * with no zone is a reading of it. */
export const stampedAt = (stamp: string, zone: string): number =>
  stamp.endsWith("Z") ? Date.parse(stamp) : instantOf(Date.parse(`${stamp}Z`), zone);

/** A one-off's slot: its reading of the clock, which the schema checked. */
function onceSlot(at: string): number {
  const parts = clockParts(at);
  if (!parts) throw new Error(`Not a reading of the clock: ${at}`);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/** `instant` as `zone`'s clock reads it, to the minute, with its offset from
 * UTC: `2026-10-28T09:00+01:00`, which an agent reads without knowing the zone. */
export function clockReading(instant: number, zone: string): string {
  const wall = wallAt(instant, zone);
  const offset = Math.round((wall - instant) / MINUTE);
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offset) % 60).padStart(2, "0");
  return `${new Date(wall).toISOString().slice(0, 16)}${offset < 0 ? "-" : "+"}${hours}:${minutes}`;
}

/** The instant `zone`'s clock reads `wall`, a wall time written as the UTC
 * instant that reads the same: the first when it reads it twice, and the
 * moment the clock jumps past it when it never does. */
function instantOf(wall: number, zone: string): number {
  // A day either side of it has the offsets on both sides of any change that day.
  const offsets = [wall - DAY, wall + DAY].map((near) => wallAt(near, zone) - near);
  const reads = offsets.map((offset) => wall - offset).filter((at) => wallAt(at, zone) === wall);
  if (reads.length) return Math.min(...reads);
  let before = wall - Math.max(...offsets);
  let after = wall - Math.min(...offsets);
  // Clocks change on the minute: the first minute that reads past it.
  while (after - before > MINUTE) {
    const middle = before + Math.max(1, Math.floor((after - before) / 2 / MINUTE)) * MINUTE;
    if (wallAt(middle, zone) > wall) after = middle;
    else before = middle;
  }
  return after;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
/** What `zone`'s clock reads at `instant`, written as the UTC instant that
 * reads the same, so two wall times compare as numbers. */
function wallAt(instant: number, zone: string): number {
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(zone, clock);
  }
  const parts = clock.formatToParts(instant);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((each) => each.type === type)?.value);
  return Date.UTC(
    read("year"),
    read("month") - 1,
    read("day"),
    read("hour"),
    read("minute"),
    read("second"),
  );
}

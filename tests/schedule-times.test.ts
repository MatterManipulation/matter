import { expect, test } from "vitest";
import {
  clockReading,
  dueOf,
  handled,
  nextSlot,
  occurrenceOf,
  passed,
  type Repeating,
  stampedAt,
  startAt,
} from "../src/home/schedule-times.ts";
import { nextRunText, WEEKDAYS } from "../src/sdk/schedules.ts";

const at = (iso: string) => Date.parse(iso);
const iso = (instant: number) => new Date(instant).toISOString();
const daily = (hour: number, minute: number): Repeating => ({
  kind: "days",
  days: [...WEEKDAYS],
  hour,
  minute,
});
const HOUR = 3_600_000;

/** When a rule set at `now` first runs, by `zone`'s clock. */
const first = (repeat: Repeating, now: number, zone: string) =>
  dueOf(repeat, nextSlot(repeat, startAt(repeat, now, zone)), zone);
/** When it runs next once its slot due at `due` was handled at `now`. */
const following = (repeat: Repeating, slot: number, now: number, zone: string) =>
  dueOf(repeat, nextSlot(repeat, handled(repeat, slot, now, zone)), zone);

test("a daily time comes at that time of the computer's own clock, the next day once it has passed", () => {
  // Set at 10:00 in Kolkata, half an hour off the hour from UTC.
  expect(iso(first(daily(9, 0), at("2026-10-26T04:30:00Z"), "Asia/Kolkata"))).toBe(
    "2026-10-27T03:30:00.000Z",
  );
  expect(iso(first(daily(11, 15), at("2026-10-26T04:30:00Z"), "Asia/Kolkata"))).toBe(
    "2026-10-26T05:45:00.000Z",
  );
});

test("chosen weekdays pass over the others", () => {
  const weekdays: Repeating = {
    kind: "days",
    days: ["mon", "tue", "wed", "thu", "fri"],
    hour: 9,
    minute: 0,
  };
  // Friday at 10:00 in Brussels: the next is Monday, an hour off UTC since the clocks went back.
  expect(iso(first(weekdays, at("2026-10-30T09:00:00Z"), "Europe/Brussels"))).toBe(
    "2026-11-02T08:00:00.000Z",
  );
  const sundays: Repeating = { kind: "days", days: ["sun"], hour: 18, minute: 30 };
  // Sunday after its time: a week on.
  expect(iso(first(sundays, at("2026-11-01T18:00:00Z"), "Europe/Brussels"))).toBe(
    "2026-11-08T17:30:00.000Z",
  );
});

test("a time the clock springs past comes at the first moment after it, and the day after at its time", () => {
  // Brussels skips 02:00–03:00 on 29 March 2026.
  const repeat = daily(2, 30);
  const slot = nextSlot(repeat, startAt(repeat, at("2026-03-28T12:00:00Z"), "Europe/Brussels"));
  const due = dueOf(repeat, slot, "Europe/Brussels");
  expect(iso(due)).toBe("2026-03-29T01:00:00.000Z");
  expect(iso(following(repeat, slot, due + 1_000, "Europe/Brussels"))).toBe(
    "2026-03-30T00:30:00.000Z",
  );
  // New York skips 02:00–03:00 on 8 March 2026.
  expect(iso(first(repeat, at("2026-03-07T12:00:00Z"), "America/New_York"))).toBe(
    "2026-03-08T07:00:00.000Z",
  );
});

test("a time the clock falls back through runs once, at its first reading", () => {
  // Brussels reads 02:00–03:00 twice on 25 October 2026.
  const repeat = daily(2, 30);
  const slot = nextSlot(repeat, startAt(repeat, at("2026-10-24T12:00:00Z"), "Europe/Brussels"));
  const due = dueOf(repeat, slot, "Europe/Brussels");
  expect(iso(due)).toBe("2026-10-25T00:30:00.000Z");
  // Handled at once, in the second reading before 02:30, or after the clock
  // read 02:30 again: the next is the next day.
  for (const now of [due + 1_000, at("2026-10-25T01:10:00Z"), at("2026-10-25T01:31:00Z")])
    expect(iso(following(repeat, slot, now, "Europe/Brussels"))).toBe("2026-10-26T01:30:00.000Z");
  // New York reads 01:00–02:00 twice on 1 November 2026.
  expect(iso(first(daily(1, 30), at("2026-10-31T12:00:00Z"), "America/New_York"))).toBe(
    "2026-11-01T05:30:00.000Z",
  );
});

test("every few hours counts real hours from when it was set, across a change of the clock too", () => {
  const every: Repeating = { kind: "hours", every: 2 };
  const set = at("2026-03-29T00:10:00Z");
  const slot = nextSlot(every, startAt(every, set, "Europe/Brussels"));
  expect(iso(slot)).toBe("2026-03-29T02:10:00.000Z");
  expect(iso(following(every, slot, slot + 1_000, "Europe/Brussels"))).toBe(
    "2026-03-29T04:10:00.000Z",
  );
});

test("runs missed while asleep or closed are one run: the next comes after it was handled, in step", () => {
  const repeat = daily(9, 0);
  // Tuesday's nine in Brussels, handled on Friday at noon: the next is Saturday's.
  const tuesday = nextSlot(repeat, startAt(repeat, at("2026-10-26T10:00:00Z"), "Europe/Brussels"));
  expect(iso(following(repeat, tuesday, at("2026-10-30T11:00:00Z"), "Europe/Brussels"))).toBe(
    "2026-10-31T08:00:00.000Z",
  );
  // Every three hours, handled 96 hours on: the next keeps its phase.
  const every: Repeating = { kind: "hours", every: 3 };
  const set = at("2026-10-19T10:00:00Z");
  const slot = nextSlot(every, startAt(every, set, "Europe/Brussels"));
  const now = set + 96 * HOUR + 1_000;
  const next = following(every, slot, now, "Europe/Brussels");
  expect(next).toBeGreaterThan(now);
  expect(next - now).toBeLessThanOrEqual(3 * HOUR);
  expect((next - set) % (3 * HOUR)).toBe(0);
});

test("a day's slot is its day and time on any clock: another zone runs it at its time there, under the same ID", () => {
  const nine = { id: "s-1", repeat: daily(9, 0) };
  // Set on Monday at 11:00 in Brussels: Tuesday at nine is next, in Brussels or New York.
  const slot = nextSlot(
    nine.repeat,
    startAt(nine.repeat, at("2026-10-26T10:00:00Z"), "Europe/Brussels"),
  );
  expect(iso(dueOf(nine.repeat, slot, "Europe/Brussels"))).toBe("2026-10-27T08:00:00.000Z");
  expect(iso(dueOf(nine.repeat, slot, "America/New_York"))).toBe("2026-10-27T13:00:00.000Z");
  expect(occurrenceOf(nine, slot)).toBe("s-1@2026-10-27T09:00");
  // Handled in Brussels, the next slot is Wednesday's wherever it is read.
  const after = handled(nine.repeat, slot, at("2026-10-27T08:00:05Z"), "Europe/Brussels");
  expect(occurrenceOf(nine, nextSlot(nine.repeat, after))).toBe("s-1@2026-10-28T09:00");
  const hourly = { id: "s-3", repeat: { kind: "hours", every: 2 } as const };
  expect(occurrenceOf(hourly, slot)).not.toBe(occurrenceOf(hourly, slot + 2 * HOUR));
});

test("an instant reads as the computer's clock does, with its offset from UTC", () => {
  const instant = at("2026-10-25T00:30:00Z");
  expect(clockReading(instant, "Asia/Kolkata")).toBe("2026-10-25T06:00+05:30");
  expect(clockReading(instant, "America/St_Johns")).toBe("2026-10-24T22:00-02:30");
  // Brussels's clock went back at 03:00 that night: the same reading an hour on, an hour less ahead.
  expect(clockReading(at("2026-10-25T00:30:00Z"), "Europe/Brussels")).toBe(
    "2026-10-25T02:30+02:00",
  );
  expect(clockReading(at("2026-10-25T01:30:00Z"), "Europe/Brussels")).toBe(
    "2026-10-25T02:30+01:00",
  );
  expect(clockReading(instant, "UTC")).toBe("2026-10-25T00:30+00:00");
});

test("a row says when a schedule runs next by the minute, the hour, then the day", () => {
  const now = Date.parse("2026-10-26T10:00:00Z");
  const minute = 60_000;
  expect(nextRunText(now + 30_000, now)).toBe("in 1m");
  expect(nextRunText(now + 5 * minute + 20_000, now)).toBe("in 5m");
  expect(nextRunText(now + 12 * minute, now)).toBe("in 12m");
  expect(nextRunText(now + 2 * 60 * minute + 5 * minute, now)).toBe("in 2h");
  expect(nextRunText(now + 3 * 24 * 60 * minute + minute, now)).toBe("in 3d");
});

test("a one-off's time the clock reads twice has come at the first, and a run's stamp says when it was due", () => {
  const once = { kind: "once", at: "2026-10-25T02:30" } as const;
  // The second 02:10 in Brussels: the first 02:30 is forty minutes gone.
  expect(passed(once, at("2026-10-25T01:10:00Z"), "Europe/Brussels")).toBe(true);
  expect(passed(once, at("2026-10-25T00:10:00Z"), "Europe/Brussels")).toBe(false);
  // 02:30 never comes as the clock springs forward: it was due at three.
  expect(iso(stampedAt("2026-03-29T02:30", "Europe/Brussels"))).toBe("2026-03-29T01:00:00.000Z");
  expect(iso(stampedAt("2026-03-29T02:30:00.000Z", "Europe/Brussels"))).toBe(
    "2026-03-29T02:30:00.000Z",
  );
});

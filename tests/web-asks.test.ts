import { expect, test } from "vitest";
import { asking, drawnAt, released, showingAt, shownWhere } from "../src/renderer/web-asks.ts";

test("the place that asked last shows the page, and it goes back to the one before when that place goes", () => {
  const first = { place: "first" };
  const second = { place: "second" };
  const third = { place: "third" };
  let asks = asking(asking(asking<object>([], first), second), third);
  expect(asks.at(-1)).toBe(third);
  // Show here: the first place asks again.
  asks = asking(asks, first);
  expect(asks).toEqual([second, third, first]);
  asks = released(asks, first);
  expect(asks.at(-1)).toBe(third);
  // A place that wasn't showing leaves the page where it is.
  asks = released(asks, second);
  expect(asks).toEqual([third]);
  expect(released(asks, third)).toEqual([]);
});

test("a place the page left says which window shows it, in Matter's words", () => {
  const code = { id: "quark:code", title: "Code" };
  const browser = { id: "quark:browser", title: "Browser · Docs" };
  expect(shownWhere(code, browser)).toBe("Shown in Browser · Docs");
  expect(shownWhere(undefined, browser)).toBe("Shown in Browser · Docs");
  expect(shownWhere(code, { ...code })).toBe("Shown elsewhere in this window");
  // The place showing it is in no window the host knows.
  expect(shownWhere(code, undefined)).toBe("Shown elsewhere");
});

test("a page is drawn where it shows, kept out of sight where nothing on screen shows it, and rests with neither", () => {
  const seen = { outOfSight: false, onScreen: true };
  const kept = { outOfSight: true, onScreen: true };
  const later = { outOfSight: true, onScreen: true };
  const away = { outOfSight: false, onScreen: false };
  const keptAway = { outOfSight: true, onScreen: false };
  type Place = { outOfSight: boolean; onScreen: boolean };
  const outOfSight = (ask: Place) => ask.outOfSight;
  const onScreen = (ask: Place) => ask.onScreen;
  expect(drawnAt([], outOfSight, onScreen)).toBeUndefined();
  // A place that keeps it out of sight never takes it from one that shows it.
  expect(drawnAt([seen, kept], outOfSight, onScreen)).toEqual({ ask: seen, seen: true });
  expect(drawnAt([kept, later], outOfSight, onScreen)).toEqual({ ask: later, seen: false });
  // The place showing it is away, as in a window put away: one on screen
  // keeps it drawn, out of sight, for its picture; the showing place keeps it.
  expect(drawnAt([away, kept, keptAway], outOfSight, onScreen)).toEqual({ ask: kept, seen: false });
  expect(showingAt([away, kept], outOfSight)).toBe(away);
  // Nothing on screen asks: it rests where the showing place is.
  expect(drawnAt([keptAway, away], outOfSight, onScreen)).toEqual({ ask: away, seen: true });
  expect(drawnAt([keptAway], outOfSight, onScreen)).toEqual({ ask: keptAway, seen: false });
});

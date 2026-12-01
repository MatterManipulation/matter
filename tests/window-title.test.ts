import { expect, test } from "vitest";
import { nameAt, namedWindow, titleText, windowTitle } from "../src/renderer/window-places.ts";

test("a window's title says its quark, then the place the quark named, unless that says nothing more", () => {
  expect(titleText(windowTitle("Terminal", "Home 2"))).toBe("Terminal · Home 2");
  expect(windowTitle("Browser", "Gmail")).toEqual({ quark: "Browser", place: "Gmail" });
  // A place named as the quark is, or not named, is the quark alone.
  expect(titleText(windowTitle("Projects", "Projects"))).toBe("Projects");
  expect(titleText(windowTitle("Projects", undefined))).toBe("Projects");
  expect(titleText(windowTitle("Projects", "   "))).toBe("Projects");
});

test("a title says each thing once: a part of the place that repeats the quark or an earlier part goes", () => {
  expect(titleText(windowTitle("Browser", "example.com · Example.com · Example Domain"))).toBe(
    "Browser · example.com · Example Domain",
  );
  expect(titleText(windowTitle("Code", "matter · matter"))).toBe("Code · matter");
  expect(titleText(windowTitle("Code", "Code · matter"))).toBe("Code · matter");
});

test("a published title keeps its whole name for layout to fit, including past 80 characters", () => {
  const place =
    "developer.mozilla.org · CSS container queries and containment for responsive layouts | MDN 🪐";
  const at = { view: "page", params: { id: "container-queries" } },
    ui = {};
  const names = namedWindow({}, "quark:browser", place, at, ui);
  expect(nameAt(names, "quark:browser", at, ui)).toBe(place);
  expect(titleText(windowTitle("Browser", nameAt(names, "quark:browser", at, ui)))).toBe(
    `Browser · ${place}`,
  );
  // A page's title is bounded all the same, by characters, never through one.
  const endless = namedWindow({}, "quark:browser", "🪐".repeat(400), at, ui);
  expect(nameAt(endless, "quark:browser", at, ui)).toBe("🪐".repeat(256));
});

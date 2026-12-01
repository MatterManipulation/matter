import { expect, test } from "vitest";
import { earlierRow, rowRange } from "../src/ui/conversation/drawing.ts";

const rows = (start: number, count: number) =>
  Array.from({ length: count }, (_, at) => ({ key: `row-${start + at}` }));

test("following draws the latest rows and advances as more arrive", () => {
  expect(rowRange(rows(0, 300))).toEqual({ from: 260, first: undefined });
  expect(rowRange(rows(0, 302))).toEqual({ from: 262, first: undefined });
  expect(rowRange(rows(0, 12))).toEqual({ from: 0, first: undefined });
  expect(rowRange([])).toEqual({ from: 0, first: undefined });
});

test("a held row stays first as new turns arrive, until following releases it", () => {
  expect(rowRange(rows(0, 302), "row-220")).toEqual({ from: 220, first: "row-220" });
  expect(rowRange(rows(0, 306), "row-220")).toEqual({ from: 220, first: "row-220" });
  expect(rowRange(rows(0, 306))).toEqual({ from: 266, first: undefined });
});

test("reading up draws another batch, stops at the start, and saved places allow a margin", () => {
  const history = rows(0, 300);
  expect(earlierRow(history, 260)).toBe("row-220");
  expect(earlierRow(history, 220)).toBe("row-180");
  expect(earlierRow(history, 12)).toBe("row-0");
  expect(earlierRow(history, 0)).toBe("row-0");
  expect(earlierRow([], 0)).toBeUndefined();
  expect(earlierRow(history, 220, 10)).toBe("row-210");
});

test("a replaced history releases a missing row and can hold a row in the new history", () => {
  const replaced = rows(400, 300);
  expect(rowRange(replaced, "row-220")).toEqual({ from: 260, first: undefined });
  expect(rowRange(replaced, "row-620")).toEqual({ from: 220, first: "row-620" });
});

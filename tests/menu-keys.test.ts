import { expect, test } from "vitest";
import { menuStep } from "../src/renderer/menu-keys.ts";

// Matter's menu as rows: status, a quark with its Set up, the four
// arrangements (the third on), Conversation, Settings.
const rows = [1, 2, 4, 1, 1];
const none = () => undefined;
const thirdOn = (row: number) => (row === 2 ? 2 : undefined);

test("left and right move along a row and stop at its ends", () => {
  expect(menuStep(rows, { row: 2, col: 1 }, "ArrowRight", none)).toEqual({ row: 2, col: 2 });
  expect(menuStep(rows, { row: 2, col: 2 }, "ArrowLeft", none)).toEqual({ row: 2, col: 1 });
  expect(menuStep(rows, { row: 2, col: 3 }, "ArrowRight", none)).toEqual({ row: 2, col: 3 });
  expect(menuStep(rows, { row: 2, col: 0 }, "ArrowLeft", none)).toEqual({ row: 2, col: 0 });
  expect(menuStep(rows, { row: 1, col: 0 }, "ArrowRight", none)).toEqual({ row: 1, col: 1 });
});

test("up and down move between rows, wrapping round, onto a row's chosen item", () => {
  expect(menuStep(rows, { row: 2, col: 3 }, "ArrowDown", none)).toEqual({ row: 3, col: 0 });
  expect(menuStep(rows, { row: 3, col: 0 }, "ArrowUp", thirdOn)).toEqual({ row: 2, col: 2 });
  expect(menuStep(rows, { row: 1, col: 1 }, "ArrowDown", none)).toEqual({ row: 2, col: 1 });
  expect(menuStep(rows, { row: 0, col: 0 }, "ArrowUp", none)).toEqual({ row: 4, col: 0 });
  expect(menuStep(rows, { row: 4, col: 0 }, "ArrowDown", none)).toEqual({ row: 0, col: 0 });
});

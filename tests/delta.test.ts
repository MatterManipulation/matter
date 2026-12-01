import { expect, test } from "vitest";
import { applyImmutable } from "../src/state/delta/index.ts";
import { record } from "../src/state/delta/record.ts";

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `item-${index}`, count: index }));

test("one field of a 10,000-item list crosses as one small operation, and a reader keeps every unchanged row", () => {
  const base = { items: items(10_000) };
  let held = applyImmutable<{ items: { id: string; count: number }[] }>(undefined, [["r", base]]);
  const before = held;
  const { value, ops } = record(base, (draft) => {
    const row = draft.items[5000];
    if (row) row.count = -1;
  });
  expect(JSON.stringify(ops).length).toBeLessThan(64);
  held = applyImmutable(held, ops);
  expect(held).toEqual(value);
  expect(held.items[5000]?.count).toBe(-1);
  // Only the changed row and its parents are new; the rest are the same objects.
  expect(held.items[4999]).toBe(before.items[4999]);
  expect(held.items[5000]).not.toBe(before.items[5000]);
  expect(before.items[5000]?.count).toBe(5000);
});

test("an operation whose path reaches the prototype chain is refused, and nothing is polluted", () => {
  expect(() => applyImmutable({}, [["s", ["__proto__", "polluted"], true]])).toThrow();
  expect(() =>
    applyImmutable({}, [["s", ["constructor", "prototype", "polluted"], true]]),
  ).toThrow();
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});

test("a value placed into a draft leaves out its objects' undefined fields, and refuses one in an array", () => {
  const base: { row?: { a: number; b?: number }; list: unknown[] } = { list: [] };
  const { value } = record(base, (draft) => {
    draft.row = { a: 1, b: undefined };
    expect(() => draft.list.push(undefined)).toThrow();
  });
  expect(Object.keys(value.row ?? {})).toEqual(["a"]);
  expect(value.list).toEqual([]);
});

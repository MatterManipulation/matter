import { expect, test } from "vitest";
import { byteRange } from "../src/contract/byte-range.ts";

test("a range names its bytes, ends included, within the file", () => {
  expect(byteRange("bytes=0-4", 100)).toEqual({ start: 0, end: 4 });
  expect(byteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
  expect(byteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
  expect(byteRange("bytes=50-500", 100)).toEqual({ start: 50, end: 99 });
});

test("no range, several, or one past the end asks for the whole file", () => {
  for (const header of [
    null,
    "",
    "bytes=-",
    "bytes=0-4,10-20",
    "items=0-4",
    "bytes=100-",
    "bytes=5-2",
  ])
    expect(byteRange(header, 100)).toBeUndefined();
});

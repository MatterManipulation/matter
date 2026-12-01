import { expect, it } from "vitest";
import { callLine } from "../src/sdk/backend.ts";
import { describedLine } from "../src/sdk/described-call.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";

const size = (text: string) => Array.from(text).length;

const floorParts = Object.assign(["x".repeat(112), ""], { raw: [] });
it.each([
  { kind: "combining marks", name: `a${"\u0301".repeat(9)}`, kept: `a${"\u0301".repeat(9)}` },
  { kind: "joined emoji", name: "👩‍🚀".repeat(10), kept: `${"👩‍🚀".repeat(3)}…` },
  { kind: "one long emoji", name: "👩🏽‍❤️‍💋‍👩🏽", kept: "👩🏽‍❤️‍💋‍👩🏽" },
  { kind: "flags", name: "🇬🇧".repeat(10), kept: `${"🇬🇧".repeat(4)}…` },
  { kind: "right-to-left text", name: "שָ".repeat(10), kept: `${"שָ".repeat(4)}…` },
])("a name's emitted floor keeps whole graphemes: $kind", ({ name, kept }) => {
  const line = callLine(floorParts, name);
  expect(line).toBe(floorParts[0] + kept);
  expect(size(line)).toBeGreaterThan(QUARK_LIMITS.describedMax);
  expect(size(kept)).toBeGreaterThanOrEqual(8);
  expect(describedLine(line)).toBeDefined();
});

it("a floor may lose the space before its ellipsis without chasing a character count", () => {
  expect(callLine(floorParts, "Launch UI")).toBe(`${floorParts[0]}Launch…`);
});

it.each([
  { kind: "undefined", value: undefined },
  { kind: "null", value: null },
  { kind: "boolean", value: true },
  { kind: "object", value: {} },
  { kind: "array", value: ["Launch"] },
  { kind: "NaN", value: Number.NaN },
  { kind: "infinity", value: Number.POSITIVE_INFINITY },
  { kind: "negative infinity", value: Number.NEGATIVE_INFINITY },
  { kind: "bigint", value: 1n },
  { kind: "symbol", value: Symbol("Launch") },
])("an invalid interpolation throws with its position: $kind", ({ value }) => {
  const write = () => callLine`Move ${"Launch"} to ${value as never}`;
  expect(write).toThrow(TypeError);
  expect(write).toThrow(/interpolation 2/);
});

it("a long name keeps the clause after it", () => {
  const line = callLine`Move ${"x".repeat(200)} to ${"Matter test"}`;
  expect(line).toBe(`Move ${"x".repeat(99)}… to Matter test`);
  expect(describedLine(line)).toBe(line);
});

it("two long names share the room, longest first", () => {
  const line = callLine`Move ${"x".repeat(200)} to ${"y".repeat(300)}`;
  expect(line).toBe(`Move ${"x".repeat(55)}… to ${"y".repeat(54)}…`);
  expect(size(line)).toBe(QUARK_LIMITS.describedMax);
  // A shorter name stays whole while the longer one gives up room.
  expect(callLine`Move ${"x".repeat(200)} to ${"Done"}`).toBe(`Move ${"x".repeat(106)}… to Done`);
});

it("a name's line breaks, tabs and control characters become spaces", () => {
  expect(callLine`Hand ${" \n Draft\t\u0007\r copy \u2028 "} to ${" Matter test "}`).toBe(
    "Hand Draft copy to Matter test",
  );
});

it("astral characters count once and names are cut between whole characters", () => {
  const line = callLine`Move ${"🚀".repeat(200)} to ${"Done"}`;
  expect(line).toBe(`Move ${"🚀".repeat(106)}… to Done`);
  expect(size(line)).toBe(QUARK_LIMITS.describedMax);
  const astronaut = "👩‍🚀";
  expect(callLine`Move ${astronaut.repeat(100)} to ${"Done"}`).toBe(
    `Move ${astronaut.repeat(35)}… to Done`,
  );
  expect(callLine`Move ${"e\u0301".repeat(100)} to ${"Done"}`).toBe(
    `Move ${"e\u0301".repeat(53)}… to Done`,
  );
});

it("the result fits whenever literals plus the names' floors fit", () => {
  for (const first of [0, 1, 7, 8, 9, 30, 120, 200]) {
    for (const second of [0, 1, 7, 8, 9, 30, 120, 200]) {
      for (const fixed of [0, 70, 90, 110, 120]) {
        const parts = Object.assign(["Move ", `${" ".repeat(fixed)} to `, ""], { raw: [] });
        if (9 + fixed + Math.min(first, 8) + Math.min(second, 8) > QUARK_LIMITS.describedMax)
          continue;
        const line = callLine(parts, "x".repeat(first), "🚀".repeat(second));
        expect(size(line)).toBeLessThanOrEqual(QUARK_LIMITS.describedMax);
      }
    }
  }
});

it("short lines and numbers keep their words", () => {
  expect(callLine`Move ${"Launch"} to ${"Done"}`).toBe("Move Launch to Done");
  expect(callLine`Run ${3} checks in ${"api"}`).toBe("Run 3 checks in api");
  expect(callLine`Nothing to move`).toBe("Nothing to move");
});

it("names stay at their floors when the sentence cannot fit", () => {
  const literal = "Do ".repeat(37);
  // This string is a literal in the template, not a name to budget.
  const parts = Object.assign([literal, " then ", ""], { raw: [literal, " then ", ""] });
  expect(size(parts.join(""))).toBeLessThan(QUARK_LIMITS.describedMax);
  const line = callLine(parts, "x".repeat(200), "y".repeat(200));
  expect(line).toBe(`${literal}xxxxxxx… then yyyyyyy…`);
  expect(size(line)).toBeGreaterThan(QUARK_LIMITS.describedMax);
  expect(describedLine(line)).toHaveLength(QUARK_LIMITS.describedMax);
  expect(callLine(parts, "Short", "y".repeat(200))).toBe(`${literal}Short then yyyyyyy…`);
});

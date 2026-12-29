import { expect, test } from "vitest";
import { diffLines, previewLines } from "../src/ui/conversation/diff-lines.ts";
import { relativeTime } from "../src/ui/relative-time.ts";

const signs = (lines: { sign: string; text?: string }[]) =>
  lines.map((line) => `${line.sign}${"text" in line ? line.text : ""}`);

test("an edit reads as its changed lines between the unchanged ones", () => {
  expect(signs(diffLines("a\nb\nc", "a\nB\nc"))).toEqual([" a", "-b", "+B", " c"]);
  // A new file is all additions; an empty side is no lines, not one blank one.
  expect(signs(diffLines(null, "x\ny"))).toEqual(["+x", "+y"]);
  expect(signs(diffLines("", "x"))).toEqual(["+x"]);
  // The line break a file ends with starts no line, unless one side alone has it.
  expect(signs(diffLines("a\nb\n", "a\nB\n"))).toEqual([" a", "-b", "+B"]);
  expect(signs(diffLines("a", "a\n"))).toEqual([" a", "+"]);
});

test("a small edit deep in a large file stays in the preview, with what was left out", () => {
  const before = Array.from({ length: 1000 }, (_, index) => `line ${index}`);
  const after = [...before];
  after[900] = "changed";
  const rows = previewLines(diffLines(before.join("\n"), after.join("\n")));
  expect(rows.some((row) => row.sign === "+" && row.text === "changed")).toBe(true);
  expect(rows.some((row) => row.sign === "-" && row.text === "line 900")).toBe(true);
  // Three lines of context on each side, and the rest said as left out.
  expect(rows.filter((row) => row.sign === " ")).toHaveLength(6);
  expect(
    rows.filter((row) => row.sign === "…").map((row) => ("omitted" in row ? row.omitted : 0)),
  ).toEqual([897, 96]);
});

test("an edit too large to compare line by line reads as its changed middle replaced whole", () => {
  /** `count` lines, every other one changed in `after`, between an unchanged first and last. */
  const edit = (count: number) => {
    const before = Array.from({ length: count }, (_, index) => `line ${index}`);
    const after = before.map((line, index) => (index % 2 ? line : `changed ${index}`));
    const all = diffLines(
      ["first", ...before, "last"].join("\n"),
      ["first", ...after, "last"].join("\n"),
    );
    return { before, after, all: signs(all) };
  };
  // A few changes read line by line.
  expect(edit(5).all).toEqual([
    " first",
    "-line 0",
    "+changed 0",
    " line 1",
    "-line 2",
    "+changed 2",
    " line 3",
    "-line 4",
    "+changed 4",
    " last",
  ]);
  // Hundreds of them: a line diff that large would stall the window, so the
  // part between the unchanged edges goes out whole and comes back whole.
  const { before, after, all } = edit(1001);
  expect(all).toEqual([
    " first",
    ...before.map((line) => `-${line}`),
    ...after.map((line) => `+${line}`),
    " last",
  ]);
});

test("times read the way a person would say them", () => {
  const now = new Date(2026, 9, 4, 18, 0).getTime();
  expect(relativeTime(now - 20_000, now)).toBe("just now");
  expect(relativeTime(now - 12 * 60_000, now)).toBe("12 min ago");
  expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 h ago");
  expect(relativeTime(now - 30 * 3_600_000, now)).toBe("yesterday");
  // Monday morning, on Wednesday morning: under two days ago, and not yesterday.
  const wednesday = new Date(2026, 9, 7, 9, 0).getTime();
  expect(relativeTime(new Date(2026, 9, 5, 10, 0).getTime(), wednesday)).not.toBe("yesterday");
});

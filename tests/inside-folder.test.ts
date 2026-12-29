import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { insideFolder } from "../src/server/inside-folder.ts";
import { tempFolder } from "./temp-folder.ts";

test("only a path inside the conversation's folder opens: none outside, none through a link", async () => {
  const folder = await tempFolder("open");
  const outside = await tempFolder("outside");
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "src", "a.ts"), "");
  writeFileSync(join(outside, "b.ts"), "");
  symlinkSync(outside, join(folder, "away"));
  expect(insideFolder(folder, join(folder, "src", "a.ts"))).toMatch(/a\.ts$/);
  // A relative path, as an answer names one, reads from the folder.
  expect(insideFolder(folder, join("src", "a.ts"))).toBe(
    insideFolder(folder, join(folder, "src", "a.ts")),
  );
  expect(insideFolder(folder, "./src/a.ts")).toMatch(/a\.ts$/);
  const code = (path: string) => {
    try {
      insideFolder(folder, path);
      return "opened";
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  expect(code(join(outside, "b.ts"))).toBe("FILE_OUTSIDE");
  expect(code(join(folder, "away", "b.ts"))).toBe("FILE_OUTSIDE");
  // A name of its own: the folder beside this one that nothing made.
  expect(code(join(folder, "src", "..", "..", `${basename(folder)}-never-made`))).toBe(
    "FILE_MISSING",
  );
});

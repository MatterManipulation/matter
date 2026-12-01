import { expect, test } from "vitest";
import { filePathOf, linkedFile } from "../src/ui/conversation/markdown/file-paths.ts";

test("a path to a file as an answer writes it is one, with the line and column after it", () => {
  expect(filePathOf("src/config.ts")).toEqual({ path: "src/config.ts" });
  expect(filePathOf("./notes.md")).toEqual({ path: "./notes.md" });
  expect(filePathOf("src/config.ts:42")).toEqual({ path: "src/config.ts", line: 42 });
  expect(filePathOf("src/config.ts:42:7")).toEqual({ path: "src/config.ts", line: 42, column: 7 });
  expect(filePathOf("/Users/ada/Work/a.txt")).toEqual({ path: "/Users/ada/Work/a.txt" });
  expect(filePathOf("C:\\work\\a.txt")).toEqual({ path: "C:\\work\\a.txt" });
  expect(filePathOf("../other/file.tsx")).toEqual({ path: "../other/file.tsx" });
});

test("what reads as code or words is no file", () => {
  for (const words of [
    "config.ts",
    "process.env",
    "load()",
    "feature/login",
    "release/1.2",
    "src/ui/",
    "npm run build",
    "a/b.c d",
    "https://example.com/a.js",
    "//cdn.example.com/a.js",
    "x = a/b.ts",
  ])
    expect(filePathOf(words), words).toBeUndefined();
});

test("a link names a file by its path or its file address, never a web one", () => {
  expect(linkedFile("src/config.ts")).toEqual({ path: "src/config.ts" });
  expect(linkedFile("file:///Users/ada/My%20Notes/a.md")).toEqual({
    path: "/Users/ada/My Notes/a.md",
  });
  expect(linkedFile("file:///C:/work/a.ts")).toEqual({ path: "C:/work/a.ts" });
  expect(linkedFile("C:/work/a.ts")).toEqual({ path: "C:/work/a.ts" });
  expect(linkedFile("https://example.com/src/a.ts")).toBeUndefined();
  expect(linkedFile("%E0%A4%A")).toBeUndefined();
  expect(linkedFile("src/a.ts:42:7")).toEqual({ path: "src/a.ts", line: 42, column: 7 });
});

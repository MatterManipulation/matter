import { expect, test } from "vitest";
import { editPatches, patchPreview } from "../src/ui/conversation/edit-patches.ts";
import { fileTargets, targetPath } from "../src/ui/conversation/target-path.ts";

test("a new file's preview is entirely added, without unified patch framing", () => {
  const [patch] = editPatches(
    "Index: planets.md\n===\n--- planets.md\n+++ planets.md\n@@ -0,0 +1,3 @@\n+Mercury\n+\n+Venus\n",
  );
  if (!patch) throw new Error("No patch");
  expect(patch.path).toBe("planets.md");
  expect(
    patchPreview(patch).map(({ sign, ...row }) => [sign, "text" in row ? row.text : "gap"]),
  ).toEqual([
    ["+", "Mercury"],
    ["+", ""],
    ["+", "Venus"],
  ]);
});

test("an edit keeps removed and added lines, and the gap between its hunks", () => {
  const [patch] = editPatches(
    "--- notes.md\n+++ notes.md\n@@ -2,1 +2,1 @@\n-old\n+new\n@@ -7,1 +7,1 @@\n-was\n+now\n",
  );
  if (!patch) throw new Error("No patch");
  expect(patchPreview(patch)).toEqual([
    { at: 0, sign: "-", text: "old" },
    { at: 1, sign: "+", text: "new" },
    { at: 2, sign: "…", omitted: 4 },
    { at: 3, sign: "-", text: "was" },
    { at: 4, sign: "+", text: "now" },
  ]);
});

test("a truncated patch or non-patch remains raw rather than inventing an edit", () => {
  expect(editPatches("--- notes.md\n+++ notes.md\n@@ -0,0 +1,2 @@\n+Only one")).toEqual([]);
  expect(editPatches('{"path":"notes.md"}')).toEqual([]);
});

test.each([
  ["/work/docs/notes.md", "/work", "/work/docs/notes.md", "docs/notes.md"],
  ["/work-other/notes.md", "/work", "/work-other/notes.md", "/work-other/notes.md"],
  ["/work/../other/notes.md", "/work", "/work/../other/notes.md", "/work/../other/notes.md"],
  ["notes.md", "/work", "/work/notes.md", "notes.md"],
  ["/notes.md", "/", "/notes.md", "notes.md"],
  ["C:\\Work\\docs\\notes.md", "c:\\work", "C:\\Work\\docs\\notes.md", "docs\\notes.md"],
  ["D:\\Work\\notes.md", "C:\\Work", "D:\\Work\\notes.md", "D:\\Work\\notes.md"],
  ["C:/Work/docs/notes.md", "C:/Work", "C:/Work/docs/notes.md", "docs/notes.md"],
  ["C:/../notes.md", "C:/", "C:/../notes.md", "notes.md"],
  ["\\notes.md", "C:\\Work", "C:\\notes.md", "C:\\notes.md"],
  ["c:notes.md", "C:\\Work", "C:\\Work\\notes.md", "notes.md"],
  [
    "\\notes.md",
    "\\\\server\\share\\work",
    "\\\\server\\share\\notes.md",
    "\\\\server\\share\\notes.md",
  ],
  ["\\\\server\\share\\notes.md", "\\\\server\\share", "\\\\server\\share\\notes.md", "notes.md"],
] as const)("%s shortens only inside %s and retains its full path", (path, folder, full, short) => {
  expect(targetPath(path, folder)).toEqual({ full, short });
});

test("without a folder, a relative target is never joined to an absolute one", () => {
  // An approval may name a file twice; it never names fewer files than it covers.
  expect(fileTargets(["/work/planets.md", "planets.md", "./planets.md"], undefined)).toEqual([
    "/work/planets.md",
    "planets.md",
  ]);
  expect(
    fileTargets(["/work/earth/planets.md", "/work/mars/planets.md", "planets.md"], undefined),
  ).toEqual(["/work/earth/planets.md", "/work/mars/planets.md", "planets.md"]);
  expect(fileTargets(["/work/planets.md", "../planets.md"], undefined)).toEqual([
    "/work/planets.md",
    "../planets.md",
  ]);
});

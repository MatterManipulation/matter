import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { IMAGE_MAX_BYTES } from "../src/sdk/images.ts";
import { answerImagePath, readAnswerImage } from "../src/server/answer-images.ts";
import { tempFolder } from "./temp-folder.ts";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>');

test("an answer's local image is a file address, an absolute path, or a path in the conversation's folder", () => {
  expect(answerImagePath("/work/chart.png", undefined, "darwin")).toBe("/work/chart.png");
  expect(answerImagePath("file:///work/a%20b.png", undefined, "darwin")).toBe("/work/a b.png");
  expect(answerImagePath("out/chart.png", "/work", "darwin")).toBe("/work/out/chart.png");
  // Relative with no folder to read it from: nothing.
  expect(answerImagePath("out/chart.png", undefined, "darwin")).toBeUndefined();
  // A network share would hand it the person's credentials.
  expect(answerImagePath("\\\\server\\share\\a.png", undefined, "win32")).toBeUndefined();
  expect(answerImagePath("file://server/share/a.png", undefined, "win32")).toBeUndefined();
  expect(answerImagePath("C:\\work\\a.png", undefined, "win32")).toBe("C:\\work\\a.png");
});

test("only an image file is read, by what it is, not what it is called, and never past the cap", async () => {
  const folder = await tempFolder("answer-images");
  await mkdir(join(folder, "out"));
  await writeFile(join(folder, "out", "chart.png"), PNG);
  await writeFile(join(folder, "drawing.svg"), SVG);
  await writeFile(join(folder, "secret.png"), "TOKEN=abc");
  await writeFile(join(folder, "huge.png"), Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]));
  const read = (src: string) =>
    Effect.runPromise(readAnswerImage({ src, folder }, process.platform));
  expect(await read("out/chart.png")).toMatchObject({ type: "image/png" });
  expect((await read("out/chart.png"))?.bytes).toHaveLength(PNG.length);
  expect(await read(pathToFileURL(join(folder, "drawing.svg")).href)).toMatchObject({
    type: "image/svg+xml",
  });
  expect(await read("secret.png")).toBeUndefined();
  expect(await read("huge.png")).toBeUndefined();
  expect(await read("missing.png")).toBeUndefined();
  expect(await read("out")).toBeUndefined();
});

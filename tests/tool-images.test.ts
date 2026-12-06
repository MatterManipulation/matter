import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { keepToolImages, toolImagePath } from "../src/home/tool-images.ts";
import { IMAGE_MAX_BYTES, TOOL_IMAGES_PER_CALL } from "../src/sdk/images.ts";
import { readImageFile } from "../src/server/answer-images.ts";
import { tempFolder } from "./temp-folder.ts";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
const JPEG = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(16)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

test("a call's pictures are kept in the conversation's folder, each once, named by their bytes, and main reads them back", async () => {
  const folder = await tempFolder("tool-images");
  const viewed = join(folder, "viewed.jpg");
  await writeFile(viewed, JPEG);
  const said: string[] = [];
  const kept = await Effect.runPromise(
    keepToolImages(
      folder,
      [
        { base64: PNG.toString("base64"), made: true },
        { path: viewed },
        { base64: PNG.toString("base64") },
        { base64: SVG.toString("base64") },
        { base64: Buffer.from("TOKEN=abc").toString("base64") },
        { path: join(folder, "missing.png") },
      ],
      (text) => said.push(text),
    ),
  );
  // One the call made says so on its record.
  expect(kept).toEqual([
    { id: sha(PNG), type: "image/png", made: true },
    { id: sha(JPEG), type: "image/jpeg" },
  ]);
  expect((await readdir(join(folder, "images"))).sort()).toEqual(
    [`${sha(JPEG)}.jpg`, `${sha(PNG)}.png`].sort(),
  );
  // What was left out says why, an SVG among them: a call's picture is never markup.
  expect(said).toHaveLength(3);
  const [png] = kept;
  if (!png) throw new Error("no picture kept");
  expect(await readFile(toolImagePath(folder, png))).toEqual(PNG);
  expect(await Effect.runPromise(readImageFile(toolImagePath(folder, png)))).toMatchObject({
    type: "image/png",
  });
});

test("a call keeps no picture past the cap, none past the count, and none from a network share", async () => {
  const folder = await tempFolder("tool-images");
  const huge = join(folder, "huge.png");
  await writeFile(huge, Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]));
  const said: string[] = [];
  const log = (text: string) => said.push(text);
  expect(await Effect.runPromise(keepToolImages(folder, [{ path: huge }], log))).toEqual([]);
  expect(
    await Effect.runPromise(
      keepToolImages(
        folder,
        [{ base64: Buffer.concat([PNG, Buffer.alloc(IMAGE_MAX_BYTES)]).toString("base64") }],
        log,
      ),
    ),
  ).toEqual([]);
  expect(
    await Effect.runPromise(
      keepToolImages(folder, [{ path: "\\\\server\\share\\a.png" }], log, new Set(), "win32"),
    ),
  ).toEqual([]);
  const many = Array.from({ length: TOOL_IMAGES_PER_CALL + 2 }, (_, index) => ({
    base64: Buffer.concat([PNG, Buffer.from([index])]).toString("base64"),
  }));
  expect(await Effect.runPromise(keepToolImages(folder, many, log))).toHaveLength(
    TOOL_IMAGES_PER_CALL,
  );
  expect(said).toHaveLength(4);
});

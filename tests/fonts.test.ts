import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";
import { codeFamily, FONT_FAMILIES, resolveFont } from "../src/sdk/fonts.ts";

test("every file the catalogue names ships with Matter", () => {
  const missing = Object.values(FONT_FAMILIES)
    .flatMap((family) => family.files)
    .map(({ file }) => file)
    .filter((file) => !existsSync(resolve("src/renderer/assets/fonts", file)));
  expect(missing).toEqual([]);
});

test("a font the catalogue no longer has paints as the default and says so", () => {
  expect(resolveFont("gone")).toMatchObject({ font: { id: "instrument-sans" }, missing: true });
  expect(resolveFont("sora")).toMatchObject({ font: { id: "sora" }, missing: false });
});

test("code and data use a monospace font that pairs with the choice", () => {
  const code = (id: string) => codeFamily(resolveFont(id).font);
  expect(code("ibm-plex-mono")).toBe("ibm-plex-mono");
  expect(code("ibm-plex-sans")).toBe("ibm-plex-mono");
  expect(code("pixelify-titles")).toBe("space-mono");
  expect(code("inter")).toBe("jetbrains-mono");
});

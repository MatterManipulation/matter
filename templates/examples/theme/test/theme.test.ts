import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";

const colors = join(import.meta.dirname, "..", "themes", "dusk", "colors.toml");

test("Dusk names its mode, and every colour is a #rrggbb Matter reads", async () => {
  const lines = (await readFile(colors, "utf8"))
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const entries = lines.map((line) => {
    const [key, value] = line.split("=").map((part) => part.trim());
    return [key, value?.replace(/^"|"$/g, "")] as const;
  });
  expect(Object.fromEntries(entries).mode).toBe("dark");
  for (const [key, value] of entries.filter(([key]) => key !== "mode"))
    expect([key, value]).toEqual([key, expect.stringMatching(/^#[0-9a-f]{6}$/i)]);
});

// A quark's marketplace page, as an agent reads it, within the bound every
// tool's answer meets: its README cut where it would fill the context, its
// screenshots while they fit, and each cut said.

import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { contextBytes, jsonBytes } from "../src/quark-host/answer-size.ts";
import { pageContent } from "../src/quark-host/matter-tools/installs.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";

const png = (bytes: number) => `data:image/png;base64,${Buffer.alloc(bytes, 7).toString("base64")}`;

test("a long README and many large screenshots fit the answer, each cut said", async () => {
  const readme = `# Big\n\n${"word ".repeat(60_000)}`;
  const page = await Effect.runPromise(
    pageContent({ readme, screenshots: Array.from({ length: 8 }, () => png(2 * 1024 * 1024)) }),
  );
  expect(contextBytes(page)).toBeLessThanOrEqual(QUARK_LIMITS.agentResultBytes);
  expect(jsonBytes(page)).toBeLessThanOrEqual(QUARK_LIMITS.resultBytes);
  const [text, ...images] = page.content;
  expect(text?.type === "text" && text.text.startsWith("# Big")).toBe(true);
  expect(text?.type === "text" && text.text).toMatch(/The README goes on for \d+ KB more/);
  expect(text?.type === "text" && text.text).toMatch(/\d+ of its 8 screenshots aren't attached/);
  expect(images.length).toBeGreaterThan(0);
  expect(images.length).toBeLessThan(8);
});

test("a page that fits is sent as it is", async () => {
  const page = await Effect.runPromise(pageContent({ readme: "# Small", screenshots: [png(100)] }));
  expect(page.content).toEqual([
    { type: "text", text: "# Small" },
    expect.objectContaining({ type: "image", mimeType: "image/png" }),
  ]);
});

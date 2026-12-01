import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { GIT_REF_PATTERN, gitSourceInputSchema } from "../src/sdk/quark-installs.ts";

/** The pattern a ref was checked by before: the same strings, by a lookahead. */
const BEFORE = /^(?!-)[\w./-]+$/;
const CASES = [
  "",
  "-",
  "-main",
  "main",
  "feature-x",
  "v1.2.3",
  ".hidden",
  "release/2026.11",
  "/abs",
  "a b",
  "main ",
  "émile",
  "日本",
  "a_b",
  "a-",
  "--",
  "3f2a9c1",
];

test("a ref's pattern accepts and refuses exactly what it did, with no lookaround", () => {
  expect(CASES.map((ref) => [ref, GIT_REF_PATTERN.test(ref)])).toEqual(
    CASES.map((ref) => [ref, BEFORE.test(ref)]),
  );
  // Go's RE2, which Antigravity validates tool schemas with, has none of these.
  expect(GIT_REF_PATTERN.source).not.toMatch(/\(\?[=!<]|\\[1-9]/);
});

test("a Git source's ref is checked by that pattern", () => {
  const accepts = (ref: string) =>
    Schema.is(gitSourceInputSchema)({ url: "https://example.com/quark.git", ref });
  expect(accepts("main")).toBe(true);
  expect(accepts("-main")).toBe(false);
  expect(accepts("a b")).toBe(false);
});

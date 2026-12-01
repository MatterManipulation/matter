import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { matterHome } from "../src/home/home-path.ts";

const userHome = resolve("/tmp/matter-home-user");

test("a packaged app without MATTER_HOME opens ~/.matter", () => {
  expect(matterHome(true, {}, userHome)).toBe(join(userHome, ".matter"));
});

test("an unpackaged run without MATTER_HOME opens ~/.matter-dev", () => {
  expect(matterHome(false, {}, userHome)).toBe(join(userHome, ".matter-dev"));
});

test("an explicit MATTER_HOME overrides the default for both packaged and unpackaged runs", () => {
  const selected = join(userHome, "isolated");
  expect(matterHome(true, { MATTER_HOME: selected }, userHome)).toBe(selected);
  expect(matterHome(false, { MATTER_HOME: selected }, userHome)).toBe(selected);
});

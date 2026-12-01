import { posix, win32 } from "node:path";
import { expect, test } from "vitest";
import { servedFile, vendorPath } from "../src/contract/served-file.ts";

test("a file is served only from inside its folder", () => {
  expect(servedFile("/app", "/assets/logo.png", posix)).toBe("/app/assets/logo.png");
  expect(servedFile("/app", "/", posix)).toBe("/app/index.html");
  expect(servedFile("/app", "/../etc/passwd", posix)).toBeNull();
  expect(servedFile("/app", "/assets/../../x", posix)).toBeNull();
});

test("on Windows, a path to another drive or back out is refused", () => {
  expect(servedFile("C:\\app", "/assets/logo.png", win32)).toBe("C:\\app\\assets\\logo.png");
  expect(servedFile("C:\\app", "/D:/secrets.txt", win32)).toBeNull();
  expect(servedFile("C:\\app", "/D:\\secrets.txt", win32)).toBeNull();
  expect(servedFile("C:\\app", "/..\\x", win32)).toBeNull();
});

test("prefix import map URLs reach the vendor JavaScript on either platform", () => {
  const pathname = vendorPath("/vendor/effect/reactivity/Atom");
  expect(servedFile("/app", pathname, posix)).toBe("/app/vendor/effect/reactivity/Atom.js");
  expect(servedFile("C:\\app", pathname, win32)).toBe(
    "C:\\app\\vendor\\effect\\reactivity\\Atom.js",
  );
  expect(vendorPath("/vendor/@effect/atom-react/RegistryContext")).toBe(
    "/vendor/@effect/atom-react/RegistryContext.js",
  );
  expect(vendorPath("/vendor/effect/chunk.js")).toBe("/vendor/effect/chunk.js");
  expect(vendorPath("/assets/logo")).toBe("/assets/logo");
});

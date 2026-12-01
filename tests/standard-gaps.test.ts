// The one function Matter's page gives a web view at its floor that may lack
// it, against URL's own cases, tested as given, whatever this Node has natively.
import { expect, test, vi } from "vitest";
import { urlCanParse } from "../src/renderer/standard-gaps.ts";

test("URL.canParse: whether new URL would parse it, with or without a base", () => {
  expect(urlCanParse("https://example.org/a")).toBe(true);
  expect(urlCanParse("/a")).toBe(false);
  expect(urlCanParse("/a", "https://example.org")).toBe(true);
  expect(urlCanParse("/a", "not a base")).toBe(false);
  expect(urlCanParse("https://ex ample.org")).toBe(false);
  expect(urlCanParse("a", undefined)).toBe(false);
  expect(urlCanParse(new URL("https://example.org"))).toBe(true);
  expect(urlCanParse.length).toBe(1);
});

test("it is given where missing, as a built-in is, a native one left as it is; what the floor has natively is never given", async () => {
  const canParse = Object.getOwnPropertyDescriptor(URL, "canParse");
  // At the floor (Chrome 118, Safari 17.4) these are the web view's own.
  const native = {
    any: Object.getOwnPropertyDescriptor(AbortSignal, "any"),
    objectGroupBy: Object.getOwnPropertyDescriptor(Object, "groupBy"),
    mapGroupBy: Object.getOwnPropertyDescriptor(Map, "groupBy"),
  };
  Reflect.deleteProperty(URL, "canParse");
  Reflect.deleteProperty(AbortSignal, "any");
  Reflect.deleteProperty(Object, "groupBy");
  Reflect.deleteProperty(Map, "groupBy");
  try {
    vi.resetModules();
    const fresh = await import("../src/renderer/standard-gaps.ts");
    expect(Object.getOwnPropertyDescriptor(URL, "canParse")).toEqual({
      value: fresh.urlCanParse,
      writable: true,
      configurable: true,
      enumerable: false,
    });
    expect(["any" in AbortSignal, "groupBy" in Object, "groupBy" in Map]).toEqual([
      false,
      false,
      false,
    ]);
  } finally {
    if (canParse) Object.defineProperty(URL, "canParse", canParse);
    if (native.any) Object.defineProperty(AbortSignal, "any", native.any);
    if (native.objectGroupBy) Object.defineProperty(Object, "groupBy", native.objectGroupBy);
    if (native.mapGroupBy) Object.defineProperty(Map, "groupBy", native.mapGroupBy);
  }
});

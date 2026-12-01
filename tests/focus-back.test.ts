// @vitest-environment jsdom
import { expect, test } from "vitest";
import { focusBack } from "../src/ui/focus-back.ts";

test("focus goes back to a quark's page only through its window's title, and a focus that throws changes nothing", () => {
  const frame = document.createElement("div");
  frame.dataset.windowId = "quark:browser";
  const title = document.createElement("button");
  title.className = "floating-window-drag";
  const page = document.createElement("webview");
  page.tabIndex = 0;
  page.focus = () => {
    throw new TypeError("Cannot read properties of null (reading 'focus')");
  };
  frame.append(title, page);
  document.body.append(frame);
  focusBack(page);
  expect(document.activeElement).toBe(title);
  // An element that throws on its own, or has gone, leaves the focus be.
  const field = document.createElement("input");
  field.focus = () => {
    throw new Error("not now");
  };
  document.body.append(field);
  expect(() => focusBack(field)).not.toThrow();
  field.remove();
  focusBack(field);
  expect(document.activeElement).toBe(title);
  frame.remove();
});

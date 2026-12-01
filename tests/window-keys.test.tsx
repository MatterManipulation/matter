// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { useEscapeToClose } from "../src/ui/escape-stack.ts";
import { useWindowKeys } from "../src/ui/window-keys.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const container = document.createElement("div");
const root = createRoot(container);
afterEach(async () => {
  await act(async () => root.render(null));
});

const press = (key: string) =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));
  });

/** A view that hears its window's keys, and closes on Escape, as `name`. */
function View({ name, heard }: { name: string; heard: string[] }) {
  useWindowKeys((event) => heard.push(`${name} heard ${event.key}`));
  useEscapeToClose(() => heard.push(`${name} closed`));
  return null;
}

test("a key reaches the window's view as it was drawn last", async () => {
  const heard: string[] = [];
  await act(async () => root.render(<View name="first" heard={heard} />));
  await act(async () => root.render(<View name="second" heard={heard} />));
  await press("k");
  expect(heard).toEqual(["second heard k"]);
});

test("Escape closes the layer as it was drawn last", async () => {
  const heard: string[] = [];
  await act(async () => root.render(<View name="first" heard={heard} />));
  await act(async () => root.render(<View name="second" heard={heard} />));
  await press("Escape");
  expect(heard).toEqual(["second closed"]);
});

// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { useWhenShown } from "../src/renderer/settings/when-shown.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("what runs as Settings comes into view runs once, however often it draws", async () => {
  let ran = 0;
  // A new function on every render, as a parent's inline callback is.
  function Probe({ shown }: { shown: boolean }) {
    useWhenShown(shown, () => {
      ran += 1;
    });
    return null;
  }
  await act(async () => root.render(<Probe shown />));
  await act(async () => root.render(<Probe shown />));
  await act(async () => root.render(<Probe shown />));
  expect(ran).toBe(1);
  await act(async () => root.render(<Probe shown={false} />));
  expect(ran).toBe(1);
  await act(async () => root.render(<Probe shown />));
  expect(ran).toBe(2);
});

import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach } from "vitest";

/** The running test's element in the document, and the React root in it. */
export let container: HTMLDivElement;
export let root: { render(node: ReactNode): void; unmount(): void };
let rootIn: (element: HTMLElement) => typeof root;

/** A new root in the same element, as a page opened again: the old one unmounts. */
export async function newRoot() {
  await act(async () => root.unmount());
  root = rootIn(container);
}

/** Gives each test of the file a root of its own, unmounted and removed after
 * it. Called below the file's own hooks, their clean-up runs once the root has
 * unmounted; above them, they can use the root. */
export function rootPerTest(make: typeof rootIn = createRoot) {
  beforeEach(() => {
    rootIn = make;
    container = document.createElement("div");
    document.body.append(container);
    root = make(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
}

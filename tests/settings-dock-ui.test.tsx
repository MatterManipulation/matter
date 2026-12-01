// @vitest-environment jsdom
// Settings' one search: in the sidebar on a computer, and on a compact page in
// the window's dock, under its list and its pages alike.
import { dismissTop } from "@matter/ui/host";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { NO_CONNECTIONS } from "../src/renderer/connections.ts";
import { windowFrame } from "../src/renderer/WindowFrame.tsx";
import { started } from "../src/renderer/window-area.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
const size = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.assign(window, { innerWidth: size.width, innerHeight: size.height });
  vi.unstubAllGlobals();
});

const draw = async (width: number) => {
  Object.assign(window, { innerWidth: width, innerHeight: 780 });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(target: Element) {
        const box = { inlineSize: width, blockSize: 700 };
        this.heard(
          [{ target, borderBoxSize: [box], contentRect: { width } } as never],
          this as never,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  saveArea(started(["settings"]));
  const device = { ...deviceOf(desktopBridge(), undefined), inApp: false };
  await act(async () => root.render(<MatterApp device={device} held={NO_CONNECTIONS} />));
  await act(async () => {});
};
const fields = () => [
  ...container.querySelectorAll<HTMLInputElement>('input[aria-label="Search settings"]'),
];
const dock = () => container.querySelector('section[aria-label="Search settings"]');
const button = (name: string) =>
  [...container.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.getAttribute("aria-label") === name,
  );
const search = (words: string) =>
  act(async () => {
    const [field] = fields();
    field?.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, words);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
const heading = () => container.querySelector(".matter-sidebar-main h2")?.textContent;

test("on a computer the search is at the sidebar's head, as ever", async () => {
  await draw(1200);
  expect(fields()).toHaveLength(1);
  expect(fields()[0]?.closest(".matter-sidebar")).not.toBeNull();
  expect(dock()).toBeNull();
});

test("compact, it is the window's dock under the list and the page alike, and a pick shows its page with the list away and the keyboard let go", async () => {
  await draw(360);
  expect(fields()).toHaveLength(1);
  expect(dock()?.contains(fields()[0] ?? null)).toBe(true);
  expect(dock()?.closest(".matter-sidebar-layout, [inert]")).toBeNull();
  const list = () => container.querySelector(".matter-sidebar");
  await act(async () => button("Show sidebar")?.click());
  expect(list()?.hasAttribute("inert")).toBe(false);
  expect(dock()?.closest("[inert]")).toBeNull();
  await search("Glass");
  const option = container.querySelector<HTMLElement>('[role="option"]');
  expect(option?.textContent).toContain("Glass");
  await act(async () => option?.click());
  expect(list()?.hasAttribute("inert")).toBe(true);
  expect(heading()).toBe("Appearance");
  expect(document.activeElement).not.toBe(fields()[0]);
  // From a page, with the list away, the same.
  await search("Schedules");
  await act(async () =>
    container.querySelector<HTMLElement>('[role="option"][aria-label="Schedules Page"]')?.click(),
  );
  expect(heading()).toBe("Schedules");
  expect(fields()[0]?.value).toBe("");
  expect(document.activeElement).not.toBe(fields()[0]);
});

const hits = () => container.querySelectorAll('[role="option"]').length;
const list = () => container.querySelector(".matter-sidebar");
const back = async () => {
  let met: string | undefined;
  await act(async () => {
    met = dismissTop(windowFrame("settings") ?? null);
  });
  return met;
};
const pressEscape = () =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("Back puts away what the search found before anything else, the words kept, and a touch on it lists them again", async () => {
  await draw(360);
  await act(async () => button("Show sidebar")?.click());
  await search("glass");
  expect(hits()).toBeGreaterThan(0);
  // A phone's keyboard put away leaves the focus in the field.
  expect(await back()).toBe("closed");
  expect(hits()).toBe(0);
  expect(fields()[0]?.value).toBe("glass");
  expect(list()?.hasAttribute("inert")).toBe(false);
  await act(async () => fields()[0]?.click());
  expect(hits()).toBeGreaterThan(0);
  expect(await back()).toBe("closed");
  // Then its words, and then nothing is left over the list, the window's root.
  expect(await back()).toBe("closed");
  expect(fields()[0]?.value).toBe("");
  expect(await back()).toBe("none");
  expect(list()?.hasAttribute("inert")).toBe(false);
});

test("Escape in it empties it, then closes the list, then is nothing's of its own", async () => {
  await draw(360);
  await act(async () => button("Show sidebar")?.click());
  await search("glass");
  await pressEscape();
  expect(fields()[0]?.value).toBe("");
  expect(hits()).toBe(0);
  expect(list()?.hasAttribute("inert")).toBe(false);
  await pressEscape();
  expect(list()?.hasAttribute("inert")).toBe(true);
  // Shut, an Escape there moves nothing.
  fields()[0]?.focus();
  await pressEscape();
  expect(document.activeElement).toBe(fields()[0]);
});

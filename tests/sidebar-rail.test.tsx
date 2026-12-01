// @vitest-environment jsdom
import { SidebarLayout } from "@matter/ui";
import { type WindowFrame, WindowFrameContext } from "@matter/ui/host";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, assertType, beforeEach, expect, test, vi } from "vitest";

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
  vi.unstubAllGlobals();
});

/** A window whose sidebar the person has put away, or not. */
const frame = (collapsed: boolean): WindowFrame => ({
  active: true,
  inSight: true,
  sidebar: { collapsed, width: undefined, resize: () => {}, present: () => () => {} },
  endPanel: { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} },
  command: () => () => {},
  showActions: () => () => {},
  showAsk: () => () => {},
  dialogs: null,
});
const usable = (label: string) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === label && !button.closest("[inert]"),
  ) ?? null;

test("an end panel requires its accessible name in the quark's props", () => {
  type Props = ComponentProps<typeof SidebarLayout>;
  assertType<Props>({ sidebar: null, children: null });
  assertType<Props>({
    sidebar: null,
    children: null,
    endPanel: "Details",
    endPanelLabel: "Details",
  });
  // @ts-expect-error A supplied panel requires its accessible name.
  assertType<Props>({ sidebar: null, children: null, endPanel: "Details" });
});

test("a sidebar put away shows its rail, still usable, and none without one", async () => {
  const draw = (collapsed: boolean, rail?: boolean) =>
    act(async () =>
      root.render(
        <WindowFrameContext.Provider value={frame(collapsed)}>
          <SidebarLayout
            sidebar={<button type="button">g2 Galactica</button>}
            {...(rail ? { rail: <button type="button">g2</button> } : {})}
          >
            <p>Galactica's tunnels</p>
          </SidebarLayout>
        </WindowFrameContext.Provider>,
      ),
    );
  await draw(false, true);
  expect(usable("g2 Galactica")).not.toBeNull();
  expect(usable("g2")).toBeNull();
  await draw(true, true);
  expect(usable("g2")).not.toBeNull();
  expect(usable("g2 Galactica")).toBeNull();
  await draw(true);
  expect(usable("g2")).toBeNull();
  expect(usable("g2 Galactica")).toBeNull();
});

test("a narrow window covers the main controls and moves focus into the panel, then releases them", async () => {
  let room = 1000;
  const observations = new Map<Element, ResizeObserverCallback>();
  const measure = () => {
    for (const [target, callback] of observations) {
      callback(
        [
          {
            target,
            contentRect: new DOMRectReadOnly(0, 0, room, 400),
            borderBoxSize: [{ inlineSize: room, blockSize: 400 }],
            contentBoxSize: [{ inlineSize: room, blockSize: 400 }],
            devicePixelContentBoxSize: [],
          },
        ],
        observer,
      );
    }
  };
  const observer: ResizeObserver = {
    observe: () => {},
    disconnect: () => {},
    unobserve: () => {},
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        observations.set(target, this.callback);
        measure();
      }
      disconnect() {
        observations.clear();
      }
    },
  );
  const draw = (collapsed: boolean) =>
    act(async () =>
      root.render(
        <WindowFrameContext.Provider
          value={{ ...frame(false), endPanel: { ...frame(false).endPanel, collapsed } }}
        >
          <SidebarLayout
            sidebar={<button type="button">Pages</button>}
            endPanel={<input aria-label="Rating" />}
            endPanelLabel="Page controls"
          >
            <input aria-label="Story" />
          </SidebarLayout>
        </WindowFrameContext.Provider>,
      ),
    );
  await draw(false);
  const story = container.querySelector<HTMLInputElement>('[aria-label="Story"]');
  const panel = container.querySelector<HTMLElement>('[aria-label="Page controls"]');
  if (!story || !panel) throw new Error("The view is missing");
  story.focus();
  expect(story.closest("[inert]")).toBeNull();
  await act(async () => {
    room = 500;
    measure();
  });
  expect(story.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).toBe(panel);
  await draw(true);
  expect(story.closest("[inert]")).toBeNull();
  expect(panel.hidden).toBe(true);
  await draw(false);
  await act(async () => {
    room = 1000;
    measure();
  });
  expect(story.closest("[inert]")).toBeNull();
  expect(panel.hidden).toBe(false);
});

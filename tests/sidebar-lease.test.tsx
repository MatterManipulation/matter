// @vitest-environment jsdom
import { SidebarLayout } from "@matter/ui";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  // Every layout measures 330 px: too narrow for a sidebar beside its content.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly tell: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = { inlineSize: 330, blockSize: 600 };
        this.tell(
          [{ target, borderBoxSize: [size], contentRect: { width: 330 } } as never],
          this as never,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** What the window's frame asked of the window area. */
let asked: string[];
const actions: WindowActions = {
  change: () => void asked.push("change"),
  raise: () => {},
  focusEntered: () => {},
  minimize: () => {},
  toggleFocus: () => {},
  close: () => {},
  navigate: () => {},
  about: () => {},
  showOn: () => {},
  swap: { start() {}, move() {}, finish() {}, cancel() {}, keyDown() {} },
  showAsks: () => () => {},
};

/** A window whose page draws a second sidebar layout inside the first, as a
 * quark's settings page does inside Settings, while `inner`. */
const draw = (inner: boolean) =>
  act(async () =>
    root.render(
      <WindowContents.Provider
        value={() => (
          <SidebarLayout sidebar={<nav aria-label="Pages">Pages</nav>}>
            {inner && <SidebarLayout sidebar={<p>Sections</p>}>A page</SidebarLayout>}
          </SidebarLayout>
        )}
      >
        <ShownWindow
          compact={false}
          keys={{}}
          id="settings"
          title="Settings"
          tabs={["settings"]}
          titles={{ settings: { quark: "Settings" } }}
          active
          inSight
          band={100}
          tiled={false}
          zoomed={false}
          hidden={false}
          flashing={false}
          geometry={{ x: 0, y: 0, width: 330, height: 600 }}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={undefined}
          quark={undefined}
          actions={actions}
        />
      </WindowContents.Provider>,
    ),
  );
const toggle = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test("a narrow window's sidebar stays a drawer while one of two layouts in it leaves, and its toggle never writes the person's choice", async () => {
  asked = [];
  await draw(true);
  expect(toggle("Show sidebar")).not.toBeNull();
  await draw(false);
  expect(toggle("Show sidebar")).not.toBeNull();
  await act(async () => toggle("Show sidebar")?.click());
  expect(toggle("Hide sidebar")).not.toBeNull();
  expect(asked).toEqual([]);
});

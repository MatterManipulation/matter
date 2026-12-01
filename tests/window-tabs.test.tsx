// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const actions: WindowActions = {
  change: () => {},
  raise: () => {},
  focusEntered: () => {},
  minimize: () => {},
  toggleFocus: () => {},
  close: () => {},
  navigate: () => {},
  about: () => {},
  swap: { start() {}, move() {}, finish() {}, cancel() {}, keyDown() {} },
  showAsks: () => () => {},
};

test("each tab of a pane draws its window's icon beside its title, so cut titles still tell apart", async () => {
  // A grouped strip keeps its front tab in view as its size changes.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  onTestFinished(() => vi.unstubAllGlobals());
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <WindowContents.Provider value={() => null}>
        <ShownWindow
          compact={false}
          id="conversation"
          title="Matter"
          tabs={["conversation", "marketplace", "q-1"]}
          titles={{
            conversation: { quark: "Matter", icon: { kind: "matter", window: "conversation" } },
            marketplace: { quark: "Marketplace", icon: { kind: "matter", window: "marketplace" } },
            "q-1": { quark: "Terminal", place: "Home", icon: { kind: "quark", url: "term.svg" } },
          }}
          active
          inSight
          band={100}
          tiled
          zoomed={false}
          hidden={false}
          flashing={false}
          geometry={{ x: 0, y: 0, width: 360, height: 600 }}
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
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  expect(tabs.map((tab) => tab.textContent)).toEqual(["Matter", "Marketplace", "Terminal · Home"]);
  // Matter's own windows by their glyphs, a quark's by its own icon.
  const [matter, marketplace, terminal] = tabs;
  expect(matter?.querySelector("svg")?.innerHTML).not.toBe(
    marketplace?.querySelector("svg")?.innerHTML,
  );
  expect(
    terminal?.querySelector<HTMLElement>("[style]")?.style.getPropertyValue("--matter-quark-icon"),
  ).toBe('url("term.svg")');
});

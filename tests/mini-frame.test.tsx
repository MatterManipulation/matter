// @vitest-environment jsdom
import { act, type ReactNode, useContext, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { WindowFrameContext } from "../src/ui/frame.tsx";
import { WindowActions as TitleActs } from "../src/ui/window-actions.tsx";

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
  showOn: () => {},
  swap: { start() {}, move() {}, finish() {}, cancel() {}, keyDown() {} },
  showAsks: () => () => {},
};

/** One floating window of a quark's, drawn as the shell draws it, showing `body`. */
async function drawn(mini: boolean, buttonsFirst = false, body: ReactNode = null) {
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <WindowContents.Provider value={() => body}>
        <ShownWindow
          compact={false}
          buttonsFirst={buttonsFirst}
          keys={{}}
          id="quark:browser"
          title="Browser"
          tabs={["quark:browser"]}
          titles={{ "quark:browser": { quark: "Browser" } }}
          active
          inSight
          band={100}
          tiled={false}
          mini={mini}
          zoomed={false}
          hidden={false}
          flashing={false}
          geometry={{ x: 900, y: 600, width: 360, height: 240 }}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={undefined}
          quark="browser"
          actions={actions}
        />
      </WindowContents.Provider>,
    ),
  );
  const labels = (selector: string) =>
    [...container.querySelectorAll(selector)].map((button) => button.getAttribute("aria-label"));
  return {
    controls: labels(".floating-window-header button"),
    handles: labels(".floating-window-handle"),
  };
}

test("the small window has the controls it needs, move and close, and no more", async () => {
  const mini = await drawn(true);
  expect(mini.controls).toEqual(["Move Browser window", "Close Browser"]);
  // Its page's scrollbar runs down its right edge into its bottom-right
  // corner: no handle lies there, and it grows up and left, away from the
  // stage's corner it sits in.
  expect(mini.handles).toEqual(["Resize from top", "Resize from left", "Resize from top-left"]);
  const floating = await drawn(false);
  expect(floating.controls).toEqual([
    "Move Browser window",
    "About this quark",
    "Minimize Browser",
    "Focus Browser",
    "Close Browser",
  ]);
  expect(floating.handles).toContain("Resize from bottom-right");
});

test("off a Mac a window's own buttons lead its header, before its title, and help keeps the end", async () => {
  expect((await drawn(false, true)).controls).toEqual([
    "Close Browser",
    "Minimize Browser",
    "Focus Browser",
    "Move Browser window",
    "About this quark",
  ]);
  expect((await drawn(true, true)).controls).toEqual(["Close Browser", "Move Browser window"]);
});

/** A view with a right panel, as a `SidebarLayout` with one says so to its frame. */
function EndPanel() {
  const frame = useContext(WindowFrameContext);
  useLayoutEffect(() => frame?.endPanel.present(), [frame]);
  return null;
}

test("the quark's ? comes first at the end, then its view's acts with the right panel's toggle, then the window's own buttons", async () => {
  const body = (
    <>
      <TitleActs
        actions={[
          { label: "Thread details", icon: "squareMenu", onSelect: () => {} },
          { label: "Terminal", icon: "panelBottom", onSelect: () => {} },
        ]}
      />
      <EndPanel />
    </>
  );
  expect((await drawn(false, false, body)).controls).toEqual([
    "Move Browser window",
    "About this quark",
    "Thread details",
    "Terminal",
    "Hide right panel",
    "Minimize Browser",
    "Focus Browser",
    "Close Browser",
  ]);
  expect((await drawn(false, true, body)).controls).toEqual([
    "Close Browser",
    "Minimize Browser",
    "Focus Browser",
    "Move Browser window",
    "About this quark",
    "Thread details",
    "Terminal",
    "Hide right panel",
  ]);
});

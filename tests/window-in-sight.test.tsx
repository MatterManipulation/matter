// @vitest-environment jsdom
import { useWindowInSight } from "@matter/ui";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { started, type WindowArea, type WindowId } from "../src/renderer/window-area.ts";
import { windowView } from "../src/renderer/window-view.ts";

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

const open: ("settings" | "conversation")[] = ["settings", "conversation"];

/** What each window's view reads, by window. */
function Seen({ id }: { id: WindowId }) {
  return <output data-window={id}>{useWindowInSight() ? "seen" : "covered"}</output>;
}

/** The two windows floating where they first open, one over the other, as
 * the shell draws them with the person in `front`. */
const windows = (front: WindowId) => {
  const area: WindowArea = { ...started(open), active: front };
  const { frames } = windowView({
    area,
    open,
    minimized: [],
    layout: "floating",
    viewport: { width: 1600, height: 1000 },
    compact: false,
    row: { start: 0, end: 1600 },
    workspaceShows: true,
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });
  return (
    <WindowContents.Provider value={(id) => <Seen id={id} />}>
      {frames.map(({ id, rect, onScreen, inSight }) => (
        <ShownWindow
          compact={false}
          keys={{}}
          key={id}
          id={id}
          title={id}
          tabs={[id]}
          titles={{ [id]: { quark: id } }}
          active={front === id}
          inSight={inSight}
          band={100}
          tiled={false}
          zoomed={false}
          hidden={!onScreen}
          flashing={false}
          geometry={rect}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={undefined}
          quark={undefined}
          actions={actions}
        />
      ))}
    </WindowContents.Provider>
  );
};

/** A root of the test's own, gone as the test ends. */
const mounted = () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => act(async () => root.unmount()));
  return { container, root };
};

test("a view reads its window out of sight while a window in front covers it, and in sight once it is in front", async () => {
  const { container, root } = mounted();
  const seen = () =>
    Object.fromEntries(
      [...container.querySelectorAll<HTMLElement>("output")].map((each) => [
        each.dataset.window,
        each.textContent,
      ]),
    );
  await act(async () => root.render(windows("conversation")));
  expect(seen()).toEqual({ settings: "covered", conversation: "seen" });
  await act(async () => root.render(windows("settings")));
  expect(seen()).toEqual({ settings: "seen", conversation: "covered" });
});

test("a view outside Matter's window, as in a quark's own tests, is in sight", async () => {
  const { container, root } = mounted();
  await act(async () => root.render(<Seen id="settings" />));
  expect(container.textContent).toBe("seen");
});

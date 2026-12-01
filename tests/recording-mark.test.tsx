// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { ShownWindow, type WindowActions } from "../src/renderer/ShownWindow.tsx";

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

/** A quark's window as the shell draws it, recorded while `recording` is given. */
async function drawn(recording: (() => void) | undefined) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      <ShownWindow
        compact={false}
        keys={{}}
        id="quark:browser"
        title="Browser"
        tabs={["quark:browser"]}
        titles={{ "quark:browser": { quark: "Browser" } }}
        active
        inSight
        band={100}
        tiled={false}
        zoomed={false}
        hidden={false}
        flashing={false}
        recording={recording}
        geometry={{ x: 100, y: 60, width: 640, height: 480 }}
        sidebarCollapsed={false}
        sidebarWidth={undefined}
        endPanelCollapsed={false}
        endPanelWidth={undefined}
        back={undefined}
        quark="browser"
        actions={actions}
      />,
    ),
  );
  const header = container.querySelector(".floating-window-header");
  return {
    said: [...container.querySelectorAll("[role=status]")].map((each) => each.textContent),
    stop: [...(header?.querySelectorAll("button") ?? [])].find(
      (button) => button.getAttribute("aria-label") === "Stop recording Browser",
    ),
  };
}

test("a recorded window says so in its title row, with a Stop the keyboard reaches that stops it", async () => {
  let stopped = 0;
  const recorded = await drawn(() => stopped++);
  expect(recorded.said).toEqual(["Recording"]);
  expect(recorded.stop?.textContent).toBe("Stop");
  recorded.stop?.focus();
  expect(document.activeElement).toBe(recorded.stop);
  await act(async () => recorded.stop?.click());
  expect(stopped).toBe(1);
  const plain = await drawn(undefined);
  expect(plain.said).toEqual([]);
  expect(plain.stop).toBeUndefined();
});

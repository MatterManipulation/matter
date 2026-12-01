// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { useTitleRow } from "../src/renderer/use-title-row.ts";
import { MARK_SIZE } from "../src/sdk/appearance.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test.each([false, true])(
  "the Mac row follows native full screen, including a reload there (%s)",
  async (initial) => {
    // The page at 150%, whatever set it: the lights take less of its own pixels.
    vi.stubGlobal("outerWidth", window.innerWidth * 1.5);
    onTestFinished(() => void vi.unstubAllGlobals());
    let heard: ((state: DesktopBridge["windowState"]) => void) | undefined;
    const bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState"> = {
      platform: "darwin",
      inApp: true,
      windowState: { fullScreen: initial },
      onWindowState(listener) {
        heard = listener;
        return () => {
          heard = undefined;
        };
      },
    };
    function Row() {
      const row = useTitleRow({
        width: 360,
        bridge,
        inRow: true,
        size: MARK_SIZE.max,
        compact: false,
      });
      return <output aria-label="Row start">{row.room.left}</output>;
    }
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => {
      await act(async () => root.unmount());
      container.remove();
      document.documentElement.style.removeProperty("--mark-hang-left");
    });
    await act(async () => root.render(<Row />));
    const start = () => Number(container.querySelector("output")?.textContent);
    expect(start()).toBeCloseTo(initial ? 0 : 76 / 1.5);
    for (const fullScreen of [true, false, true, false]) {
      await act(async () => heard?.({ fullScreen }));
      expect(start()).toBeCloseTo(fullScreen ? 0 : 76 / 1.5);
    }
    await act(async () => root.unmount());
    expect(heard).toBeUndefined();
  },
);

test("a page in a browser on a Mac leaves its title row no room for the app window's buttons", async () => {
  const bridge: Pick<DesktopBridge, "platform" | "inApp" | "windowState" | "onWindowState"> = {
    platform: "darwin",
    inApp: false,
    windowState: { fullScreen: false },
    onWindowState: () => () => {},
  };
  function Row() {
    const row = useTitleRow({
      width: 360,
      bridge,
      inRow: true,
      size: MARK_SIZE.max,
      compact: false,
    });
    return <output aria-label="Row start">{row.room.left}</output>;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.documentElement.style.removeProperty("--mark-hang-left");
  });
  await act(async () => root.render(<Row />));
  expect(Number(container.querySelector("output")?.textContent)).toBe(0);
});

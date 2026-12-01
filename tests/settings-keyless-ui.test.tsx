// @vitest-environment jsdom
// General's Shortcuts where no keyboard is likely: left out where nothing
// hovers and the pointer is coarse, as Draw leaves out its Keyboard shortcuts.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SettingsPart } from "../src/renderer/settings/Setting.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** A device whose media queries answer `matches` for what it has. */
const device = (has: { hoverNone: boolean; coarse: boolean }) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query
      .split(" and ")
      .every((part) =>
        part === "(hover: none)"
          ? has.hoverNone
          : part === "(pointer: coarse)"
            ? has.coarse
            : false,
      ),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
afterEach(() => vi.unstubAllGlobals());

const drawn = async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <SettingsPart id="shortcuts">
        <p>Ctrl+K</p>
      </SettingsPart>,
    ),
  );
  const shown = container.querySelector('[aria-label="Shortcuts"]') !== null;
  await act(async () => root.unmount());
  return shown;
};

test("Shortcuts are left out where nothing hovers and the pointer is coarse, and shown with a keyboard or a mouse", async () => {
  device({ hoverNone: true, coarse: true });
  expect(await drawn()).toBe(false);
  // A tablet with its keyboard case: something hovers.
  device({ hoverNone: false, coarse: true });
  expect(await drawn()).toBe(true);
  device({ hoverNone: false, coarse: false });
  expect(await drawn()).toBe(true);
});

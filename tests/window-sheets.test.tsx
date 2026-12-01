// @vitest-environment jsdom
import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { WindowFrame, windowFrame } from "../src/renderer/WindowFrame.tsx";
import type { WindowId } from "../src/renderer/window-area.ts";
import { windowOutline } from "../src/sdk/window-outline.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};

const frame = (id: WindowId, title: string, band: number, children: ReactNode) => (
  <WindowFrame
    compact={false}
    key={id}
    id={id}
    title={title}
    tabs={[id]}
    titleOf={() => ({ quark: title })}
    keys={{}}
    active={band > 100}
    inSight
    band={band}
    tiled={false}
    zoomed={false}
    hidden={false}
    flashing={false}
    geometry={{ x: 10, y: 20, width: 400, height: 300 }}
    sidebarCollapsed={false}
    sidebarWidth={undefined}
    endPanelCollapsed={false}
    endPanelWidth={undefined}
    onGeometry={noop}
    onFocus={noop}
    onFocusEnter={noop}
    onFocusTab={noop}
    onMinimize={noop}
    onZoom={noop}
    onClose={noop}
    onCloseTab={noop}
    onSidebar={noop}
    onSidebarWidth={noop}
    onEndPanel={noop}
    onEndPanelWidth={noop}
    onAbout={noop}
    showAsks={() => noop}
    swap={{ start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop }}
  >
    {children}
  </WindowFrame>
);

test("a window's dialog and resize handles are drawn over its web pages, and the dialog still holds that window alone", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let open = true;
  const draw = () =>
    act(async () =>
      root.render(
        <>
          {frame(
            "settings",
            "Settings",
            103,
            <>
              <input aria-label="Under the dialog" />
              {open && (
                <ModalBackdrop
                  onClose={() => {
                    open = false;
                  }}
                >
                  <ModalPanel width="narrow" aria-label="A dialog">
                    <button type="button">In the dialog</button>
                  </ModalPanel>
                </ModalBackdrop>
              )}
            </>,
          )}
          {frame("marketplace", "Marketplace", 100, <input aria-label="Another window's" />)}
        </>,
      ),
    );
  try {
    await draw();
    const glass = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]');
    const dialog = container.querySelector<HTMLElement>('[role="dialog"][aria-label="A dialog"]');
    const handle = container.querySelector<HTMLElement>(
      '[data-window-id="settings"] [aria-label="Resize from bottom-right"]',
    );
    // A page stacks one above its window's glass: what covers it is drawn above that.
    const above = (element: HTMLElement | null) =>
      Number(element?.closest<HTMLElement>("[style*='z-index']")?.style.zIndex);
    expect(above(glass)).toBe(103);
    expect(above(dialog)).toBeGreaterThan(104);
    expect(above(handle)).toBeGreaterThan(104);
    expect(above(dialog)).toBeLessThan(106);
    // The dialog and the handles are the named window's, for a screen reader
    // and for an agent reading the window, though drawn beside its glass.
    const owned = (glass?.getAttribute("aria-owns") ?? "").split(" ");
    const over = dialog?.closest(".floating-window-over");
    expect(over?.id).toBeTruthy();
    expect(owned).toContain(over?.id);
    expect(windowOutline(windowFrame("settings") as Element)).toContain('button "In the dialog"');
    // The dialog is still the window's own: it takes the focus, keeps it from
    // what is under it, and leaves the other window alone.
    expect(dialog?.closest("[data-window-id]")?.getAttribute("data-window-id")).toBe("settings");
    expect(document.activeElement?.textContent).toBe("In the dialog");
    await act(async () =>
      container.querySelector<HTMLElement>('[aria-label="Under the dialog"]')?.focus(),
    );
    expect(document.activeElement?.textContent).toBe("In the dialog");
    const other = container.querySelector<HTMLElement>('[aria-label="Another window\'s"]');
    await act(async () => other?.focus());
    expect(document.activeElement).toBe(other);
    // Escape in the other window is not this dialog's; in its own, it closes it.
    await act(async () =>
      other?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(open).toBe(true);
    await act(async () =>
      dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

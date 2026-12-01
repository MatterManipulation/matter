// @vitest-environment jsdom
import { Tooltip } from "@matter/ui";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { tooltipPlace } from "../src/ui/Tooltip.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});
const tooltip = () => document.querySelector('[role="tooltip"]');
const button = (name: string) => {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
};
const point = (name: string, type: string) =>
  act(async () => {
    button(name).dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
  });
/** The pointer moving onto a control, as a real one does: its enter, then its move. */
const hover = async (name: string) => {
  await point(name, "pointerover");
  await point(name, "pointermove");
};
const advance = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

test("keyboard focus shows the control's name and keys, without a second accessible name; Escape removes it", async () => {
  const ref = createRef<HTMLButtonElement>();
  await act(async () =>
    root.render(
      <Tooltip label="Settings" shortcut={{ label: "Ctrl+,", keys: "Control+," }}>
        <button type="button" ref={ref} />
      </Tooltip>,
    ),
  );
  await act(async () => button("Settings").focus());
  expect(document.activeElement).toBe(ref.current);
  expect(tooltip()?.textContent).toBe("SettingsCtrl+,");
  expect(tooltip()?.getAttribute("aria-hidden")).toBe("true");
  expect(button("Settings").getAttribute("aria-keyshortcuts")).toBe("Control+,");
  await act(async () =>
    button("Settings").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(tooltip()).toBeNull();
  expect(document.activeElement).toBe(ref.current);
});

test("hover waits half a second; moving to a neighbour shows only its label immediately; scroll and press dismiss it", async () => {
  await act(async () =>
    root.render(
      <>
        <Tooltip label="Settings">
          <button type="button" />
        </Tooltip>
        <Tooltip label="Search">
          <button type="button" />
        </Tooltip>
      </>,
    ),
  );
  await hover("Settings");
  await advance(499);
  expect(tooltip()).toBeNull();
  await advance(1);
  expect(tooltip()?.textContent).toBe("Settings");
  await point("Settings", "pointerout");
  expect(tooltip()).toBeNull();
  await hover("Search");
  expect(tooltip()?.textContent).toBe("Search");
  expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
  await act(async () => document.dispatchEvent(new Event("scroll")));
  expect(tooltip()).toBeNull();
  await point("Search", "pointerout");
  await hover("Search");
  await point("Search", "pointerdown");
  await advance(500);
  expect(tooltip()).toBeNull();
});

test("a control the page moves under a still pointer opens nothing; the pointer moving on it does", async () => {
  await act(async () =>
    root.render(
      <>
        <Tooltip label="Settings">
          <button type="button" />
        </Tooltip>
        <Tooltip label="Search">
          <button type="button" />
        </Tooltip>
      </>,
    ),
  );
  // A layout shift: the browser says the pointer is over it, and nothing moved.
  await point("Settings", "pointerover");
  await advance(500);
  expect(tooltip()).toBeNull();
  await point("Settings", "pointermove");
  await advance(500);
  expect(tooltip()?.textContent).toBe("Settings");
  // Its neighbour shifted under the pointer just after: still nothing, not even at once.
  await point("Settings", "pointerout");
  await point("Search", "pointerover");
  await advance(500);
  expect(tooltip()).toBeNull();
});

test("a scroll elsewhere leaves the name showing; a scroll that moves its control takes it away", async () => {
  await act(async () =>
    root.render(
      <>
        <header data-testid="head">
          <Tooltip label="Clear the log">
            <button type="button" />
          </Tooltip>
        </header>
        <pre data-testid="log">streaming</pre>
      </>,
    ),
  );
  await hover("Clear the log");
  await advance(500);
  expect(tooltip()?.textContent).toBe("Clear the log");
  const log = container.querySelector('[data-testid="log"]');
  await act(async () => log?.dispatchEvent(new Event("scroll")));
  expect(tooltip()?.textContent).toBe("Clear the log");
  const head = container.querySelector('[data-testid="head"]');
  await act(async () => head?.dispatchEvent(new Event("scroll")));
  expect(tooltip()).toBeNull();
});

test("a control whose own menu is open shows no label, and one showing goes as the menu opens", async () => {
  const render = (expanded: boolean) =>
    act(async () =>
      root.render(
        <Tooltip label="Matter">
          <button type="button" aria-haspopup="menu" aria-expanded={expanded} />
        </Tooltip>,
      ),
    );
  await render(false);
  await act(async () => button("Matter").focus());
  expect(tooltip()?.textContent).toBe("Matter");
  await render(true);
  expect(tooltip()).toBeNull();
  await hover("Matter");
  await advance(500);
  expect(tooltip()).toBeNull();
});

test("a control one of many alike keeps its own fuller name under the short one shown", async () => {
  await act(async () =>
    root.render(
      <Tooltip label="Remove">
        <button type="button" aria-label="Remove notes.md" />
      </Tooltip>,
    ),
  );
  await act(async () => button("Remove notes.md").focus());
  expect(tooltip()?.textContent).toBe("Remove");
});

test("a tooltip opens on its side, takes the other where that has no room, and stays inside the window", () => {
  const window = { width: 400, height: 300 };
  const label = { width: 60, height: 20 };
  // A button on a vertical toolbar at the window's middle: 24px square.
  const button = { top: 140, left: 200, width: 24, height: 24 };
  expect(tooltipPlace(button, label, "bottom", window)).toEqual({ top: 170, left: 182 });
  expect(tooltipPlace(button, label, "top", window)).toEqual({ top: 114, left: 182 });
  expect(tooltipPlace(button, label, "left", window)).toEqual({ top: 142, left: 134 });
  expect(tooltipPlace(button, label, "right", window)).toEqual({ top: 142, left: 230 });
  // At the window's right edge, right has no room: left.
  const atEnd = { ...button, left: 370 };
  expect(tooltipPlace(atEnd, label, "right", window)).toEqual({ top: 142, left: 304 });
  // At its top, top has no room: under it, and kept off the window's edge.
  const atTop = { ...button, top: 4, left: 0 };
  expect(tooltipPlace(atTop, label, "top", window)).toEqual({ top: 34, left: 8 });
});

test("side reaches where the label is drawn", async () => {
  await act(async () =>
    root.render(
      <Tooltip label="Rotate" side="left">
        <button type="button" />
      </Tooltip>,
    ),
  );
  button("Rotate").getBoundingClientRect = () => new DOMRect(300, 100, 24, 24);
  await act(async () => button("Rotate").focus());
  // jsdom lays nothing out: the label is 0 by 0, to the button's left.
  const drawn = tooltip() as HTMLElement | null;
  expect(drawn?.style.left).toBe("294px");
  expect(drawn?.style.top).toBe("112px");
});

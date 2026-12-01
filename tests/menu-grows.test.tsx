// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { usePopoverMenu } from "../src/ui/menu.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

function Menu({ items }: { items: readonly string[] }) {
  const { open, setOpen, wrap, trigger } = usePopoverMenu();
  return (
    <span ref={wrap}>
      <button ref={trigger} type="button" onClick={() => setOpen(!open)}>
        Open in
      </button>
      {open && (
        <div role="menu" className="matter-menu">
          {items.map((item) => (
            <button key={item} type="button" role="menuitem">
              {item}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

test("a menu whose items arrive after it opened is placed again, at their height", async () => {
  // Layout stands in: a menu is 25px a row, under a button near the window's top.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const rows = this.getAttribute("role") === "menu" ? this.children.length : 1;
    const top = this.getAttribute("role") === "menu" ? 60 : 20;
    return {
      top,
      left: 20,
      right: 220,
      bottom: top + rows * 25,
      width: 200,
      height: rows * 25,
    } as DOMRect;
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  onTestFinished(() => {
    act(() => root.unmount());
    element.remove();
  });
  await act(async () => root.render(<Menu items={["Looking for apps…"]} />));
  await act(async () => element.querySelector("button")?.click());
  const menu = () => element.querySelector<HTMLElement>('[role="menu"]');
  expect(menu()?.style.maxHeight).toBe("25px");
  await act(async () =>
    root.render(<Menu items={["Editor", "File manager", "GitHub", "Terminal"]} />),
  );
  // The observer answers in a microtask.
  await act(async () => {});
  expect(menu()?.style.maxHeight).toBe("100px");
});

test("a fixed menu in a short window opens toward its button's roomier side, measured from its button", async () => {
  // A Settings window's half: its body from 74 to 455, the button at 300, a
  // 320px menu laid out under it. The window holds fixed boxes (its glass's
  // backdrop filter), so it is the menu's offsetParent, though the button
  // is where it opens.
  const frame = { top: 40, bottom: 456 };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const box = (top: number, bottom: number) =>
      ({ top, bottom, left: 20, right: 220, width: 200, height: bottom - top }) as DOMRect;
    if (this.getAttribute("role") === "menu") return box(331, 651);
    if (this.classList.contains("floating-window-body")) return box(74, 455);
    if (this.classList.contains("floating-window")) return box(frame.top, frame.bottom);
    return box(300, 327);
  });
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.closest(".floating-window");
  });
  const element = document.createElement("div");
  element.className = "floating-window";
  element.innerHTML = '<div class="floating-window-body"></div>';
  document.body.append(element);
  const root = createRoot(element.firstElementChild as HTMLElement);
  onTestFinished(() => {
    act(() => root.unmount());
    element.remove();
  });
  await act(async () =>
    root.render(<Menu items={["Instrument Sans", "Inter", "JetBrains Mono"]} />),
  );
  const menu = () => element.querySelector<HTMLElement>('[role="menu"]');
  // Its CSS lays it out fixed, by its button.
  const style = document.createElement("style");
  style.textContent = ".matter-menu { position: fixed; }";
  document.head.append(style);
  onTestFinished(() => style.remove());
  await act(async () => element.querySelector("button")?.click());
  // Above its button there is 300 - 4 - 74 - 8 = 214px; under it, 116px.
  expect(menu()?.dataset.side).toBe("above");
  expect(menu()?.style.maxHeight).toBe("214px");
});

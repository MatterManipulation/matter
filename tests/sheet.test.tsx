// @vitest-environment jsdom
import {
  ActionMenu,
  ConfirmModal,
  MenuField,
  ModalBackdrop,
  ModalPanel,
  Tooltip,
} from "@matter/ui";
import { act, type ReactNode, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { useActionMenu } from "../src/ui/action-menu.tsx";
import { useResting } from "../src/ui/conversation/use-resting.ts";
import { dismissTop } from "../src/ui/escape-core.ts";
import { type WindowFrame, WindowFrameContext } from "../src/ui/frame.tsx";
import { HandContext } from "../src/ui/hand.ts";
import { Sheet } from "../src/ui/sheet.tsx";
import { buttonIn, press, pressKey, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";

rootPerTest();

const touches: string[] = [];
const hand = {
  touched: (touch: string) => void touches.push(touch),
  sharing: { kind: "none" as const },
};
const panel = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };
let layer: HTMLElement;
let body: HTMLElement;

/** `children` in a window in the hand, or at the desk. */
function In({ inHand, children }: { inHand: boolean; children: ReactNode }) {
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    compact: inHand,
    hand: inHand,
    sidebar: panel,
    endPanel: panel,
    command: () => () => {},
    showActions: () => () => {},
    showAsk: () => () => {},
    dialogs: { body, layer },
  };
  return (
    <HandContext.Provider value={hand}>
      <WindowFrameContext.Provider value={frame}>{children}</WindowFrameContext.Provider>
    </HandContext.Provider>
  );
}
const draw = (children: ReactNode, inHand = true) =>
  act(async () => root.render(<In inHand={inHand}>{children}</In>));

beforeEach(() => {
  touches.length = 0;
  const place = document.createElement("div");
  place.dataset.windowId = "alpha";
  body = document.createElement("div");
  layer = document.createElement("div");
  place.append(body, layer);
  document.body.append(place);
  // Each sheet stands 300 px high on the page's foot.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  body.parentElement?.remove();
});

const sheets = () => [...layer.querySelectorAll<HTMLElement>(".matter-sheet")];
const done: string[] = [];
beforeEach(() => {
  done.length = 0;
});

function Row({ name = "Alpha" }: { name?: string }) {
  const menu = useActionMenu();
  const act = (label: string, more = {}) => ({
    label,
    onSelect: () => void done.push(label),
    ...more,
  });
  return (
    <li {...menu.target} className="row">
      <button type="button" className="thing">
        {name}
      </button>
      <input aria-label="Field" />
      <button {...menu.button} type="button" aria-label="More" />
      <ActionMenu
        menu={menu}
        label={`More for ${name}`}
        name={name}
        detail="harbor-web"
        groups={[
          [act("Delete", { danger: true }), act("Rename")],
          [act("Settle"), { kind: "submenu", label: "Snooze", groups: [[act("For an hour")]] }],
        ]}
      />
    </li>
  );
}
const rows = () =>
  [...layer.querySelectorAll('[role="menu"] .matter-action-label')].map((each) => each.textContent);

/** One finger's touch on `target`, `at` milliseconds on the page's clock. */
const finger = (type: string, target: Element, [x, y]: [number, number], at = 0) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "timeStamp", { value: at });
  const points = type === "touchend" || type === "touchcancel" ? [] : [{ clientX: x, clientY: y }];
  Object.defineProperty(event, "touches", { value: points });
  act(() => void target.dispatchEvent(event));
  return event;
};
/** A drag from `target` by each step of `ys`, `ms` apart, then let go. */
const drag = async (target: Element, ys: number[], ms: number) => {
  finger("touchstart", target, [50, 0], 0);
  ys.forEach((y, step) => void finger("touchmove", target, [50, y], (step + 1) * ms));
  finger("touchend", target, [50, 0], ys.length * ms);
  await act(async () => {});
};
const handle = () => sheets().at(-1)?.querySelector(".matter-sheet-handle") as Element;

test("the “…” opens a sheet in the hand, headed by the thing, and the menu as it was at the desk", async () => {
  await draw(<Row />, false);
  await press(buttonIn(container, "More"));
  expect(layer.querySelector(".matter-action-menu")).not.toBeNull();
  expect(sheets()).toEqual([]);
  expect(rows()).toEqual(["Delete", "Rename", "Settle", "Snooze"]);
  await pressKey("Escape");
  await draw(<Row />);
  await press(buttonIn(container, "More"));
  expect(layer.querySelector(".matter-action-menu")).toBeNull();
  const [sheet] = sheets();
  expect(sheet?.querySelector(".matter-sheet-name")?.textContent).toBe("Alpha");
  expect(sheet?.querySelector(".matter-sheet-detail")?.textContent).toBe("harbor-web");
  expect(sheet?.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("More for Alpha");
  // What removes something comes last.
  expect(rows()).toEqual(["Rename", "Settle", "Snooze", "Delete"]);
  await press(layer.querySelector('[role="menuitem"]'));
  expect(done).toEqual(["Rename"]);
  expect(sheets()).toEqual([]);
  expect(document.activeElement).toBe(buttonIn(container, "More"));
});

test("a submenu unfolds in the sheet, and Back folds it, then closes the sheet", async () => {
  await draw(<Row />);
  await press(buttonIn(container, "More"));
  await press([...layer.querySelectorAll(".matter-action")][2]);
  expect(sheets()).toHaveLength(1);
  expect(rows()).toEqual(["Rename", "Settle", "Snooze", "For an hour", "Delete"]);
  await act(async () => expect(dismissTop(body)).toBe("closed"));
  expect(rows()).toEqual(["Rename", "Settle", "Snooze", "Delete"]);
  await act(async () => expect(dismissTop(body)).toBe("closed"));
  expect(sheets()).toEqual([]);
});

test("a finger held on the thing opens its sheet with one touch, and that touch clicks nothing", async () => {
  vi.useFakeTimers();
  await draw(<Row />);
  const thing = container.querySelector(".thing") as Element;
  finger("touchstart", thing, [50, 50]);
  finger("touchmove", thing, [55, 55]);
  await act(async () => vi.advanceTimersByTime(440));
  expect(sheets()).toEqual([]);
  await act(async () => vi.advanceTimersByTime(20));
  expect(sheets()).toHaveLength(1);
  expect(touches).toEqual(["tap"]);
  // The browser's own long press after it opens nothing anew.
  const menu = layer.querySelector('[role="menu"]');
  const native = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
  await act(async () => void thing.dispatchEvent(native));
  expect(native.defaultPrevented).toBe(true);
  expect(layer.querySelector('[role="menu"]')).toBe(menu);
  expect(finger("touchend", thing, [55, 55]).defaultPrevented).toBe(true);
});

test("the finger that opened it by a hold of the quark's own lifts over it and presses nothing in it", async () => {
  await draw(<Row />);
  const at = { bubbles: true, cancelable: true, detail: 1 };
  const thing = container.querySelector(".thing");
  await act(async () => void thing?.dispatchEvent(new MouseEvent("contextmenu", at)));
  const scrim = () => layer.querySelector(".matter-sheet-scrim");
  await act(async () => void scrim()?.dispatchEvent(new MouseEvent("click", at)));
  expect(sheets()).toHaveLength(1);
  await act(async () => {
    scrim()?.dispatchEvent(new MouseEvent("pointerdown", at));
    scrim()?.dispatchEvent(new MouseEvent("click", at));
  });
  expect(sheets()).toEqual([]);
});

test("a scroll, a tap, a finger on a field and a finger at the desk open nothing", async () => {
  vi.useFakeTimers();
  await draw(<Row />);
  const thing = container.querySelector(".thing") as Element;
  finger("touchstart", thing, [50, 50]);
  finger("touchmove", thing, [50, 60]);
  await act(async () => vi.advanceTimersByTime(600));
  finger("touchend", thing, [50, 60]);
  finger("touchstart", thing, [50, 50]);
  expect(finger("touchend", thing, [50, 50]).defaultPrevented).toBe(false);
  finger("touchstart", container.querySelector("input") as Element, [50, 50]);
  await act(async () => vi.advanceTimersByTime(600));
  expect(sheets()).toEqual([]);
  await draw(<Row />, false);
  finger("touchstart", thing, [50, 50]);
  await act(async () => vi.advanceTimersByTime(600));
  expect(layer.querySelector('[role="menu"]')).toBeNull();
});

test("a finger held on a thing in another opens the inner one's sheet alone", async () => {
  vi.useFakeTimers();
  function Outer() {
    const menu = useActionMenu();
    return (
      <div {...menu.target}>
        <Row />
        <ActionMenu menu={menu} label="More for all" groups={[]} />
      </div>
    );
  }
  await draw(<Outer />);
  finger("touchstart", container.querySelector(".thing") as Element, [50, 50]);
  await act(async () => vi.advanceTimersByTime(500));
  expect(sheets()).toHaveLength(1);
  expect(layer.querySelector('[role="menu"]')?.getAttribute("aria-label")).toBe("More for Alpha");
});

test("dragged past a third of its height it closes; short of it, it returns; upward it resists", async () => {
  await draw(<Row />);
  await press(buttonIn(container, "More"));
  await drag(handle(), [1, 40, 90, 91, 91], 200);
  expect(sheets()).toHaveLength(1);
  expect(sheets()[0]?.style.transform).toBe("");
  // Under the finger, one to one from where it was taken.
  finger("touchstart", handle(), [50, 0], 0);
  finger("touchmove", handle(), [50, 4], 200);
  finger("touchmove", handle(), [50, 64], 400);
  expect(sheets()[0]?.style.transform).toBe("translate3d(0px, 60px, 0px)");
  finger("touchmove", handle(), [50, -96], 600);
  const up = Number(/, (-[\d.]+)px/.exec(sheets()[0]?.style.transform ?? "")?.[1]);
  expect(up).toBeLessThan(0);
  expect(up).toBeGreaterThan(-60);
  finger("touchend", handle(), [50, 0], 900);
  await drag(handle(), [1, 60, 105, 105, 105], 200);
  expect(sheets()).toEqual([]);
  expect(document.activeElement).toBe(buttonIn(container, "More"));
});

test("a flick closes it however short, and what it holds scrolls before the sheet moves", async () => {
  await draw(<Row />);
  await press(buttonIn(container, "More"));
  const inside = sheets()[0]?.querySelector(".matter-sheet-body") as HTMLElement;
  inside.style.overflowY = "auto";
  vi.spyOn(inside, "scrollHeight", "get").mockReturnValue(900);
  inside.scrollTop = 40;
  await drag(inside, [1, 30, 60], 16);
  expect(sheets()).toHaveLength(1);
  // At its top, a finger moving up scrolls it still.
  inside.scrollTop = 0;
  expect(finger("touchstart", inside, [50, 50]).defaultPrevented).toBe(false);
  expect(finger("touchmove", inside, [50, 30], 16).defaultPrevented).toBe(false);
  finger("touchend", inside, [50, 30], 32);
  await drag(inside, [1, 12, 24], 16);
  expect(sheets()).toEqual([]);
});

test("the keyboard resizing the page, a scroll and the window's blur leave a menu's sheet open", async () => {
  await draw(<Row />);
  await press(buttonIn(container, "More"));
  await act(async () => {
    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("blur"));
    document.dispatchEvent(new Event("scroll"));
  });
  expect(sheets()).toHaveLength(1);
  await press(layer.querySelector(".matter-sheet-scrim"));
  expect(sheets()).toEqual([]);
});

test("a confirm over a menu's sheet: Escape and Back close the top one alone, and the focus goes back", async () => {
  function Both() {
    const [asks, setAsks] = useState(false);
    return (
      <>
        <Row />
        <button type="button" onClick={() => setAsks(true)}>
          Ask
        </button>
        {asks && (
          <ConfirmModal
            title="Delete Alpha?"
            body="It is gone for good."
            confirmLabel="Delete"
            destructive
            onConfirm={() => {}}
            onCancel={() => setAsks(false)}
          />
        )}
      </>
    );
  }
  await draw(<Both />);
  for (const away of [
    () => pressKey("Escape"),
    () => act(async () => void dismissTop(body.parentElement)),
  ]) {
    buttonIn(container, "More")?.focus();
    await press(buttonIn(container, "More"));
    await press(buttonIn(container, "Ask"));
    const confirm = layer.querySelector(".matter-modal-content");
    expect(confirm?.querySelector(".matter-sheet-handle")).not.toBeNull();
    // Drawn after the menu, in the same layer: over it.
    expect(layer.lastElementChild?.contains(confirm)).toBe(true);
    await away();
    expect(layer.querySelector(".matter-modal-content")).toBeNull();
    expect(sheets()).toHaveLength(1);
    await away();
    expect(sheets()).toEqual([]);
    expect(document.activeElement).toBe(buttonIn(container, "More"));
  }
});

test("a dialog that may not close is held under the finger, and one that may goes with it", async () => {
  const closed = vi.fn();
  const dialog = (dismissible: boolean) => (
    <ModalBackdrop onClose={closed} dismissible={dismissible}>
      <ModalPanel as="form" width="medium" aria-label="Rename">
        <input aria-label="Name" />
      </ModalPanel>
    </ModalBackdrop>
  );
  await draw(dialog(false), false);
  expect(layer.querySelector(".matter-sheet-handle")).toBeNull();
  await draw(dialog(false));
  const grip = () => layer.querySelector(".matter-sheet-handle") as Element;
  await drag(grip(), [1, 200, 280], 16);
  expect(closed).not.toHaveBeenCalled();
  await draw(dialog(true));
  await drag(grip(), [1, 200, 280], 16);
  expect(closed).toHaveBeenCalledOnce();
});

const FONTS = Array.from({ length: 14 }, (_, at) => ({ value: `f${at}`, label: `Font ${at}` }));

test("a choice opens as a sheet named for it, its value ticked and focused; a long one has a search", async () => {
  const chosen: string[] = [];
  const shown: (string | undefined)[] = [];
  const field = (options: typeof FONTS) => (
    <MenuField
      label="Font"
      value="f3"
      options={options}
      onChange={(next) => void chosen.push(next)}
      onPreview={(value) => void shown.push(value)}
    />
  );
  const open = () => press(container.querySelector('[aria-haspopup="listbox"]'));
  await draw(field(FONTS), false);
  await open();
  expect(sheets()).toEqual([]);
  expect(container.querySelector('[role="listbox"]')).not.toBeNull();
  expect(container.querySelector('input[type="search"]')).toBeNull();
  await pressKey("Escape");
  await draw(field(FONTS.slice(0, 12)));
  await open();
  expect(sheets()[0]?.querySelector(".matter-sheet-name")?.textContent).toBe("Font");
  expect(layer.querySelector('input[type="search"]')).toBeNull();
  expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement?.textContent).toBe("Font 3");
  // Letters and arrows move in it as at the desk; closed with no pick it previews nothing.
  await pressKey("ArrowDown");
  expect(shown.at(-1)).toBe("f4");
  await pressKey("Escape");
  expect(shown.at(-1)).toBeUndefined();
  expect(sheets()).toEqual([]);
  expect(document.activeElement).toBe(container.querySelector('[aria-haspopup="listbox"]'));
  await draw(field(FONTS));
  await open();
  expect(document.activeElement?.textContent).toBe("Font 3");
  await typeInto(layer.querySelector('input[type="search"]'), "font 1");
  expect([...layer.querySelectorAll('[role="option"]')].map((each) => each.textContent)).toEqual([
    "Font 1",
    "Font 10",
    "Font 11",
    "Font 12",
    "Font 13",
  ]);
  await press([...layer.querySelectorAll('[role="option"]')][1]);
  expect(chosen).toEqual(["f10"]);
  expect(shown.at(-1)).toBeUndefined();
  expect(sheets()).toEqual([]);
});

test("a search in a sheet: Back empties it before the sheet closes, and Enter that ends a composition picks nothing", async () => {
  const chosen: string[] = [];
  await draw(
    <MenuField
      label="Font"
      value="f3"
      options={FONTS}
      onChange={(next) => void chosen.push(next)}
    />,
  );
  await press(container.querySelector('[aria-haspopup="listbox"]'));
  const search = () => layer.querySelector<HTMLInputElement>('input[type="search"]');
  await typeInto(search(), "font 1");
  const enter = (composing: KeyboardEventInit) =>
    act(async () => {
      const how = { key: "Enter", bubbles: true, cancelable: true, ...composing };
      search()?.dispatchEvent(new KeyboardEvent("keydown", how));
    });
  await enter({ isComposing: true });
  // Safari's, once the composition has ended.
  await enter({ keyCode: 229 });
  expect(chosen).toEqual([]);
  expect(sheets()).toHaveLength(1);
  // Back is asked of the window's body; its sheets are drawn beside that.
  await act(async () => expect(dismissTop(body)).toBe("closed"));
  expect(search()?.value).toBe("");
  await typeInto(search(), "font 1");
  await enter({});
  expect(chosen).toEqual(["f1"]);
  await press(container.querySelector('[aria-haspopup="listbox"]'));
  await act(async () => expect(dismissTop(body)).toBe("closed"));
  expect(sheets()).toEqual([]);
});

test("Tab goes round in a sheet, never to the page behind it", async () => {
  await draw(
    <>
      <button type="button">Send</button>
      <Sheet name="Add to the message" onClose={() => {}}>
        <fieldset tabIndex={-1}>
          <button type="button">Attach file</button>
          <button type="button">Schedule…</button>
        </fieldset>
      </Sheet>
    </>,
  );
  const [sheet] = sheets();
  const first = buttonIn(layer, "Attach file");
  const last = buttonIn(layer, "Schedule…");
  /** Whether the browser is left to move the focus itself. */
  const tab = async (shiftKey = false) => {
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => void document.activeElement?.dispatchEvent(event));
    return !event.defaultPrevented;
  };
  expect(document.activeElement).toBe(sheet);
  expect(await tab()).toBe(true);
  expect(await tab(true)).toBe(false);
  expect(document.activeElement).toBe(last);
  expect(await tab(true)).toBe(true);
  expect(await tab()).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(await tab()).toBe(true);
  expect(await tab(true)).toBe(false);
  expect(document.activeElement).toBe(last);
  // From a part that holds the focus and is no stop, as Usage's panel.
  first?.parentElement?.focus();
  expect(await tab()).toBe(true);
  expect(await tab(true)).toBe(false);
  expect(document.activeElement).toBe(last);
});

test("a drag on a sheet is no touch of the page its thing is in, such as a transcript it scrolls", async () => {
  const heard: string[] = [];
  const hear = (event: { type: string }) => void heard.push(event.type);
  await draw(
    <div onTouchStart={hear} onTouchMove={hear} onPointerDown={hear}>
      <Row />
    </div>,
  );
  await press(buttonIn(container, "More"));
  await drag(handle(), [1, 40, 60], 200);
  await act(
    async () => void handle().dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })),
  );
  expect(heard).toEqual([]);
});

test("the keyboard put away in a sheet leaves the message box it was opened from open", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("coarse"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const rests: boolean[] = [];
  const rest = { open: true, setOpen: (open: boolean) => void rests.push(open) };
  function Box({ adds }: { adds: boolean }) {
    const [box, setBox] = useState<HTMLElement | null>(null);
    const words = useRef<HTMLTextAreaElement>(null);
    useResting(rest, box, words);
    return (
      <div ref={setBox}>
        <textarea ref={words} />
        {adds && (
          <Sheet name="Add from a quark" onClose={() => {}}>
            <input aria-label="Search" />
          </Sheet>
        )}
      </div>
    );
  }
  const height = async (to: number) => {
    vi.stubGlobal("innerHeight", to);
    await act(async () => void window.dispatchEvent(new Event("resize")));
  };
  vi.spyOn(performance, "now").mockReturnValue(10_000);
  await draw(<Box adds />);
  await act(async () => layer.querySelector("input")?.focus());
  await height(464);
  await height(800);
  expect(rests).toEqual([]);
  await draw(<Box adds={false} />);
  await act(async () => container.querySelector("textarea")?.focus());
  await height(464);
  await height(800);
  expect(rests).toEqual([false]);
});

test("the head's arrow closes an opened message box and goes back at once; the system's Back only closes it", async () => {
  const rests: boolean[] = [];
  const rest = { open: true, setOpen: (open: boolean) => void rests.push(open) };
  function Box() {
    const [box, setBox] = useState<HTMLElement | null>(null);
    const words = useRef<HTMLTextAreaElement>(null);
    useResting(rest, box, words);
    return (
      <div ref={setBox}>
        <textarea ref={words} />
      </div>
    );
  }
  await draw(<Box />);
  await act(async () => container.querySelector("textarea")?.focus());
  // Nothing is left on top, so the same press goes back.
  await act(async () => expect(dismissTop(container, true)).toBe("none"));
  expect(rests).toEqual([false]);
  await act(async () => expect(dismissTop(container)).toBe("closed"));
  expect(rests).toEqual([false, false]);
});

test("a choice in a dialog over all of Matter keeps the focus in its own sheet", async () => {
  document.documentElement.dataset.hand = "";
  try {
    await act(async () =>
      root.render(
        <ModalBackdrop onClose={() => {}}>
          <ModalPanel width="narrow" aria-label="A question">
            <input aria-label="Note" />
            <MenuField label="Font" value="f3" options={FONTS} onChange={() => {}} />
          </ModalPanel>
        </ModalBackdrop>,
      ),
    );
    await press(document.querySelector('[aria-haspopup="listbox"]'));
    expect(document.activeElement?.textContent).toBe("Font 3");
    const search = document.querySelector<HTMLElement>('.matter-sheet input[type="search"]');
    await act(async () => search?.focus());
    expect(document.activeElement).toBe(search);
  } finally {
    delete document.documentElement.dataset.hand;
  }
});

/** An `Element.animate` that ends only when told, with what it was asked. */
function scriptedMotion(still: boolean) {
  const asked: { frames: Keyframe[]; on: Element; end(): void }[] = [];
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: still && query.includes("reduced-motion"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  Element.prototype.animate = function (frames) {
    let over = () => {};
    const motion = {
      cancel: () => {},
      finished: new Promise<void>((finish) => {
        over = finish;
      }),
      onfinish: undefined as (() => void) | undefined,
    };
    const end = () => {
      motion.onfinish?.();
      over();
    };
    asked.push({ frames: frames as Keyframe[], on: this, end });
    return motion as unknown as Animation;
  };
  return asked;
}
afterEach(() => void Reflect.deleteProperty(Element.prototype, "animate"));

test("a choice on a card over a dialog at work keeps the focus in its own sheet", async () => {
  document.documentElement.toggleAttribute("data-hand", true);
  onTestFinished(() => void document.documentElement.removeAttribute("data-hand"));
  await act(async () =>
    root.render(
      <>
        <ModalBackdrop onClose={() => {}} dismissible={false}>
          <ModalPanel width="narrow" aria-label="Saving">
            <button type="button">Wait</button>
          </ModalPanel>
        </ModalBackdrop>
        {createPortal(
          <section data-matter-overlay="">
            <MenuField
              label="Region"
              value="eu"
              options={[
                { value: "eu", label: "Europe" },
                { value: "us", label: "America" },
              ]}
              onChange={() => {}}
            />
          </section>,
          document.body,
        )}
      </>,
    ),
  );
  await press(document.querySelector('[data-matter-overlay] [aria-label="Region"]'));
  const sheet = document.querySelector(".matter-sheets");
  expect(sheet).not.toBeNull();
  expect(sheet?.contains(document.activeElement)).toBe(true);
});

test("it sinks as it closes, out of every reach, then is gone; with less motion it only fades", async () => {
  for (const still of [false, true]) {
    const asked = scriptedMotion(still);
    await draw(<Row />);
    await press(buttonIn(container, "More"));
    const moves = () => asked.some(({ frames }) => frames.some((each) => "transform" in each));
    expect(asked.length).toBeGreaterThan(0);
    expect(moves()).toBe(!still);
    for (const each of asked.splice(0)) each.end();
    await pressKey("Escape");
    const leaving = layer.querySelector<HTMLElement>(".matter-sheets");
    expect(leaving?.inert).toBe(true);
    expect(leaving?.hasAttribute("data-leaving")).toBe(true);
    expect(moves()).toBe(!still);
    for (const each of asked.splice(0)) each.end();
    await act(async () => {});
    expect(sheets()).toEqual([]);
  }
});

test("a tooltip opens on the keyboard's focus at the desk, and never in the hand", async () => {
  await draw(
    <Tooltip label="Star">
      <button type="button">Star</button>
    </Tooltip>,
  );
  const star = buttonIn(container, "Star") as HTMLElement;
  vi.spyOn(star, "matches").mockReturnValue(true);
  await act(async () => star.focus());
  expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
  await act(async () => star.blur());
  document.documentElement.dataset.hand = "";
  try {
    await act(async () => star.focus());
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  } finally {
    delete document.documentElement.dataset.hand;
  }
});

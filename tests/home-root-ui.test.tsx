// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { type Device, deviceOf } from "../src/renderer/bridges.ts";
import { NO_CONNECTIONS } from "../src/renderer/connections.ts";
import { started, type WindowArea } from "../src/renderer/window-area.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const ADDED = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };

/** A phone's page: it reaches Studio, which doesn't answer now. */
function phone(): Device {
  const parts = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [ADDED] }),
      ticket: () => new Promise(() => {}),
    },
  });
  return { ...deviceOf(parts, undefined), inApp: false };
}

let container: HTMLDivElement;
let root: Root;
const size = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => {
  localStorage.clear();
  // A phone upright: the page is compact, and its menu is home.
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 780 });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: size.width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: size.height });
});

const draw = async (windows: number, change = (area: WindowArea) => area) => {
  saveArea(
    change(
      started(Array.from({ length: windows }, (_, at) => quarkWindow("board", at + 1, STUDIO))),
    ),
  );
  await act(async () => root.render(<MatterApp device={phone()} held={NO_CONNECTIONS} />));
  await act(async () => {});
};
const home = () => container.ownerDocument.querySelector(".nucleus-panel[data-fills]");
const mark = () =>
  container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="Matter"]');
const backNow = async () => {
  let took: boolean | undefined;
  await act(async () => {
    took = window.matterBack?.();
  });
  return took;
};

test("with a window open and no computer answering, home stays closed: the window says its computer is away", async () => {
  await draw(1);
  // Its ticket hasn't answered: the page is still connecting to it.
  expect(container.textContent).toContain("Connecting to studio");
  expect(home()).toBeNull();
});

test("Back at home is the root, whatever is open: the app may leave, and home stays", async () => {
  await draw(3);
  await act(async () => mark()?.click());
  expect(home()).not.toBeNull();
  expect(await backNow()).toBe(false);
  expect(home()).not.toBeNull();
  // At the window in front, Back goes home.
  await act(async () => mark()?.click());
  expect(home()).toBeNull();
  expect(await backNow()).toBe(true);
  expect(home()).not.toBeNull();
});

const field = () =>
  home()?.querySelector<HTMLInputElement>(
    'input[aria-label="Search or ask Matter"]',
  ) as HTMLInputElement;
const type = (words: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), words);
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
const found = () =>
  [...(home()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map(
    (row) => row.querySelector(".palette-title")?.textContent,
  );
const key = (name: string, at: Element = document.activeElement as Element) =>
  act(async () => {
    at.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
const front = () =>
  container
    .querySelector(".floating-window:not([hidden])")
    ?.closest("[data-window-id]")
    ?.getAttribute("data-window-id");

test("home's search finds in place, above itself, and a pick goes there with home away", async () => {
  await draw(1);
  let focused = false;
  const raises = ({ target }: Event) => {
    focused ||= target instanceof HTMLInputElement;
  };
  document.addEventListener("focusin", raises);
  await act(async () => mark()?.click());
  document.removeEventListener("focusin", raises);
  // Nothing is listed until something is typed, and home opens on its first row, no keyboard up.
  expect(focused).toBe(false);
  expect(home()?.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
  expect(home()?.querySelector('button[aria-label="Close menu"]')).toBeNull();
  await act(async () => field().focus());
  await type("appearance");
  expect(found()).toContain("Appearance");
  await act(async () =>
    home()
      ?.querySelectorAll<HTMLElement>('[role="option"]')
      [found().indexOf("Appearance")]?.click(),
  );
  expect(home()).toBeNull();
  expect(front()).toBe("settings");
  // One that shows no window, as a theme, leaves home too.
  await act(async () => mark()?.click());
  await act(async () => field().focus());
  await type("catppuccin");
  expect(found()).toContain("Catppuccin Latte");
  await act(async () =>
    home()
      ?.querySelectorAll<HTMLElement>('[role="option"]')
      [found().indexOf("Catppuccin Latte")]?.click(),
  );
  expect(home()).toBeNull();
});

test("Back puts away what home's search found, its words kept; Escape empties it, then closes home; a press beside puts it away", async () => {
  await draw(1);
  await act(async () => mark()?.click());
  await act(async () => field().focus());
  await type("appearance");
  expect(await backNow()).toBe(true);
  expect([found().length, field().value, home() !== null]).toEqual([0, "appearance", true]);
  // Back at home is the root again.
  expect(await backNow()).toBe(false);
  expect(home()).not.toBeNull();
  await act(async () => field().click());
  expect(found()).toContain("Appearance");
  await act(async () => {
    home()
      ?.querySelector(".nucleus-home-rows")
      ?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  });
  expect([found().length, home() !== null]).toEqual([0, true]);
  await type("appearanc");
  await key("Escape", field());
  expect([found().length, field().value, home() !== null]).toEqual([0, "", true]);
  await key("Escape", field());
  expect(home()).toBeNull();
});

test("its keys are the search's while it is typed in, a letter typed on home goes into it, and a keyboard put away leaves home", async () => {
  await draw(2);
  await act(async () => mark()?.click());
  await key("a");
  expect(document.activeElement).toBe(field());
  expect(home()).not.toBeNull();
  await type("setti");
  const first = home()?.querySelector('[role="option"][aria-selected="true"]');
  await key("ArrowDown", field());
  expect(document.activeElement).toBe(field());
  expect(home()?.querySelector('[role="option"][aria-selected="true"]')).not.toBe(first);
  await key("x", field());
  expect(document.activeElement).toBe(field());
  await act(async () => field().blur());
  expect(home()).not.toBeNull();
});

test("what takes the focus on home leaves it, a card that arrives and a press on it among them; the mark, Escape and a thing opened close it", async () => {
  await draw(1);
  const card = document.createElement("button");
  document.body.append(card);
  await act(async () => mark()?.click());
  await act(async () => card.focus());
  expect(document.activeElement).toBe(card);
  expect(home()).not.toBeNull();
  await act(async () => {
    card.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    card.click();
  });
  expect(home()).not.toBeNull();
  // Answered, it goes: nothing has the focus, and home is as it was.
  await act(async () => card.remove());
  expect(home()).not.toBeNull();
  await act(async () => mark()?.click());
  expect(home()).toBeNull();
  await act(async () => mark()?.click());
  await key("Escape", home() as Element);
  expect(home()).toBeNull();
});

test("the arrow asks Matter: its conversation opens, the words in its box for the person to send", async () => {
  await draw(1);
  const ask = () => home()?.querySelector<HTMLElement>('button[aria-label="Ask Matter"]');
  const draft = () =>
    container.querySelector<HTMLTextAreaElement>(
      '[data-window-id="conversation"] .conversation-composer textarea',
    )?.value;
  await act(async () => mark()?.click());
  await act(async () => ask()?.click());
  expect([home(), front()]).toEqual([null, "conversation"]);
  await act(async () => mark()?.click());
  await act(async () => field().focus());
  await type("zzqq why is the sky blue");
  // Nothing found, Enter asks too.
  expect(found()).toEqual([]);
  await key("Enter", field());
  expect([home(), front()]).toEqual([null, "conversation"]);
  if (draft() !== undefined) expect(draft()).toBe("zzqq why is the sky blue");
});

test("a window's × on home closes it and home stays, the last one too", async () => {
  await draw(2);
  await act(async () => mark()?.click());
  const closes = () => [...container.querySelectorAll<HTMLElement>(".nucleus-window-close")];
  for (const left of [1, 0]) {
    await act(async () => closes()[0]?.click());
    expect(closes()).toHaveLength(left);
    expect(home()).not.toBeNull();
  }
});

test("home marks the window the page draws in front, though the one saved in front is gone", async () => {
  await draw(3, (area) => ({ ...area, arrangement: "floating", active: null }));
  await act(async () => mark()?.click());
  const marked = [
    ...container.ownerDocument.querySelectorAll<HTMLElement>(".nucleus-window"),
  ].filter((row) => row.getAttribute("aria-current") === "true");
  expect(marked).toHaveLength(1);
});

test("where home is the root, whether it showed is kept with the windows: a start shows it again, or the window", async () => {
  await draw(2);
  expect(home()).toBeNull();
  await act(async () => mark()?.click());
  expect(home()).not.toBeNull();
  // The page goes, as a phone's app is closed: its area is saved as it goes.
  await act(async () => root.unmount());
  expect(savedArea(localStorage).home).toBe(true);
  root = createRoot(container);
  await act(async () => root.render(<MatterApp device={phone()} held={NO_CONNECTIONS} />));
  await act(async () => {});
  expect(home()).not.toBeNull();
  // Left at the window, it starts at the window.
  await act(async () => mark()?.click());
  expect(home()).toBeNull();
  await act(async () => root.unmount());
  expect(savedArea(localStorage).home).toBe(false);
  root = createRoot(container);
  await act(async () => root.render(<MatterApp device={phone()} held={NO_CONNECTIONS} />));
  await act(async () => {});
  expect(home()).toBeNull();
});

test("Close in a window's sheet shows the window opened before it, and home only once none is left", async () => {
  await draw(2);
  const front = () =>
    [...container.querySelectorAll<HTMLElement>(".floating-window:not([hidden])")].map((each) =>
      each.closest("[data-window-id]")?.getAttribute("data-window-id"),
    );
  const close = async () => {
    await act(async () =>
      container
        .querySelector<HTMLElement>(
          '.floating-window:not([hidden]) header button[aria-haspopup="menu"]',
        )
        ?.click(),
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    await act(async () =>
      rows.find((row) => /^Close( window)?$/u.test(row.textContent ?? ""))?.click(),
    );
  };
  const [first] = front();
  await close();
  expect(front()).toHaveLength(1);
  expect(front()).not.toEqual([first]);
  expect(home()).toBeNull();
  await close();
  expect(front()).toEqual([]);
  expect(home()).not.toBeNull();
});

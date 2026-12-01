// @vitest-environment jsdom
// A compact page's head: the pill, and the sheet a press on it opens.
import { SidebarLayout, WindowActions as ViewActions, type WindowActionList } from "@matter/ui";
import { dismissTop } from "@matter/ui/host";
import { act, type ReactNode, useEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { windowFrame } from "../src/renderer/WindowFrame.tsx";
import type { WindowTitle } from "../src/renderer/window-places.ts";
import { drawnForFind, findOwner } from "../src/ui/conversation/find-owner.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let did: string[];
beforeEach(() => {
  did = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = { inlineSize: 360, blockSize: 700 };
        this.heard(
          [{ target, borderBoxSize: [size], contentRect: { width: 360 } } as never],
          this as never,
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const noop = () => {};
const acts: WindowActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: () => did.push("close"),
  navigate: (_, { view }) => did.push(`back to ${view}`),
  about: () => did.push("about"),
  showOn: (_, computer) => did.push(`on ${computer}`),
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};
const LIST: WindowActionList = [
  { label: "New note", icon: "add", onSelect: () => did.push("new") },
  {
    label: "Wrap lines",
    icon: "check",
    pressed: true,
    onSelect: () => did.push("wrap"),
  },
  {
    label: "Share",
    icon: "share",
    disabled: true,
    onSelect: () => did.push("share"),
  },
];

function Notes({ panel = false, list = false }: { panel?: boolean; list?: boolean }) {
  const page = <p>A note</p>;
  return (
    <>
      <ViewActions actions={LIST} />
      {list || panel ? (
        <SidebarLayout
          sidebar={<nav aria-label="Notes list">Groceries</nav>}
          endPanel={panel ? <p>Details</p> : null}
          endPanelLabel="Details"
        >
          {page}
        </SidebarLayout>
      ) : (
        page
      )}
    </>
  );
}

const draw = (
  children: ReactNode,
  more: {
    title?: WindowTitle;
    back?: { label: string; view: string };
    recording?: () => void;
    computers?: Parameters<typeof ShownWindow>[0]["computers"];
  } = {},
) =>
  act(async () =>
    root.render(
      <WindowContents.Provider value={() => children}>
        <ShownWindow
          compact
          keys={{}}
          id="quark:notes"
          title="Notes · Groceries for the week"
          tabs={["quark:notes"]}
          titles={{
            "quark:notes": more.title ?? { quark: "Notes", place: "Groceries for the week" },
          }}
          active
          inSight
          band={100}
          tiled
          zoomed={false}
          hidden={false}
          flashing={false}
          geometry={{ x: 0, y: 0, width: 360, height: 700 }}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={more.back as never}
          quark="notes"
          {...(more.recording ? { recording: more.recording } : {})}
          {...(more.computers ? { computers: more.computers } : {})}
          actions={acts}
        />
      </WindowContents.Provider>,
    ),
  );
const header = () => container.querySelector("header") as HTMLElement;
const heads = () =>
  [...header().querySelectorAll("button")].map((each) => each.getAttribute("aria-label"));
const pill = () =>
  header().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]') as HTMLButtonElement;
const sheet = () => document.querySelector<HTMLElement>('[role="menu"]');
const rows = () =>
  [...(sheet()?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])].map(
    (row) => row.querySelector(".matter-action-label")?.textContent,
  );
const row = (name: string) =>
  [...(sheet()?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])].find(
    (each) => each.querySelector(".matter-action-label")?.textContent === name,
  );
const press = (element: Element | null | undefined) =>
  act(async () => {
    element?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    (element as HTMLElement | undefined)?.click();
  });
const back = async () => {
  let met: string | undefined;
  await act(async () => {
    met = dismissTop(windowFrame("quark:notes") ?? null);
  });
  return met;
};

test("the pill says the thing the window shows, and holds nothing else where there is no list", async () => {
  await draw(<Notes />);
  expect(pill().textContent).toContain("Groceries for the week");
  expect(heads()).toEqual(["More for Notes · Groceries for the week"]);
  // With no place of its own, the window's quark is the thing.
  await draw(<Notes />, { title: { quark: "Notes" } });
  expect(pill().textContent).toContain("Notes");
});

test("a press opens the sheet: the name whole and its second line, the first action first, then what More and the panel's toggle held", async () => {
  await draw(<Notes list panel />, {
    title: {
      quark: "Notes",
      place: "Groceries for the week",
      computer: { name: "studio", icon: "server" },
    },
  });
  expect(header().querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("studio");
  await press(pill());
  expect(sheet()?.textContent).toContain("Groceries for the week");
  expect(sheet()?.textContent).toContain("Notes · studio");
  expect(rows()).toEqual([
    "New note",
    "Wrap lines",
    "Share",
    "Show right panel",
    "About this quark",
    "Close window",
  ]);
  expect(row("Wrap lines")?.getAttribute("aria-checked")).toBe("true");
  expect(row("Share")?.getAttribute("aria-disabled")).toBe("true");
  await press(row("Share"));
  expect(did).toEqual([]);
  await press(row("New note"));
  expect(did).toEqual(["new"]);
  expect(sheet()).toBeNull();
  for (const [name, done] of [
    ["About this quark", "about"],
    ["Close window", "close"],
  ] as const) {
    await press(pill());
    await press(row(name));
    expect(did.at(-1)).toBe(done);
  }
});

test("the list's glyph opens the list, and where a view has a parent Back's arrow has its place, the list in the sheet", async () => {
  await draw(<Notes list />);
  expect(heads()).toEqual(["Show sidebar", "More for Notes · Groceries for the week"]);
  await press(header().querySelector('[aria-label="Show sidebar"]'));
  expect(container.querySelector("nav")?.closest("[inert]")).toBeNull();
  expect(heads()[0]).toBe("Hide sidebar");
  // It is the window's root, which Back leaves for home: its own glyph puts it away.
  expect(await back()).toBe("none");
  await press(header().querySelector('[aria-label="Hide sidebar"]'));
  expect(container.querySelector("nav")?.closest("[inert]")).not.toBeNull();

  await draw(<Notes list />, { back: { label: "Back to Notes", view: "home" } });
  expect(heads()).toEqual(["Back to Notes", "More for Notes · Groceries for the week"]);
  await press(header().querySelector('[aria-label="Back to Notes"]'));
  expect(did).toEqual(["back to home"]);
  await press(pill());
  await press(row("Show sidebar"));
  expect(container.querySelector("nav")?.closest("[inert]")).toBeNull();
  // Back leaves the list for home; Escape puts it away, giving the focus to the
  // pill, its glyph gone.
  expect(await back()).toBe("none");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  expect(document.activeElement).toBe(pill());
});

test("the right panel opens from the sheet and goes back to the pill", async () => {
  await draw(<Notes panel />);
  await press(pill());
  await press(row("Show right panel"));
  const panel = () => container.querySelector<HTMLElement>('[aria-label="Details"]');
  expect(panel()?.hidden).toBe(false);
  await press(pill());
  expect(rows()).toContain("Hide right panel");
  await press(pill());
  expect(await back()).toBe("closed");
  expect(panel()?.hidden).toBe(true);
  expect(document.activeElement).toBe(pill());
});

test("the sheet is a layer of Back's one stack, takes the focus and gives it back", async () => {
  await draw(<Notes />);
  pill().focus();
  await press(pill());
  expect(sheet()?.contains(document.activeElement)).toBe(true);
  expect(await back()).toBe("closed");
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(pill());
  expect(await back()).toBe("none");
  // A tap beside it puts it away and does nothing else.
  await press(pill());
  await press(document.querySelector('[aria-label="Close menu"]'));
  expect(sheet()).toBeNull();
  // The arrows move among what can be chosen.
  await act(async () => pill().click());
  const key = (name: string) =>
    act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
      ),
    );
  await key("ArrowDown");
  await key("End");
  expect(document.activeElement).toBe(row("Close window"));
  await key("ArrowDown");
  expect(document.activeElement).toBe(row("New note"));
  await key("Tab");
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(pill());
});

test("the sheet stays as the page under it scrolls or the keyboard goes", async () => {
  await draw(<Notes />);
  await press(pill());
  await act(async () => {
    container.querySelector("p")?.dispatchEvent(new Event("scroll", { bubbles: false }));
    document.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
  });
  expect(sheet()).not.toBeNull();
});

function Conversation({ named }: { named: string }) {
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const at = area.current;
    return at ? drawnForFind(at, () => did.push(named)) : undefined;
  }, [named]);
  return <div ref={area}>An answer</div>;
}

test("Find stays in the open sheet as its window is drawn again, as a turned phone draws it, for the conversation drawn there then", async () => {
  const named = (place: string) => ({ title: { quark: "Notes", place } });
  await draw(<Conversation key="a" named="first" />, named("Groceries"));
  await press(pill());
  expect(rows()).toContain("Find in the conversation");
  await draw(<Conversation key="a" named="first" />, named("Groceries again"));
  expect(rows()).toContain("Find in the conversation");
  // Drawn anew under it, the row is the new one's; gone, there is none.
  await draw(<Conversation key="b" named="second" />, named("Groceries"));
  await draw(<Conversation key="b" named="second" />, named("Groceries again"));
  await press(row("Find in the conversation"));
  expect(did).toEqual(["second"]);
  await press(pill());
  await draw(<p>A note</p>, named("Groceries"));
  await draw(<p>A note</p>, named("Groceries again"));
  expect(rows()).not.toContain("Find in the conversation");
  // The key still finds none under an open sheet.
  await draw(<Conversation key="c" named="third" />, named("Groceries"));
  expect(findOwner(null)).toBeUndefined();
  expect(findOwner(null, document.body)).toBeUndefined();
});

test("Matter's conversation's computers are in the sheet, this one marked", async () => {
  await draw(<p>Hello</p>, {
    title: { quark: "Matter", computer: { name: "Mac", icon: "laptop" } },
    computers: {
      on: "mac",
      here: "studio",
      choices: [
        { id: "mac", name: "Mac" },
        { id: "studio", name: "Studio" },
      ],
    },
  });
  await press(pill());
  expect(rows()).toEqual(["Mac", "Studio", "About this quark", "Close window"]);
  expect(row("Mac")?.getAttribute("aria-checked")).toBe("true");
  expect(row("Studio")?.textContent).toContain("This computer");
  await press(row("Studio"));
  expect(did).toEqual(["on studio"]);
});

test("while an agent records the window, the pill says so with its Stop", async () => {
  await draw(<Notes />, { recording: () => did.push("stopped") });
  expect(header().querySelector('[role="status"]')?.textContent).toBe("Recording");
  await press(header().querySelector('[aria-label^="Stop recording"]'));
  expect(did).toEqual(["stopped"]);
});

test("a press outside the sheet closes it: the row's own control does what it says, and the scrim nothing", async () => {
  await draw(<Notes list />);
  await press(pill());
  await press(header().querySelector('[aria-label="Show sidebar"]'));
  expect(sheet()).toBeNull();
  // The list has the focus and, the window's root, stays for Back.
  const list = container.querySelector(".matter-sidebar");
  expect(list?.contains(document.activeElement)).toBe(true);
  expect(await back()).toBe("none");
  expect(list?.hasAttribute("inert")).toBe(false);

  await draw(<Notes list />, { back: { label: "Back to Notes", view: "home" } });
  await press(pill());
  await press(header().querySelector('[aria-label="Back to Notes"]'));
  expect(did).toEqual(["back to home"]);
  expect(sheet()).toBeNull();

  // The mark, outside the window; and the keyboard's way home, which takes the focus there.
  const mark = document.body.appendChild(document.createElement("button"));
  for (const goes of [() => press(mark), () => act(async () => mark.focus())]) {
    await press(pill());
    expect(sheet()).not.toBeNull();
    await goes();
    expect(sheet()).toBeNull();
    expect(document.activeElement).not.toBe(pill());
  }
  mark.remove();
  // A press in it, or on its pill again, is its own.
  await press(pill());
  await act(async () => sheet()?.dispatchEvent(new Event("pointerdown", { bubbles: true })));
  expect(sheet()).not.toBeNull();
  await press(pill());
  expect(sheet()).toBeNull();
});

test("a row's second line is read with it, and letters move to the row they start", async () => {
  await draw(<p>Hello</p>, {
    title: { quark: "Matter", computer: { name: "Mac", icon: "laptop" } },
    computers: {
      on: "mac",
      here: "studio",
      choices: [
        { id: "mac", name: "Mac" },
        { id: "studio", name: "Studio" },
      ],
    },
  });
  await press(pill());
  const described = (name: string) =>
    document.getElementById(row(name)?.getAttribute("aria-describedby") ?? "")?.textContent;
  expect(described("Studio")).toBe("This computer");
  expect(row("Mac")?.hasAttribute("aria-describedby")).toBe(false);
  const type = (letter: string) =>
    act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: letter, bubbles: true, cancelable: true }),
      ),
    );
  await type("s");
  expect(document.activeElement).toBe(row("Studio"));
  await type("p");
  expect(document.activeElement).toBe(row("Studio"));
});

test("while the sheet is open the page behind it is out of a screen reader's reach, the sheet comes next after the pill, and no two things in it are called alike", async () => {
  await draw(<Notes />);
  const hidden = () => container.querySelector("p")?.closest('[aria-hidden="true"]') ?? null;
  expect(hidden()).toBeNull();
  await press(pill());
  expect(hidden()).not.toBeNull();
  // Out of reach, never out of sight: a card it shows is still seen there.
  expect(container.querySelector("p")?.closest("[inert]")).toBeNull();
  const scrim = document.querySelector('[aria-label="Close menu"]') as Element;
  expect(
    (sheet()?.compareDocumentPosition(scrim) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(pill().compareDocumentPosition(sheet() as Element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(rows().filter((name) => name?.startsWith("Close"))).toEqual(["Close window"]);
  expect(await back()).toBe("closed");
  expect(hidden()).toBeNull();
});

test("a place is said with its quark: by name, and by its icon wherever the name gives way", async () => {
  await draw(<Notes list />, {
    title: { quark: "Terminal", place: "Home", icon: { kind: "quark", url: "terminal.svg" } },
  });
  expect(pill().querySelector(".window-pill-words")?.textContent).toBe("Terminal · Home");
  expect(pill().querySelector(".matter-quark-icon")).not.toBeNull();
  // One of no place says its name alone, the list's glyph before it.
  await draw(<Notes list />, {
    title: { quark: "Terminal", icon: { kind: "quark", url: "terminal.svg" } },
  });
  expect(pill().querySelector(".window-pill-words")?.textContent).toBe("Terminal");
  expect(pill().querySelector(".matter-quark-icon")).toBeNull();
});

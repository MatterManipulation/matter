// @vitest-environment jsdom

import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { WebPagesContext, type WebPagesHost } from "@matter/ui/host";
import { act, createRef, type ReactNode, useContext, useLayoutEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WEB_PAGES_NOWHERE } from "../src/renderer/on-the-computer.tsx";
import { WebPages } from "../src/renderer/WebPages.tsx";
import { webPages } from "../src/renderer/web-pages-engine.ts";
import type { WindowId } from "../src/renderer/window-area.ts";
import type { PagePress } from "../src/sdk/shortcuts.ts";
import { WebSurface, type WebSurfaceRef } from "../src/sdk/web-surface.tsx";
import { windowOutline } from "../src/sdk/window-outline.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** What a page's placement asks of a browser and jsdom lacks. Nothing has a
 * box in jsdom, so a page is never drawn over its slot there and nothing is
 * ever seen to move: placement is proved in Electron
 * (`web-surface-electron.test.ts`). */
function pageDom(): void {
  const observer = class {
    observe() {}
    disconnect() {}
  };
  vi.stubGlobal("ResizeObserver", observer);
  vi.stubGlobal("IntersectionObserver", observer);
  // Nothing is laid out here: drawn unless `hidden` says not.
  Element.prototype.checkVisibility = function () {
    return !this.closest("[hidden]");
  };
  document.getAnimations = () => [];
}

const HANDLE = "ab".repeat(16);
const OTHER = "cd".repeat(16);
const CODE = "quark:code" as WindowId;
const BROWSER = "quark:browser" as WindowId;

let container: HTMLDivElement;
let root: Root;
/** Draws `children` as the host's windows, in a layout it names. */
let draw: (children: ReactNode, layout?: string) => Promise<void>;
/** What Matter's page told main, and what its shell was asked. */
let taken: unknown[];
let reported: { handle: string; shown: boolean }[];
let entered: WindowId[];
let quiet: number;
let shortcuts: { press: PagePress; slot: HTMLElement }[];
let fromMain: {
  focusBack?: (handle: string) => void;
  shortcut?: (handle: string, press: PagePress) => void;
  recording?: (handle: string, recording: boolean) => void;
};

beforeEach(() => {
  pageDom();
  taken = [];
  reported = [];
  entered = [];
  quiet = 0;
  shortcuts = [];
  fromMain = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const web = {
    shortcuts: async () => {},
    shown: async (input: { handle: string; shown: boolean }) => void reported.push(input),
    take: async (input: unknown) => void taken.push(input),
    onShortcut: (listener: (handle: string, press: PagePress) => void) => {
      fromMain.shortcut = listener;
      return () => {};
    },
    onFocusBack: (listener: (handle: string) => void) => {
      fromMain.focusBack = listener;
      return () => {};
    },
    onRecording: (listener: (handle: string, recording: boolean) => void) => {
      fromMain.recording = listener;
      return () => {};
    },
  };
  const pages = webPages(web);
  draw = (children, layout = "") =>
    act(async () =>
      root.render(
        <WebPagesContext value={pages.host}>
          {children}
          <WebPages
            pages={pages}
            web={web}
            windows={[
              { id: CODE, title: "Code", band: 100 },
              { id: BROWSER, title: "Browser", band: 103 },
            ]}
            layout={layout}
            onFocusEnter={(id) => entered.push(id)}
            givingBack={(focus) => {
              quiet++;
              focus();
            }}
            shortcutKeys={[]}
            onShortcut={(press, slot) => shortcuts.push({ press, slot })}
          />
        </WebPagesContext>,
      ),
    );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const guests = () => [...document.querySelectorAll<HTMLElement>("webview")];
/** The page named `label`, as assistive technology finds it. */
const guest = (label: string) =>
  document.querySelector<HTMLElement>(`webview[title="${label}"]`) ?? undefined;
const attach = (page: HTMLElement | undefined) =>
  act(async () => void page?.dispatchEvent(new Event("did-attach")));
const button = (name: string) =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === name);
const windowOf = (id: WindowId, children: ReactNode) => (
  <div key={id} data-window-id={id}>
    {children}
  </div>
);

test("the place that asked last shows the one page, and Show here moves it without making another", async () => {
  const shown: Record<string, boolean[]> = { code: [], browser: [] };
  const both = (
    <>
      {windowOf(
        BROWSER,
        <WebSurface handle={HANDLE} label="Docs" onShown={(here) => shown.browser?.push(here)} />,
      )}
      {windowOf(
        CODE,
        <WebSurface handle={HANDLE} label="Docs" onShown={(here) => shown.code?.push(here)}>
          <span>Drawn over the page in Code</span>
        </WebSurface>,
      )}
    </>
  );
  await draw(both);
  const page = guest("Docs");
  expect(guests()).toEqual([page]);
  expect(shown).toEqual({ code: [true], browser: [false] });
  // Browser's place says where the page is, in the window's own title.
  expect(container.querySelector(`[data-window-id="${BROWSER}"]`)?.textContent).toBe(
    "Shown in CodeShow here",
  );
  expect(document.body.textContent).toContain("Drawn over the page in Code");
  await act(async () => button("Show here")?.click());
  expect(guests()).toEqual([page]);
  expect(shown).toEqual({ code: [true, false], browser: [false, true] });
  expect(container.querySelector(`[data-window-id="${CODE}"]`)?.textContent).toBe(
    "Shown in BrowserShow here",
  );
  expect(document.body.textContent).not.toContain("Drawn over the page in Code");
});

test("a page being recorded says so on itself, wherever it shows, and stops saying so when it ends", async () => {
  await draw(windowOf(CODE, <WebSurface handle={HANDLE} label="Docs" />));
  const status = () =>
    [...document.querySelectorAll('[role="status"]')].filter(
      (each) => !(each as HTMLElement).hidden,
    );
  expect(status()).toEqual([]);
  await act(async () => fromMain.recording?.(HANDLE, true));
  expect(status().map((each) => each.textContent)).toEqual(["Recording"]);
  // Moved to another window, the page still says so.
  await draw(
    <>
      {windowOf(CODE, <WebSurface handle={HANDLE} label="Docs" />)}
      {windowOf(BROWSER, <WebSurface handle={HANDLE} label="Docs" />)}
    </>,
  );
  expect(status().map((each) => each.textContent)).toEqual(["Recording"]);
  await act(async () => fromMain.recording?.(HANDLE, false));
  expect(status()).toEqual([]);
});

test("two places in one window say so", async () => {
  await draw(
    windowOf(
      CODE,
      <>
        <WebSurface handle={HANDLE} />
        <WebSurface handle={HANDLE} />
      </>,
    ),
  );
  expect(container.textContent).toBe("Shown elsewhere in this windowShow here");
});

test("when the place showing a page goes, the page goes back to the one that asked before", async () => {
  const shown: boolean[] = [];
  const places = (second: boolean) => (
    <>
      {windowOf(
        CODE,
        <WebSurface handle={HANDLE} label="Docs" onShown={(here) => shown.push(here)} />,
      )}
      {second && windowOf(BROWSER, <WebSurface handle={HANDLE} label="Docs" />)}
    </>
  );
  await draw(places(true));
  const page = guest("Docs");
  expect(shown).toEqual([false]);
  await draw(places(false));
  expect(shown).toEqual([false, true]);
  expect(guests()).toEqual([page]);
  expect(container.textContent).toBe("");
});

test("a page no place asks for lives on, and main hears of it once what changed together has", async () => {
  const place = (window: WindowId | null) =>
    window && windowOf(window, <WebSurface handle={HANDLE} label="Kept" />);
  await draw(place(CODE));
  const page = guest("Kept");
  await attach(page);
  expect(reported).toEqual([{ handle: HANDLE, shown: true }]);
  // Its place goes as another comes, in one commit: it was shown throughout.
  await draw(place(BROWSER));
  expect(reported).toEqual([{ handle: HANDLE, shown: true }]);
  await draw(place(null));
  expect(reported).toEqual([
    { handle: HANDLE, shown: true },
    { handle: HANDLE, shown: false },
  ]);
  expect(guests()).toEqual([page]);
  await draw(place(CODE));
  expect(guests()).toEqual([page]);
  expect(reported.at(-1)).toEqual({ handle: HANDLE, shown: true });
});

test("a page main gave no guest goes with its last place, so a later ask is a new one", async () => {
  const places = (count: number) =>
    windowOf(
      CODE,
      ["first", "second"]
        .slice(0, count)
        .map((key) => <WebSurface key={key} handle={HANDLE} label="Refused" />),
    );
  await draw(places(2));
  const refused = guest("Refused");
  await draw(places(1));
  expect(guests()).toEqual([refused]);
  await draw(places(0));
  expect(guests()).toEqual([]);
  await draw(places(1));
  expect(guests()).toHaveLength(1);
  expect(guest("Refused")).not.toBe(refused);
});

test("a page whose guest ended is gone from every place, and only a new place asks again", async () => {
  const shown: boolean[] = [];
  const place = (attempt: number) =>
    windowOf(
      CODE,
      <WebSurface
        key={attempt}
        handle={HANDLE}
        label="Crashed"
        onShown={(here) => shown.push(here)}
      />,
    );
  await draw(place(0));
  const ended = guest("Crashed");
  await attach(ended);
  await act(async () => void ended?.dispatchEvent(new Event("destroyed")));
  expect(shown).toEqual([true, false]);
  expect(guests()).toEqual([]);
  // Drawn again as it was, the place asks for nothing.
  await draw(place(0));
  expect(guests()).toEqual([]);
  await draw(place(1));
  expect(guest("Crashed")).not.toBe(ended);
  expect(shown.at(-1)).toBe(true);
});

test("a place that keeps its page out of sight doesn't show it, and never takes it from a place that shows it", async () => {
  const shown: boolean[] = [];
  const places = (front: boolean, outOfSight: boolean) => (
    <>
      {front &&
        windowOf(
          CODE,
          <WebSurface handle={HANDLE} label="Docs" onShown={(here) => shown.push(here)} />,
        )}
      {windowOf(
        BROWSER,
        <WebSurface handle={HANDLE} label="Docs" outOfSight={outOfSight}>
          <span>Over the page in Browser</span>
        </WebSurface>,
      )}
    </>
  );
  // Asked for after the place that shows it, and it stays where it shows.
  await draw(places(true, true));
  const page = guest("Docs");
  await attach(page);
  expect(shown).toEqual([true]);
  expect(container.textContent).toBe("");
  expect(page?.parentElement?.style.opacity).toBe("");
  // Alone, it holds the page: drawn, not seen, with no stop in Tab's order
  // and no keys.
  await draw(places(false, true));
  expect(guests()).toEqual([page]);
  expect(reported).toEqual([{ handle: HANDLE, shown: true }]);
  expect(page?.parentElement?.style.opacity).toBe("0");
  expect(page?.parentElement?.style.pointerEvents).toBe("none");
  expect(document.body.textContent).not.toContain("Over the page in Browser");
  expect(container.querySelector("[tabindex='0']")).toBeNull();
  const field = container.appendChild(document.createElement("input"));
  field.focus();
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(field);
  // No longer out of sight, the same place shows it.
  await draw(places(false, false));
  expect(page?.parentElement?.style.opacity).toBe("");
  expect(document.body.textContent).toContain("Over the page in Browser");
});

test("the person's press, wheel and key on a covered page reach main as theirs", async () => {
  await draw(
    <WebSurface handle={HANDLE} label="Page" cover={{ label: "An agent is working here" }} />,
  );
  const cover = document.querySelector('[aria-label="An agent is working here"]');
  await act(async () => {
    cover?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    cover?.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    cover?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "a" }));
  });
  expect(taken).toEqual([
    { handle: HANDLE, kind: "mouseDown" },
    { handle: HANDLE, kind: "mouseWheel" },
    { handle: HANDLE, kind: "keyDown" },
  ]);
  // Uncovered, there is nothing over the page to take them.
  await draw(<WebSurface handle={HANDLE} label="Page" />);
  expect(document.querySelector<HTMLElement>(".matter-web-page-cover")?.hidden).toBe(true);
});

test("the focus an uncovered page takes raises its window; a covered one gives it back where the person was, raising nothing", async () => {
  const places = (covered: boolean) => (
    <>
      {windowOf(BROWSER, <input aria-label="Address" />)}
      {windowOf(
        CODE,
        <WebSurface
          handle={HANDLE}
          label="Page"
          cover={covered ? { label: "An agent is working here" } : undefined}
        />,
      )}
    </>
  );
  await draw(places(true));
  const address = container.querySelector<HTMLInputElement>('[aria-label="Address"]');
  const page = guest("Page");
  await attach(page);
  address?.focus();
  // As Chromium focuses a page a command pressed in.
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(address);
  expect(entered).toEqual([]);
  expect(quiet).toBe(1);
  // Where Matter's page heard no focus event, main says so once the person types.
  await act(async () => fromMain.focusBack?.(HANDLE));
  expect(document.activeElement).toBe(address);
  expect(quiet).toBe(2);
  await draw(places(false));
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  expect(entered).toEqual([CODE]);
  await act(async () => fromMain.focusBack?.(HANDLE));
  expect(document.activeElement).toBe(page);
});

test("a covered page gives the focus back to another page the person was in", async () => {
  await draw(
    <>
      {windowOf(BROWSER, <WebSurface handle={OTHER} label="Theirs" />)}
      {windowOf(
        CODE,
        <WebSurface
          handle={HANDLE}
          label="Agent's"
          cover={{ label: "An agent is working here" }}
        />,
      )}
    </>,
  );
  const theirs = guest("Theirs");
  const agents = guest("Agent's");
  await attach(theirs);
  await attach(agents);
  await act(async () => theirs?.focus());
  expect(entered).toEqual([BROWSER]);
  await act(async () => agents?.focus());
  expect(document.activeElement).toBe(theirs);
  // Given back, their page's window isn't raised again as if they had pressed in it.
  await act(async () => void theirs?.dispatchEvent(new FocusEvent("focus")));
  expect(entered).toEqual([BROWSER]);
});

test("a page that holds the focus gives it up when its place covers it, puts it out of sight or goes, and when its window is put away", async () => {
  const place = (how: "plain" | "covered" | "outOfSight" | "gone" | "put away") =>
    how !== "gone" && (
      // Minimized, or behind another window's tab, a window is hidden with its places mounted.
      <div data-window-id={CODE} hidden={how === "put away"}>
        <WebSurface
          handle={HANDLE}
          label="Page"
          cover={how === "covered" ? { label: "An agent is working here" } : undefined}
          outOfSight={how === "outOfSight"}
        />
      </div>
    );
  await draw(place("plain"));
  const page = guest("Page");
  await attach(page);
  for (const how of ["covered", "outOfSight", "gone", "put away"] as const) {
    await draw(place("plain"));
    await act(async () => page?.focus());
    expect(document.activeElement).toBe(page);
    // The host's layout says which windows are drawn.
    await draw(place(how), how === "put away" ? "Code is minimized" : "");
    expect(document.activeElement, how).not.toBe(page);
  }
  // Put away, its window takes no focus through it either, and isn't brought back.
  entered = [];
  await act(async () => page?.focus());
  expect(document.activeElement).not.toBe(page);
  expect(entered).toEqual([]);
});

test("a page that goes back to an earlier place as its showing place goes takes the person's keys to no other window", async () => {
  const places = (second: boolean) => (
    <>
      {windowOf(CODE, <WebSurface handle={HANDLE} label="Page" />)}
      {second && windowOf(BROWSER, <WebSurface handle={HANDLE} label="Page" />)}
    </>
  );
  await draw(places(true));
  const page = guest("Page");
  await attach(page);
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  expect(entered).toEqual([BROWSER]);
  // Browser's place goes: the page shows in Code again, which the person isn't in.
  await draw(places(false));
  expect(document.activeElement).not.toBe(page);
  expect(entered).toEqual([BROWSER]);
});

test("a page under its window's dialog takes no focus, and a press on a cover is its window's", async () => {
  const here = createRef<WebSurfaceRef>();
  const place = (under: boolean, covered: boolean) => (
    <>
      <input aria-label="In the dialog" />
      {windowOf(
        CODE,
        // As a window's body is while one of its dialogs is open.
        <div inert={under}>
          <WebSurface
            handle={HANDLE}
            label="Page"
            ref={here}
            cover={covered ? { label: "An agent is working here" } : undefined}
          />
        </div>,
      )}
    </>
  );
  await draw(place(true, false));
  const page = guest("Page");
  await attach(page);
  const field = container.querySelector<HTMLInputElement>('[aria-label="In the dialog"]');
  field?.focus();
  await act(async () => here.current?.focus());
  expect(document.activeElement).toBe(field);
  // A command's press in the page beneath gives the focus straight back.
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(field);
  expect(entered).toEqual([]);
  // The person presses the cover of a page in a window behind: it comes forward.
  await draw(place(false, true));
  const cover = document.querySelector<HTMLElement>('[aria-label="An agent is working here"]');
  await act(async () => cover?.focus());
  expect(entered).toEqual([CODE]);
});

test("a page is out of reach while its place is, and gives the focus up as its place goes out of reach", async () => {
  // As a layout's main area is while a panel lies over it.
  const place = (covered: boolean) => (
    <>
      <input aria-label="Outside" />
      {windowOf(
        CODE,
        <div inert={covered}>
          <WebSurface handle={HANDLE} label="Page">
            <button type="button">Find</button>
          </WebSurface>
        </div>,
      )}
    </>
  );
  await draw(place(false));
  const page = guest("Page");
  await attach(page);
  container.querySelector<HTMLInputElement>('[aria-label="Outside"]')?.focus();
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  expect(page?.closest("[inert]")).toBeNull();
  await draw(place(true));
  // The pointer, the keys and a screen reader pass it by, with what its place draws over it.
  expect(page?.closest("[inert]")).not.toBeNull();
  const find = [...document.querySelectorAll("button")].find((each) => each.textContent === "Find");
  expect(find?.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).not.toBe(page);
  await draw(place(false));
  expect(page?.closest("[inert]")).toBeNull();
});

test("a page is in reach by the time its slot passes it the focus, in the commit that brings its place back", async () => {
  let reachedAsFocused: boolean | undefined;
  // As a drawer put away by a click does: the focus goes on to the page it covered.
  function FocusesPage({ when }: { when: boolean }) {
    useLayoutEffect(() => {
      if (!when) return;
      container.querySelector<HTMLElement>(".matter-web-surface")?.focus();
      reachedAsFocused = guest("Page")?.closest("[inert]") === null;
    }, [when]);
    return null;
  }
  const place = (covered: boolean) =>
    windowOf(
      CODE,
      <div inert={covered}>
        <WebSurface handle={HANDLE} label="Page" />
        <FocusesPage when={!covered} />
      </div>,
    );
  await draw(place(true));
  const page = guest("Page");
  await attach(page);
  expect(page?.closest("[inert]")).not.toBeNull();
  await draw(place(false));
  expect(reachedAsFocused).toBe(true);
  expect(document.activeElement).toBe(page);
});

test("a guest identified by window blur enters its window when its tag emitted no focus", async () => {
  await draw(windowOf(CODE, <WebSurface handle={HANDLE} label="Page" />));
  const page = guest("Page");
  await attach(page);
  // The browser's native boundary: active guest, with no tag focus event.
  const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(page ?? null);
  try {
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(entered).toEqual([CODE]);
    await act(async () => window.dispatchEvent(new Event("blur")));
    expect(entered).toEqual([CODE]);
  } finally {
    active.mockRestore();
  }
});

test("Matter says where the focus is in a window's own terms: the place showing the page it is in", async () => {
  let host: WebPagesHost | null = null;
  function Reads() {
    host = useContext(WebPagesContext);
    return null;
  }
  await draw(
    <>
      <Reads />
      <input aria-label="Outside" />
      {windowOf(
        CODE,
        <WebSurface handle={HANDLE} label="Page">
          <input aria-label="Find in page" />
        </WebSurface>,
      )}
    </>,
  );
  const page = guest("Page");
  await attach(page);
  const slot = container.querySelector<HTMLElement>(".matter-web-surface");
  const focused = () => (host as WebPagesHost | null)?.focused();
  container.querySelector<HTMLInputElement>('[aria-label="Outside"]')?.focus();
  expect(focused()).toBeUndefined();
  await act(async () => page?.focus());
  expect(focused()).toBe(slot);
  // What the place draws over its page is drawn outside the window too.
  await act(async () =>
    document.querySelector<HTMLInputElement>('[aria-label="Find in page"]')?.focus(),
  );
  expect(focused()).toBe(slot);
});

test("a page, and what its place draws over it, are its place's for a screen reader and for an agent reading the window", async () => {
  const places = (second: boolean) => (
    <>
      {windowOf(
        CODE,
        <>
          <button type="button">Back</button>
          <WebSurface handle={HANDLE} label="Page">
            <button type="button">Find</button>
          </WebSurface>
        </>,
      )}
      {second && windowOf(BROWSER, <WebSurface handle={HANDLE} label="Page" />)}
    </>
  );
  await draw(places(false));
  await attach(guest("Page"));
  const [first] = container.querySelectorAll<HTMLElement>(".matter-web-surface");
  const frame = guest("Page")?.parentElement;
  expect(frame?.id).toBeTruthy();
  expect(first?.getAttribute("aria-owns")).toBe(frame?.id);
  const outline = (id: WindowId) =>
    windowOutline(container.querySelector(`[data-window-id="${id}"]`) as Element);
  expect(outline(CODE).split("\n")).toEqual(['button "Back"', 'button "Find"']);
  // Only the place showing it owns it.
  await draw(places(true));
  const [left, showing] = container.querySelectorAll<HTMLElement>(".matter-web-surface");
  expect(left?.hasAttribute("aria-owns")).toBe(false);
  expect(showing?.getAttribute("aria-owns")).toBe(frame?.id);
  expect(outline(CODE)).not.toContain("Find");
});

test("a place under a hidden ancestor, as in a minimized window, is out of reach", async () => {
  const place = (hidden: boolean) =>
    windowOf(
      CODE,
      <div hidden={hidden}>
        <WebSurface handle={HANDLE} label="Page" />
      </div>,
    );
  await draw(place(false));
  const page = guest("Page");
  await attach(page);
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  await draw(place(true));
  expect(page?.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).not.toBe(page);
  await draw(place(false));
  expect(page?.closest("[inert]")).toBeNull();
});

test("a page no place shows gives the focus back", async () => {
  const place = (drawn: boolean) => (
    <>
      <input aria-label="Outside" />
      {drawn && <WebSurface handle={HANDLE} label="Parked" />}
    </>
  );
  await draw(place(true));
  const page = guest("Parked");
  await attach(page);
  await draw(place(false));
  const field = container.querySelector<HTMLInputElement>('[aria-label="Outside"]');
  field?.focus();
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(field);
  expect(entered).toEqual([]);
  // Shown nowhere, it is out of every reader's and pointer's reach.
  expect(page?.closest("[inert]")).not.toBeNull();
});

test("its slot is the page's stop in Tab's order, and Tab past either end of the page goes on beside the slot", async () => {
  await draw(
    windowOf(
      CODE,
      <>
        <input aria-label="Before" />
        <WebSurface handle={HANDLE} label="Page" />
        <button type="button">After</button>
      </>,
    ),
  );
  const page = guest("Page");
  await attach(page);
  const slot = container.querySelector<HTMLElement>("[tabindex='0']");
  expect(slot?.contains(container.querySelector('[aria-label="Before"]'))).toBe(false);
  // Tab from Before lands on the slot, which passes the focus into the page.
  await act(async () => slot?.focus());
  expect(document.activeElement).toBe(page);
  // Chromium moves on from the guest's last stop to the next stop after it.
  const edges = [...(page?.parentElement?.querySelectorAll("span") ?? [])];
  const [before, after] = [edges.at(0), edges.at(-1)];
  expect([before?.tabIndex, after?.tabIndex]).toEqual([0, 0]);
  await act(async () => after?.focus());
  expect(document.activeElement).toBe(button("After"));
  // Out of the page, its edges are no stops of their own.
  expect([before?.tabIndex, after?.tabIndex]).toEqual([-1, -1]);
  await act(async () => page?.focus());
  await act(async () => before?.focus());
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Before"]'));
});

test("what a place draws over its page comes after the page in Tab's order, and before it going back", async () => {
  await draw(
    windowOf(
      CODE,
      <>
        <input aria-label="Before" />
        <WebSurface handle={HANDLE} label="Page">
          <button type="button">Find</button>
        </WebSurface>
        <button type="button">After</button>
      </>,
    ),
  );
  const page = guest("Page");
  await attach(page);
  const slot = container.querySelector<HTMLElement>("[tabindex='0']");
  const find = [...document.querySelectorAll("button")].find((each) => each.textContent === "Find");
  // Between the guest and what is drawn over it, as Chromium reaches it from either side.
  const between = page?.parentElement?.querySelectorAll<HTMLElement>("span")[1];
  // Forward: the slot passes the focus to the page, and Tab out of the page's end goes on to Find.
  await act(async () => container.querySelector<HTMLElement>('[aria-label="Before"]')?.focus());
  await act(async () => slot?.focus());
  expect(document.activeElement).toBe(page);
  await act(async () => between?.focus());
  expect(document.activeElement).toBe(find);
  // Back from Find: into the page.
  await act(async () => between?.focus());
  expect(document.activeElement).toBe(page);
  // Back from After: Find first.
  await act(async () => button("After")?.focus());
  await act(async () => slot?.focus());
  expect(document.activeElement).toBe(find);
});

test("Tab goes past a control that can't take the focus, and a page with no guest yet is no stop", async () => {
  await draw(
    windowOf(
      CODE,
      <>
        <WebSurface handle={HANDLE} label="Page" />
        <fieldset disabled>
          <button type="button">Can't be pressed</button>
        </fieldset>
        <button type="button">After</button>
      </>,
    ),
  );
  const page = guest("Page");
  // Still attaching: Tab would be stranded on a slot with nothing to pass the focus to.
  expect(container.querySelector("[tabindex='0']")).toBeNull();
  await attach(page);
  await act(async () => container.querySelector<HTMLElement>("[tabindex='0']")?.focus());
  expect(document.activeElement).toBe(page);
  const after = [...(page?.parentElement?.querySelectorAll("span") ?? [])].at(-1);
  await act(async () => after?.focus());
  expect(document.activeElement).toBe(button("After"));
});

test("a place gives its page the person's keys only while it shows it uncovered, once it has a guest", async () => {
  const here = createRef<WebSurfaceRef>();
  const away = createRef<WebSurfaceRef>();
  const places = (covered: boolean) => (
    <>
      <input aria-label="Field" />
      <WebSurface handle={HANDLE} ref={away} />
      <WebSurface
        handle={HANDLE}
        label="Page"
        ref={here}
        cover={covered ? { label: "Covered" } : undefined}
      />
    </>
  );
  await draw(places(false));
  const field = container.querySelector<HTMLInputElement>('[aria-label="Field"]');
  const page = guest("Page");
  field?.focus();
  // Still attaching: a guest that isn't there can't take the focus.
  await act(async () => here.current?.focus());
  expect(document.activeElement).toBe(field);
  await attach(page);
  await act(async () => away.current?.focus());
  expect(document.activeElement).toBe(field);
  await draw(places(true));
  await act(async () => here.current?.focus());
  expect(document.activeElement).toBe(field);
  await draw(places(false));
  await act(async () => here.current?.focus());
  expect(document.activeElement).toBe(page);
});

test("one of Matter's shortcuts pressed in a page runs where that page shows", async () => {
  await draw(
    <>
      {windowOf(BROWSER, <WebSurface handle={HANDLE} />)}
      {windowOf(CODE, <WebSurface handle={HANDLE} />)}
    </>,
  );
  const press = {
    key: "k",
    code: "KeyK",
    metaKey: false,
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
  };
  await act(async () => fromMain.shortcut?.(HANDLE, press));
  expect(shortcuts).toHaveLength(1);
  expect(shortcuts[0]?.press).toEqual(press);
  expect(shortcuts[0]?.slot.closest("[data-window-id]")?.getAttribute("data-window-id")).toBe(CODE);
  // A page no place shows runs none.
  await act(async () => fromMain.shortcut?.(OTHER, press));
  expect(shortcuts).toHaveLength(1);
});

/** The engine alone, listening in `home`, with a page asked for at a place
 * under `area`, its guest attached. */
function bare(inert = false) {
  const home = document.body.appendChild(document.createElement("div"));
  const area = document.body.appendChild(document.createElement("div"));
  area.toggleAttribute("inert", inert);
  const slot = area.appendChild(document.createElement("div"));
  const engine = webPages({
    shown: async () => {},
    take: async () => {},
    onShortcut: () => () => {},
    onFocusBack: () => () => {},
    onRecording: () => () => {},
  } as never);
  const shell = {
    focusEntered: () => {},
    givingBack: (focus: () => void) => focus(),
    shortcut: () => {},
  };
  let stop = engine.listen(home, shell);
  engine.host.ask(HANDLE, slot, {}, () => {});
  const page = home.querySelector<HTMLElement>("webview");
  page?.dispatchEvent(new Event("did-attach"));
  const listenAgain = () => {
    stop();
    stop = engine.listen(home, shell);
  };
  return { area, slot, page, listenAgain, stop: () => stop() };
}
/** What changed together has settled. */
const settled = () => act(async () => {});

test("a place moved under an inert ancestor, or out of one, takes its page out of reach and back, though no attribute changed", async () => {
  const { slot, page, stop } = bare();
  const inert = document.body.appendChild(document.createElement("div"));
  inert.toggleAttribute("inert", true);
  await settled();
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  await act(async () => void inert.append(slot));
  expect(page?.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).not.toBe(page);
  await act(async () => void document.body.append(slot));
  expect(page?.closest("[inert]")).toBeNull();
  stop();
});

test("listening again reads each place's reach as it stands", async () => {
  const { area, page, listenAgain, stop } = bare();
  await settled();
  expect(page?.closest("[inert]")).toBeNull();
  stop();
  area.toggleAttribute("inert", true);
  listenAgain();
  await settled();
  expect(page?.closest("[inert]")).not.toBeNull();
  stop();
});

/** The engine alone, a slot under `document.body`, and how to end a page's guest. */
function oneSlot() {
  const home = document.body.appendChild(document.createElement("div"));
  const slot = document.body.appendChild(document.createElement("div"));
  const engine = webPages({
    shown: async () => {},
    take: async () => {},
    onShortcut: () => () => {},
    onFocusBack: () => () => {},
    onRecording: () => () => {},
  } as never);
  const stop = engine.listen(home, {
    focusEntered: () => {},
    givingBack: (focus) => focus(),
    shortcut: () => {},
  });
  /** The page for `handle` asked at the slot, its guest attached. */
  const asked = (handle: string) => {
    const lease = engine.host.ask(handle, slot, {}, () => {});
    const page = [...home.querySelectorAll<HTMLElement>("webview")].at(-1);
    page?.dispatchEvent(new Event("did-attach"));
    return { lease, page, frame: page?.closest<HTMLElement>("[id]") };
  };
  return { slot, asked, stop };
}

test("a place whose page's guest ended, asked to show it again, names no page", async () => {
  const { slot, asked, stop } = oneSlot();
  const ended = asked(HANDLE);
  await act(async () => void ended.page?.dispatchEvent(new Event("destroyed")));
  ended.lease.show();
  expect(slot.hasAttribute("aria-owns")).toBe(false);
  expect(slot.hasAttribute("tabindex")).toBe(false);
  stop();
});

test("a place whose page's guest ended, released once its slot shows another page, leaves that page its own", async () => {
  const { slot, asked, stop } = oneSlot();
  const ended = asked(HANDLE);
  await act(async () => void ended.page?.dispatchEvent(new Event("destroyed")));
  const next = asked("cd".repeat(16));
  expect(slot.getAttribute("aria-owns")).toBe(next.frame?.id);
  ended.lease.release();
  expect(slot.getAttribute("aria-owns")).toBe(next.frame?.id);
  expect(slot.tabIndex).toBe(0);
  stop();
});

test("a dialog over all of Matter takes a page out of reach and the focus from it, and gives the focus back to the page as it closes", async () => {
  const shown = (open: boolean) => (
    <>
      {windowOf(CODE, <WebSurface handle={HANDLE} label="Page" />)}
      {open && (
        <ModalBackdrop onClose={() => {}}>
          <ModalPanel width="narrow" aria-label="Search Matter">
            <input aria-label="Search" />
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
  );
  // The page and the dialog, as Matter's page holds them: the app under
  // <body>, the dialog a portal beside it.
  container.remove();
  document.body.append(container);
  await draw(shown(false));
  const page = guest("Page");
  await attach(page);
  await act(async () => page?.focus());
  expect(document.activeElement).toBe(page);
  await draw(shown(true));
  expect(page?.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).toBe(
    container.ownerDocument.querySelector('[aria-label="Search"]'),
  );
  await draw(shown(false));
  expect(page?.closest("[inert]")).toBeNull();
  expect(document.activeElement).toBe(page);
});

test("in a page on another device, a web surface says where web pages show, with no page and no Show here", async () => {
  await act(async () =>
    root.render(
      <WebPagesContext value={WEB_PAGES_NOWHERE}>
        <WebSurface handle={HANDLE} label="Docs" />
      </WebPagesContext>,
    ),
  );
  expect(container.textContent).toBe("Web pages show in Matter on the computer.");
  expect(guests()).toEqual([]);
  expect(button("Show here")).toBeUndefined();
});

// @vitest-environment jsdom

import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { WebPagesContext } from "@matter/ui/host";
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WebPages } from "../src/renderer/WebPages.tsx";
import { webPages } from "../src/renderer/web-pages-engine.ts";
import type { WindowId } from "../src/renderer/window-area.ts";
import { WINDOW_BAND } from "../src/renderer/window-bands.ts";
import { WebSurface, type WebSurfaceRef } from "../src/sdk/web-surface.tsx";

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
const CODE = "quark:code" as WindowId;
const BROWSER = "quark:browser" as WindowId;

let container: HTMLDivElement;
let root: Root;
/** Draws `children` as the host's windows, in a layout it names. */
let draw: (children: ReactNode, layout?: string) => Promise<void>;
/** What Matter's page told main, and what its shell was asked. */
let entered: WindowId[];
let quiet: number;
let fromMain: {
  focusBack?: (handle: string) => void;
};

beforeEach(() => {
  pageDom();
  entered = [];
  quiet = 0;
  fromMain = {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const web = {
    shortcuts: async () => {},
    shown: async () => {},
    take: async () => {},
    onShortcut: () => () => {},
    onFocusBack: (listener: (handle: string) => void) => {
      fromMain.focusBack = listener;
      return () => {};
    },
    onRecording: () => () => {},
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
            onShortcut={() => {}}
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
const windowOf = (id: WindowId, children: ReactNode) => (
  <div key={id} data-window-id={id}>
    {children}
  </div>
);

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

test("a page in a window's dialog, as a held tab opened large, stacks over that dialog", async () => {
  const surface = <WebSurface handle={HANDLE} label="Held" />;
  const layer = () =>
    Number(guest("Held")?.closest<HTMLElement>("[style*='z-index']")?.style.zIndex);
  await draw(windowOf(CODE, surface));
  expect(layer()).toBe(100 + WINDOW_BAND.page);
  await draw(windowOf(CODE, <div className="matter-modal-backdrop">{surface}</div>));
  expect(layer()).toBeGreaterThan(100 + WINDOW_BAND.over);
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

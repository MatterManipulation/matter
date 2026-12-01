// @vitest-environment jsdom
import { ModalBackdrop, ModalPanel, SidebarLayout, useSidebar } from "@matter/ui";
import {
  WebPagesContext,
  type WebPagesHost,
  type WindowFrame,
  WindowFrameContext,
} from "@matter/ui/host";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The window's width, as its layout measures it, and a way to change it. */
let width = 900;
const measured = new Set<() => void>();
const resize = (next: number) =>
  act(async () => {
    width = next;
    for (const heard of measured) heard();
  });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  width = 900;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly elements = new Set<Element>();
      private readonly tell = () => {
        for (const target of this.elements) {
          const size = { inlineSize: width, blockSize: 640 };
          this.heard(
            [{ target, borderBoxSize: [size], contentRect: { width } } as never],
            this as never,
          );
        }
      };
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(element: Element) {
        this.elements.add(element);
        measured.add(this.tell);
        this.tell();
      }
      unobserve() {}
      disconnect() {
        measured.delete(this.tell);
      }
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

/** A window as Matter's frame draws it: a header with a control of its own,
 * and a body, which a quark's dialog covers, holding the view. Its sidebar
 * is put away by `close`. */
function Window({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  const [collapsed, setCollapsed] = useState(false);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [sheets, setSheets] = useState<HTMLElement | null>(null);
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    compact,
    sidebar: {
      collapsed,
      width: 180,
      resize: () => {},
      close: () => setCollapsed(true),
      present: () => () => {},
    },
    endPanel: { collapsed: false, width: 200, resize: () => {}, present: () => () => {} },
    command: () => () => {},
    showActions: () => () => {},
    showAsk: () => () => {},
    dialogs: body && sheets ? { body, layer: sheets } : null,
  };
  return (
    // The window the person is in, as Matter's frame marks it.
    <div role="dialog" aria-label="Notes" data-window-id="notes" aria-current="true">
      <header>
        <button type="button">Share</button>
      </header>
      <section ref={setBody} tabIndex={-1} aria-label="Window body">
        <WindowFrameContext.Provider value={frame}>{children}</WindowFrameContext.Provider>
      </section>
      {/* Where the window's dialogs are drawn, over its body. */}
      <div ref={setSheets} />
    </div>
  );
}

const sidebar = () => container.querySelector<HTMLElement>("nav")?.closest(".matter-sidebar");
const sidebarShown = () => !container.querySelector("nav")?.closest("[inert]");
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent === text);
const pressEscape = () =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

test("a click in the end panel beside a sidebar lying over the page leaves the sidebar open", async () => {
  width = 340;
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout
          sidebar={<nav aria-label="Notes">Inbox</nav>}
          endPanel={<button type="button">Pin note</button>}
          endPanelLabel="Note details"
        >
          <p>A note</p>
        </SidebarLayout>
      </Window>,
    ),
  );
  expect(sidebarShown()).toBe(true);
  await act(async () => button("Pin note")?.click());
  expect(sidebarShown()).toBe(true);
});

test("coming to lie over the page as its window narrows, the sidebar takes the focus the page held, and Escape puts it away", async () => {
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout sidebar={<nav aria-label="Notes">Inbox</nav>}>
          <button type="button">Edit note</button>
        </SidebarLayout>
      </Window>,
    ),
  );
  button("Edit note")?.focus();
  await resize(340);
  expect(document.activeElement).toBe(sidebar());
  await pressEscape();
  expect(sidebarShown()).toBe(false);
});

test("lying over the page in a window Matter has just focused, the sidebar takes the window's focus", async () => {
  width = 340;
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout sidebar={<nav aria-label="Notes">Inbox</nav>}>
          <p>A note</p>
        </SidebarLayout>
      </Window>,
    ),
  );
  // Matter focuses a window it opens by its body; its layout is measured after.
  await resize(900);
  container.querySelector<HTMLElement>('[aria-label="Window body"]')?.focus();
  await resize(340);
  expect(document.activeElement).toBe(sidebar());
});

test("the window's header keeps its focus as the window narrows and the sidebar comes to lie over the page", async () => {
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout sidebar={<nav aria-label="Notes">Inbox</nav>}>
          <p>A note</p>
        </SidebarLayout>
      </Window>,
    ),
  );
  button("Share")?.focus();
  await resize(340);
  expect(document.activeElement).toBe(button("Share"));
});

/** A note's page with a dialog over the window, open until Escape closes it. */
function NotePage({ closed }: { closed: string[] }) {
  const [asking, setAsking] = useState(true);
  return asking ? (
    <ModalBackdrop
      onClose={() => {
        closed.push("dialog");
        setAsking(false);
      }}
    >
      <ModalPanel width="narrow" aria-label="Delete note?">
        <button type="button">Delete</button>
      </ModalPanel>
    </ModalBackdrop>
  ) : (
    <p>A note</p>
  );
}

test("a dialog open over the window as it narrows keeps the focus and its Escape, and the sidebar lying over the page stays", async () => {
  const closed: string[] = [];
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout sidebar={<nav aria-label="Notes">Inbox</nav>}>
          <NotePage closed={closed} />
        </SidebarLayout>
      </Window>,
    ),
  );
  expect(document.activeElement).toBe(button("Delete"));
  await resize(340);
  expect(document.activeElement).toBe(button("Delete"));
  await pressEscape();
  expect(closed).toEqual(["dialog"]);
  expect(sidebarShown()).toBe(true);
});

test("a menu focused in the end panel keeps the focus as its window narrows and the sidebar comes to lie over the page", async () => {
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout
          sidebar={<nav aria-label="Notes">Inbox</nav>}
          endPanel={
            <div role="menu" aria-label="Sort by">
              <button type="button" role="menuitem">
                Newest
              </button>
            </div>
          }
          endPanelLabel="Note details"
        >
          <button type="button">Edit note</button>
        </SidebarLayout>
      </Window>,
    ),
  );
  const newest = container.querySelector<HTMLElement>('[role="menuitem"]');
  newest?.focus();
  await resize(340);
  expect(document.activeElement).toBe(newest);
});

test("a panel that comes to lie over a web page holding the focus takes it, and cuts the main area where it lies", async () => {
  // Matter's pages, with the focus in the guest of the page the main area shows:
  // the guest itself sits outside every window.
  const guest = document.createElement("button");
  document.body.append(guest);
  const pages: WebPagesHost = {
    ask: () => {
      throw new Error("Nothing asks here");
    },
    focused: () =>
      document.activeElement === guest
        ? (container.querySelector<HTMLElement>("#place") ?? undefined)
        : undefined,
  };
  try {
    await act(async () =>
      root.render(
        <WebPagesContext value={pages}>
          <Window>
            <SidebarLayout
              sidebar={<nav aria-label="Notes">Inbox</nav>}
              endPanel={<button type="button">Pin note</button>}
              endPanelLabel="Note details"
            >
              <div id="place" />
            </SidebarLayout>
          </Window>
        </WebPagesContext>,
      ),
    );
    const main = container.querySelector<HTMLElement>(".matter-sidebar-main");
    expect(main?.style.clipPath ?? "").toBe("");
    // Too narrow for the three, the open sidebar lies over the page, the end
    // panel beside it at its least; narrower still, the panel lies over all
    // the rest of it.
    guest.focus();
    await resize(700);
    expect(document.activeElement).toBe(container.querySelector(".matter-sidebar"));
    expect(main?.style.clipPath).toBe("inset(0px 0px 0px 180px)");
    guest.focus();
    await resize(600);
    expect(document.activeElement).toBe(container.querySelector('[aria-label="Note details"]'));
    expect(main?.style.clipPath).toBe("inset(0px 420px 0px 180px)");
    await resize(340);
    expect(main?.style.clipPath).toBe("inset(0px 160px 0px 180px)");
  } finally {
    guest.remove();
  }
});

/** Rows that become current as they are picked, each saying so to the drawer. */
function DeviceRows({ current, pick }: { current: string; pick: (device: string) => void }) {
  const { picked } = useSidebar();
  return (
    <ul>
      {["pixel", "tablet"].map((device) => (
        <li key={device}>
          <button
            type="button"
            aria-current={device === current || undefined}
            onClick={() => {
              pick(device);
              picked();
            }}
          >
            {device}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A drawer's navigation as quarks draw one: rows that say they were
 * picked, and an action that asks the person in a card that comes a moment
 * later, as Matter's cards do, and is declined. */
function Devices() {
  const [current, setCurrent] = useState("pixel");
  const [asking, setAsking] = useState(false);
  return (
    <SidebarLayout
      sidebar={
        <nav aria-label="Devices">
          <DeviceRows current={current} pick={setCurrent} />
          <button type="button" onClick={() => queueMicrotask(() => setAsking(true))}>
            Get tools
          </button>
        </nav>
      }
    >
      <button type="button">Start</button>
      {asking && (
        <ModalBackdrop onClose={() => setAsking(false)}>
          <ModalPanel width="narrow" aria-label="Get the tools?">
            <button type="button" onClick={() => setAsking(false)}>
              Decline
            </button>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </SidebarLayout>
  );
}

test("in a drawer, an action that asks in a card leaves the drawer open, and the focus comes back to it as the card is declined", async () => {
  width = 360;
  await act(async () => root.render(<Window>{<Devices />}</Window>));
  expect(sidebarShown()).toBe(true);
  const action = button("Get tools");
  await act(async () => {
    action?.focus();
    action?.click();
  });
  // Still lying over the page, under the card that holds the window.
  expect(container.querySelector("[data-start-overlay]")).not.toBeNull();
  expect(document.activeElement).toBe(button("Decline"));
  await act(async () => button("Decline")?.click());
  expect(sidebarShown()).toBe(true);
  expect(document.activeElement).toBe(action);
});

test("in a drawer, a row that says it was picked puts the drawer away, and the focus goes on to the page", async () => {
  width = 360;
  await act(async () => root.render(<Window>{<Devices />}</Window>));
  await act(async () => button("tablet")?.click());
  expect(sidebarShown()).toBe(false);
  expect(document.activeElement).toBe(button("Start"));
});

test("beside its page, the sidebar stays open through Escape pressed in it", async () => {
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout
          sidebar={
            <nav aria-label="Notes">
              <button type="button">Inbox</button>
            </nav>
          }
        >
          <p>A note</p>
        </SidebarLayout>
      </Window>,
    ),
  );
  await act(async () => button("Inbox")?.focus());
  expect(document.activeElement).toBe(button("Inbox"));
  await pressEscape();
  expect(sidebarShown()).toBe(true);
});

/** A sidebar's pages, each saying it was picked when `says`. */
function PageButtons({
  current,
  pick,
  says,
}: {
  current: string;
  pick: (page: string) => void;
  says: boolean;
}) {
  const { picked } = useSidebar();
  return (
    <nav aria-label="Notes">
      {["Inbox", "Archive"].map((page) => (
        <button
          type="button"
          key={page}
          aria-current={page === current || undefined}
          onClick={() => {
            pick(page);
            if (says) picked();
          }}
        >
          {page}
        </button>
      ))}
    </nav>
  );
}

function Pages({ says = true }: { says?: boolean }) {
  const [current, setCurrent] = useState("Inbox");
  return (
    <SidebarLayout sidebar={<PageButtons current={current} pick={setCurrent} says={says} />}>
      <button type="button">Edit</button>
      <h2 tabIndex={-1}>{current}</h2>
    </SidebarLayout>
  );
}

test("in a drawer, a pick gives the focus to the page's heading where it takes the focus", async () => {
  width = 360;
  await act(async () => root.render(<Window>{<Pages />}</Window>));
  await act(async () => button("Archive")?.click());
  expect(sidebarShown()).toBe(false);
  expect(document.activeElement?.tagName).toBe("H2");
  expect(document.activeElement?.textContent).toBe("Archive");
});

test("in a drawer, a row that becomes current without saying it was picked leaves the drawer open", async () => {
  width = 360;
  await act(async () => root.render(<Window>{<Pages says={false} />}</Window>));
  await act(async () => button("Archive")?.click());
  expect(sidebarShown()).toBe(true);
});

test("inside the layout, useSidebar says whether each side is put away", async () => {
  function Sides() {
    const { collapsed, endPanelCollapsed } = useSidebar();
    return (
      <p>{`sidebar ${collapsed ? "away" : "shown"}, panel ${endPanelCollapsed ? "away" : "shown"}`}</p>
    );
  }
  await act(async () =>
    root.render(
      <Window>
        <SidebarLayout sidebar={<nav aria-label="Notes">Inbox</nav>}>
          <Sides />
          <button type="button">Edit note</button>
        </SidebarLayout>
      </Window>,
    ),
  );
  const said = () => container.querySelector(".matter-sidebar-main p")?.textContent;
  expect(said()).toBe("sidebar shown, panel away");
  // Lying over the page as the window narrows, it is put away by Escape.
  button("Edit note")?.focus();
  await resize(340);
  await pressEscape();
  expect(said()).toBe("sidebar away, panel away");
});

test("on a compact page the sidebar over the page covers it whole, the end panel with it, and a pick shows the page", async () => {
  width = 360;
  function Notes() {
    const { picked } = useSidebar();
    return (
      <nav aria-label="Notes">
        <button type="button" onClick={picked}>
          Groceries
        </button>
      </nav>
    );
  }
  await act(async () =>
    root.render(
      <Window compact>
        <SidebarLayout
          sidebar={<Notes />}
          endPanel={<button type="button">Pin note</button>}
          endPanelLabel="Note details"
        >
          <h1 tabIndex={-1}>Groceries note</h1>
        </SidebarLayout>
      </Window>,
    ),
  );
  expect(sidebarShown()).toBe(true);
  // Nothing beside it to reach or to drag.
  expect(button("Pin note")?.closest("[inert]")).not.toBeNull();
  expect(container.querySelector("h1")?.closest("[inert]")).not.toBeNull();
  expect(container.querySelector('[aria-label="Resize sidebar"]')).toBeNull();
  await act(async () => button("Groceries")?.click());
  expect(sidebarShown()).toBe(false);
  expect(button("Pin note")?.closest("[inert]")).toBeNull();
});

test("a pick's focus goes to the page's own heading, never to one of a conversation's words, and scrolls nothing", async () => {
  width = 360;
  const focused: (FocusOptions | undefined)[] = [];
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    focused.push(options);
    focus.call(this, options);
  });
  function Notes() {
    const { picked } = useSidebar();
    return (
      <nav aria-label="Notes">
        <button type="button" onClick={picked}>
          Groceries
        </button>
      </nav>
    );
  }
  await act(async () =>
    root.render(
      <Window compact>
        <SidebarLayout sidebar={<Notes />}>
          <div role="log">
            <h2 tabIndex={-1}>Rivers</h2>
          </div>
          <button type="button">Share note</button>
        </SidebarLayout>
      </Window>,
    ),
  );
  focused.length = 0;
  await act(async () => button("Groceries")?.click());
  expect(document.activeElement).toBe(button("Share note"));
  expect(focused).toEqual([{ preventScroll: true }]);
  vi.restoreAllMocks();
});

test.each([
  ["a mouse", false],
  ["a finger", true],
])(
  "with no heading or control of its own, the page itself takes a pick's focus, never a control in its conversation's words; a field is a mouse's alone, with %s",
  async (_, coarse) => {
    window.matchMedia = ((query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    width = 360;
    function Notes() {
      const { picked } = useSidebar();
      return (
        <nav aria-label="Notes">
          <button type="button" onClick={picked}>
            Groceries
          </button>
        </nav>
      );
    }
    const draw = (page: ReactNode) =>
      act(async () =>
        root.render(
          <Window compact key={String(page)}>
            <SidebarLayout sidebar={<Notes />}>{page}</SidebarLayout>
          </Window>,
        ),
      );
    const words = (
      <div role="log">
        <button type="button">Copy answer</button>
      </div>
    );
    await draw(words);
    await act(async () => button("Groceries")?.click());
    expect(document.activeElement).toBe(container.querySelector(".matter-sidebar-main"));
    await act(async () => root.unmount());
    root = createRoot(container);
    await draw(
      <>
        {words}
        <textarea aria-label="Message" />
      </>,
    );
    await act(async () => button("Groceries")?.click());
    expect(document.activeElement === container.querySelector("textarea")).toBe(!coarse);
  },
);

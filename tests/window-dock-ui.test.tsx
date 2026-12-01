// @vitest-environment jsdom
// A page's dock (`WindowDock`): at the foot of the side that holds it on a
// compact page, and nowhere else.
import {
  ModalBackdrop,
  ModalPanel,
  SearchField,
  SidebarLayout,
  useCompact,
  useSidebar,
  WindowActions as ViewActions,
  WindowDock,
} from "@matter/ui";
import { dismissTop, QuarkScopeContext } from "@matter/ui/host";
import { act, type ComponentProps, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { windowFrame } from "../src/renderer/WindowFrame.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let did: string[];
let width: number;
beforeEach(() => {
  did = [];
  width = 360;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly heard: ResizeObserverCallback) {}
      observe(target: Element) {
        const size = { inlineSize: width, blockSize: 700 };
        this.heard(
          [{ target, borderBoxSize: [size], contentRect: { width } } as never],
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
const frameActs: WindowActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: noop,
  navigate: noop,
  about: noop,
  showOn: noop,
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};
const draw = (view: ReactNode, compact = true) =>
  act(async () =>
    root.render(
      <WindowContents.Provider value={() => view}>
        <ShownWindow
          compact={compact}
          keys={{}}
          id="quark:notes"
          title="Notes"
          tabs={["quark:notes"]}
          titles={{ "quark:notes": { quark: "Notes" } }}
          active
          inSight
          band={100}
          tiled
          zoomed={false}
          hidden={false}
          flashing={false}
          geometry={{ x: 0, y: 0, width, height: 700 }}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={undefined}
          quark="notes"
          actions={frameActs}
        />
      </WindowContents.Provider>,
    ),
  );
const body = () => container.querySelector(".floating-window-body") as HTMLElement;
const dock = (label: string) =>
  container.querySelector<HTMLElement>(`section[aria-label="${label}"]`);
const button = (name: string) =>
  [...container.querySelectorAll<HTMLElement>("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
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
/** Whether `one` comes before `other` in the page. */
const before = (one: Element | null | undefined, other: Element | null | undefined) =>
  !!one && !!other && !!(one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING);

function Search({ label = "Find a note" }: { label?: string }) {
  const [query, setQuery] = useState("");
  return (
    <>
      <WindowDock label={`${label} dock`} lead={{ label: "New note", icon: "add", onSelect: noop }}>
        <SearchField label={label} value={query} onValue={setQuery} />
      </WindowDock>
      <p>{query ? `Notes about ${query}` : "All notes"}</p>
    </>
  );
}

test("a dock is a compact page's: last of the page, its state the view's, and nothing on a computer or outside Matter's window", async () => {
  await draw(<Search />, false);
  expect(container.querySelector("section.matter-dock, input")).toBeNull();
  await draw(<Search />);
  const section = dock("Find a note dock");
  expect(before(container.querySelector("p"), section)).toBe(true);
  // At the body's own foot: no layout holds it.
  expect(section?.parentElement).toBe(body().lastElementChild);
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Find a note"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "milk");
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(container.querySelector("p")?.textContent).toBe("Notes about milk");
  await act(async () => root.render(<Search />));
  expect(container.querySelector("section.matter-dock, input")).toBeNull();
});

test("a view knows its page is compact, and outside Matter's window that it isn't", async () => {
  const Where = () => <p>{useCompact() ? "compact" : "wide"}</p>;
  const said = () => container.querySelector("p")?.textContent;
  await draw(<Where />, true);
  expect(said()).toBe("compact");
  await draw(<Where />, false);
  expect(said()).toBe("wide");
  await act(async () => root.render(<Where />));
  expect(said()).toBe("wide");
});

test("a page that declares none has no band, and keeps its own footer", async () => {
  await draw(
    <SidebarLayout sidebar={<nav>List</nav>} endPanel={<p>Details</p>} endPanelLabel="Details">
      <main>
        Page<footer>Its own</footer>
      </main>
    </SidebarLayout>,
  );
  for (const foot of container.querySelectorAll(".matter-dock-foot"))
    expect(foot.childNodes).toHaveLength(0);
  expect(container.querySelector("section.matter-dock")).toBeNull();
  expect(container.querySelector("footer")?.textContent).toBe("Its own");
});

function Sides() {
  const { picked, showEndPanel } = useSidebar();
  return (
    <button type="button" onClick={picked} onDoubleClick={showEndPanel}>
      Groceries
    </button>
  );
}
const layout = (
  <SidebarLayout
    sidebar={
      <>
        <WindowDock label="List dock">
          <span>List keys</span>
        </WindowDock>
        <Sides />
      </>
    }
    endPanel={
      <>
        <WindowDock label="Panel dock">
          <span>Panel keys</span>
        </WindowDock>
        <p>Details</p>
      </>
    }
    endPanelLabel="Details"
  >
    <WindowDock label="Page dock">
      <span>Page keys</span>
    </WindowDock>
    <p>The page</p>
  </SidebarLayout>
);
const reached = (label: string) => {
  const section = dock(label);
  return !!section && !section.closest("[inert], [hidden]");
};

test("each side has its own dock, out of reach with it: the page's under the list or the panel, theirs while they are shut", async () => {
  await draw(layout);
  expect(dock("Page dock")?.closest(".matter-sidebar-main")).not.toBeNull();
  expect(dock("List dock")?.closest(".matter-sidebar")).not.toBeNull();
  expect(dock("Panel dock")?.closest(".matter-end-panel")).not.toBeNull();
  const shown = () => ["List dock", "Page dock", "Panel dock"].filter(reached);
  expect(shown()).toEqual(["Page dock"]);
  await press(button("Show sidebar"));
  expect(shown()).toEqual(["List dock"]);
  // Last of its side, after what it is the foot of.
  expect(before(button("Groceries"), dock("List dock"))).toBe(true);
  await press(button("Groceries"));
  expect(shown()).toEqual(["Page dock"]);
  await press(container.querySelector('header button[aria-haspopup="menu"]'));
  await press(
    [...document.querySelectorAll('[role="menuitem"]')].find(
      (row) => row.textContent === "Show right panel",
    ),
  );
  expect(shown()).toEqual(["Panel dock"]);
  expect(await back()).toBe("closed");
  expect(shown()).toEqual(["Page dock"]);
});

test("a dialog over the window's body has the dock out of reach too", async () => {
  await draw(
    <>
      <Search />
      <ModalBackdrop onClose={noop}>
        <ModalPanel width="medium" aria-label="Ask">
          <button type="button">Yes</button>
        </ModalPanel>
      </ModalBackdrop>
    </>,
  );
  expect(dock("Find a note dock")?.closest("[inert]")).not.toBeNull();
});

test("at the body's foot a quark's dock still has its quark's styles", async () => {
  await draw(
    <QuarkScopeContext.Provider value={{ id: "notes", installation: "n1" } as never}>
      <div data-quark="notes">
        <Search />
      </div>
    </QuarkScopeContext.Provider>,
  );
  expect(dock("Find a note dock")?.closest('[data-quark="notes"]')).not.toBeNull();
});

type Lead = NonNullable<ComponentProps<typeof WindowDock>["lead"]>;
const leads = (lead: Lead) =>
  draw(
    <WindowDock label="Dock" lead={lead}>
      <span>Keys</span>
    </WindowDock>,
  );
const lead = { label: "Hand over", onSelect: () => void did.push("handed") };

test("the dock's lead is pressed once, says when it is off and why at a press, and does nothing at work", async () => {
  await leads(lead);
  await press(button("Hand over"));
  expect(did).toEqual(["handed"]);
  await leads({ ...lead, disabled: "Nothing to hand over yet." });
  expect(button("Hand over")?.getAttribute("aria-disabled")).toBe("true");
  const said = () => dock("Dock")?.querySelector('[role="status"]')?.textContent;
  expect(said()).toBeUndefined();
  await press(button("Hand over"));
  expect(said()).toBe("Nothing to hand over yet.");
  expect(did).toEqual(["handed"]);
  // Put away by Back first, and by a press elsewhere.
  expect(await back()).toBe("closed");
  expect(said()).toBeUndefined();
  await press(button("Hand over"));
  await press(body());
  expect(said()).toBeUndefined();
  // Said no more once there is no more to say, and not again by itself when there is.
  await press(button("Hand over"));
  expect(said()).toBe("Nothing to hand over yet.");
  await leads(lead);
  await leads({ ...lead, disabled: "Away." });
  expect(said()).toBeUndefined();
  // Off with no reason, a press says nothing.
  await leads({ ...lead, disabled: true });
  await press(button("Hand over"));
  expect(said()).toBeUndefined();
  button("Hand over")?.focus();
  await leads({ ...lead, label: "Handing over…", busy: true });
  expect(document.activeElement).toBe(button("Handing over…"));
  await press(button("Handing over…"));
  expect(did).toEqual(["handed"]);
});

test("a lead with an icon is drawn by it, named; one without is drawn in words, and each is filled", async () => {
  await leads({ ...lead, icon: "add" });
  expect(button("Hand over")?.textContent).toBe("");
  expect(button("Hand over")?.querySelector("svg")).not.toBeNull();
  expect(button("Hand over")?.dataset.variant).toBe("primary");
  await leads(lead);
  expect(button("Hand over")?.textContent).toBe("Hand over");
  expect(button("Hand over")?.dataset.variant).toBe("primary");
});

test("a dock's lead lights the title's dot as a page's does, and is no row of the sheet", async () => {
  const dot = () => container.querySelector(".window-pill-dot");
  const pill = () => container.querySelector('header button[aria-haspopup="menu"]');
  await leads(lead);
  expect(dot()).toBeNull();
  await leads({ ...lead, waiting: true });
  expect(dot()?.hasAttribute("data-busy")).toBe(false);
  expect(pill()?.getAttribute("aria-description")).toBe("Hand over");
  await press(pill());
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((row) => row.textContent),
  ).not.toContain("Hand over");
  await press(pill());
  await leads({ ...lead, label: "Handing over…", busy: true });
  expect(dot()?.hasAttribute("data-busy")).toBe(true);
  // Off, it waits for nothing the person can press.
  await leads({ ...lead, waiting: true, disabled: "With an agent" });
  expect(dot()).toBeNull();
  await leads({ ...lead, waiting: true });
  // The dock gone, nothing waits; and a page's own lead says it beside it.
  await draw(<p>Page</p>);
  expect(dot()).toBeNull();
  await draw(
    <>
      <ViewActions lead={{ label: "Push", onSelect: noop, waiting: true }} />
      <WindowDock label="Dock" lead={lead} />
    </>,
  );
  expect(pill()?.getAttribute("aria-description")).toBe("Push");
});

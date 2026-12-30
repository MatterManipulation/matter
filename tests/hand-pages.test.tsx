// @vitest-environment jsdom
// A quark's window in the hand: its list and its item as pages, one motion
// for them (a tap's, a finger's from the edge, the system's Back as it moves),
// the head of each, and what Back does there.
import { ConfirmModal, SidebarLayout, useFullPage, useSidebar, WindowActions } from "@matter/ui";
import * as Schema from "effect/Schema";
import { act, useState } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp, MatterWorkspace } from "../src/renderer/App.tsx";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import {
  EMPTY_AREA,
  navigated,
  started,
  opened as startedAt,
  type WindowArea,
  withPage,
} from "../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import { defineUi, type LayoutProps, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate } from "../src/sdk/window/everywhere.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { type FakeMotions, fakeMotions } from "./fake-motions.ts";
import { buttonIn, press, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { quarkOf, quarkWindow, stateOf, WITH_WINDOW } from "./window-fixture.ts";

const views = defineViews({
  all: { title: "All", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
  part: { title: "Part", params: Schema.Struct({}), parent: "all" },
  parts: { title: "Parts", params: Schema.Struct({}) },
  piece: { title: "Piece", params: Schema.Struct({}), parent: "parts" },
  paper: { title: "Paper", params: Schema.Struct({}) },
});
const ROWS = ["north", "south", "west"];
const did: string[] = [];

function Rows({ at }: { at: string | undefined }) {
  const navigate = useNavigate<typeof views>();
  const { picked, showEndPanel } = useSidebar();
  return (
    <nav aria-label="Entries">
      <button type="button" onClick={showEndPanel}>
        What changed
      </button>
      <WindowActions more={[[{ label: "New entry", onSelect: () => did.push("new") }]]} />
      {ROWS.map((id) => (
        <button
          type="button"
          key={id}
          aria-current={id === at ? "page" : undefined}
          onClick={() => {
            navigate("entry", { id });
            picked();
          }}
        >
          {id}
        </button>
      ))}
    </nav>
  );
}
function Layout({ place, children }: LayoutProps<typeof views>) {
  const at = place.view === "entry" ? place.params.id : undefined;
  return (
    <SidebarLayout
      sidebar={<Rows at={at} />}
      endPanel={<button type="button">A change</button>}
      endPanelLabel="Changes"
    >
      {children}
    </SidebarLayout>
  );
}
function Entry({ params }: PlaceProps<typeof views, "entry">) {
  const [asking, setAsking] = useState(false);
  useWindowName(`The ${params.id}`);
  return (
    <article>
      <WindowActions
        actions={[{ label: "Share", icon: "share", onSelect: () => did.push("share") }]}
      />
      <h2 tabIndex={-1}>Words of {params.id}</h2>
      <input aria-label="Note" />
      <button type="button" onClick={() => setAsking(true)}>
        Delete
      </button>
      {asking && (
        <ConfirmModal
          title="Delete it?"
          body="It goes."
          confirmLabel="Delete it"
          onConfirm={() => {}}
          onCancel={() => setAsking(false)}
        />
      )}
    </article>
  );
}
/** A view over the whole of its page, a tap on it taking its head and bar away. */
function Paper() {
  const [bare, setBare] = useState(false);
  useFullPage(bare, () => setBare(false));
  return (
    <button type="button" onClick={() => setBare(true)}>
      Page 1
    </button>
  );
}
const ui: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      all: () => <p>Nothing picked</p>,
      entry: Entry,
      part: () => <p>A part</p>,
      parts: () => <p>Every part</p>,
      piece: () => <p>A piece</p>,
      paper: Paper,
    },
    layout: Layout,
  }),
};
const atlas = quarkOf(
  "atlas",
  { ...WITH_WINDOW, title: "Atlas", views: viewsManifest(views) },
  { run: 1, rendererUrl: "app://matter/quarks/atlas/ui.js" },
);

let motions: FakeMotions;
let still = false;
beforeEach(() => {
  localStorage.clear();
  did.length = 0;
  still = false;
  motions = fakeMotions();
});
afterEach(() => vi.unstubAllGlobals());
rootPerTest();

function device(width: number, coarse: boolean) {
  const was = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0, width, 800));
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: was });
    rect.mockRestore();
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches:
      (coarse && query === "(pointer: coarse)") || (still && query.includes("reduced-motion")),
    addEventListener() {},
    removeEventListener() {},
  }));
}

const ATLAS = "quark:atlas";
const opened = started([quarkWindow("atlas")]);
const atNorth = withPage(
  navigated(opened, ATLAS, { view: "entry", params: { id: "north" } }),
  ATLAS,
  "item",
);
async function start(area: WindowArea = opened, at = { width: 390, coarse: true }) {
  device(at.width, at.coarse);
  saveArea(area);
  const bridge = desktopBridge({ platform: "darwin", state: async () => stateOf(atlas) });
  await act(async () => root.render(<MatterApp bridge={bridge} loadQuark={async () => ui} />));
  await act(async () => {});
}

const one = (selector: string) => {
  const found = container.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
const list = () => one(".matter-sidebar");
const item = () => one(".matter-sidebar-main");
const end = () => one(".matter-end-panel");
const layout = () => one(".matter-sidebar-layout");
/** The one page in reach. */
const shown = () => {
  const at = { list: list(), item: item(), end: container.querySelector(".matter-end-panel") };
  const inReach = Object.entries(at).flatMap(([name, page]) =>
    !page || page.hasAttribute("inert") ? [] : [name],
  );
  expect(inReach).toHaveLength(1);
  return inReach[0];
};
const row = (name: string) => buttonIn(list(), name);
const back = async () => {
  let took: boolean | undefined;
  await act(async () => {
    took = window.matterBack?.();
  });
  return took;
};
const preview = async (progress: number | null) => {
  let follows: boolean | undefined;
  await act(async () => {
    follows = window.matterBackPreview?.(progress);
  });
  return follows;
};
/** How far the item is from its place, in shares of the page. */
const itemAway = () => {
  const said = /translate3d\(([-\d.]+)%/.exec(item().parentElement?.style.transform ?? "");
  return said ? Number(said[1]) / 100 : 0;
};
const moving = () => layout().hasAttribute("data-page-moving");
const home = () => container.querySelector(".nucleus-panel[data-fills]") !== null;

const finger = (type: string, x: number, y = 300, at = 0) =>
  act(async () => {
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      pointerType: "touch",
      isPrimary: true,
      clientX: x,
      clientY: y,
    });
    Object.defineProperty(event, "timeStamp", { value: at });
    item().dispatchEvent(event);
  });

test("a window opened plainly fills the page with its list, named by its quark; a pick pushes the item over it", async () => {
  await start();
  expect(shown()).toBe("list");
  expect(one(".matter-sidebar .hand-head-title").textContent).toBe("Atlas");
  expect(buttonIn(list(), "Back to Atlas")).toBeNull();
  // No pill, no drawer, no toggle.
  expect(container.querySelector(".window-pill, .floating-window-sidebar")).toBeNull();
  await press(row("south"));
  expect(shown()).toBe("item");
  expect(one(".matter-sidebar-main .hand-head-title").textContent).toBe("The south");
  expect(item().textContent).toContain("Words of south");
  // A tap's motion: the item comes from the right, the list goes a quarter to the left and dims.
  expect(moving()).toBe(true);
  expect(motions.of(item().parentElement)).toMatchObject({
    from: { transform: "translate3d(100%,0,0)" },
    to: { transform: "translate3d(0%,0,0)" },
    duration: 280,
    easing: "cubic-bezier(.32,.72,0,1)",
  });
  // Its box goes the whole way and its words three quarters of it back: what shows ends at the item.
  expect(motions.of(list().parentElement)?.to.transform).toBe("translate3d(-100%,0,0)");
  expect(motions.of(list())?.to.transform).toBe("translate3d(75%,0,0)");
  expect(Number(motions.of(list())?.to.opacity)).toBeLessThan(1);
  await act(async () => motions.finish());
  expect(moving()).toBe(false);
  expect(item().parentElement?.getAttribute("style") ?? "").toBe("");
});

test("Back returns to the list, its row marked and in the focus, both pages kept", async () => {
  await start();
  const before = { list: list(), row: row("south") };
  await press(before.row);
  await act(async () => motions.finish());
  const heading = item().querySelector("h2");
  expect(document.activeElement).toBe(heading);
  item().querySelector("input")?.setAttribute("data-kept", "");
  await press(buttonIn(item(), "Back to Atlas"));
  expect(shown()).toBe("list");
  expect(motions.of(item().parentElement)?.to.transform).toBe("translate3d(100%,0,0)");
  await act(async () => motions.finish());
  expect(list()).toBe(before.list);
  expect(row("south")).toBe(before.row);
  expect(row("south")?.getAttribute("aria-current")).toBe("page");
  expect(document.activeElement).toBe(before.row);
  expect(item().querySelector("[data-kept]")).not.toBeNull();
});

test("under a finger the page's field isn't given the focus, which would raise the keyboard", async () => {
  await start(atNorth);
  item().querySelector("h2")?.remove();
  await back();
  await press(row("north"));
  expect(document.activeElement?.matches("input")).toBe(false);
  expect(shown()).toBe("item");
});

test("Back takes what is on top, then a page over the item, the list, home, and there leaves the app", async () => {
  await start(atNorth);
  await press(buttonIn(item(), "Changes"));
  expect(shown()).toBe("end");
  expect(one(".matter-end-panel .hand-head-title").textContent).toBe("Changes");
  expect(motions.of(end())?.from.transform).toBe("translate3d(100%,0,0)");
  expect(await back()).toBe(true);
  expect(shown()).toBe("item");
  await press(buttonIn(item(), "Delete"));
  expect(
    container.querySelector('[role="alertdialog"], [role="dialog"] [role="dialog"]') ??
      document.querySelector(".matter-modal-backdrop"),
  ).not.toBeNull();
  // A dialog on top: the preview moves nothing, and Back closes it alone.
  expect(await preview(0.3)).toBe(false);
  expect(await back()).toBe(true);
  // Closed, it sinks a moment more.
  expect(document.querySelector(".matter-modal-backdrop:not([data-leaving])")).toBeNull();
  expect(shown()).toBe("item");
  expect(await back()).toBe(true);
  expect(shown()).toBe("list");
  expect(home()).toBe(false);
  expect(await preview(0.3)).toBe(false);
  expect(await back()).toBe(true);
  expect(home()).toBe(true);
  expect(await back()).toBe(false);
});

test("the end panel asked for from the list shows, over the item Back returns to", async () => {
  await start();
  await press(row("What changed"));
  expect(shown()).toBe("end");
  await back();
  expect(shown()).toBe("item");
});

test("what Settings' search finds shows on the item's page", async () => {
  await start(withPage(started(["settings"]), "settings", "list"));
  // Settings is a part of its own, loaded as it first opens.
  while (!container.querySelector(".matter-sidebar"))
    await act(() => new Promise<void>((done) => setTimeout(done, 20)));
  expect(shown()).toBe("list");
  await typeInto(container.querySelector('input[aria-label^="Search"]'), "Theme");
  await press(container.querySelector('[aria-label="Settings found"] button'));
  expect(shown()).toBe("item");
});

const atView = (view: "part" | "piece" | "paper") =>
  withPage(navigated(opened, ATLAS, { view, params: {} }), ATLAS, "item");

test("a view whose parent is the quark's first has the list as its way back, which follows Back as it moves", async () => {
  await start(atView("part"));
  expect(await preview(0.4)).toBe(true);
  expect(itemAway()).toBeCloseTo(0.4);
  await preview(null);
  await press(buttonIn(item(), "Back to All"));
  expect(shown()).toBe("list");
  // Its place is kept, as any item's is.
  expect(item().textContent).toContain("A part");
});

test("a view whose parent is another of the quark's goes there before the list", async () => {
  await start(atView("piece"));
  expect(await preview(0.4)).toBe(false);
  await press(buttonIn(item(), "Back to Parts"));
  expect(shown()).toBe("item");
  expect(item().textContent).toContain("Every part");
  expect(await back()).toBe(true);
  expect(shown()).toBe("list");
});

test("a view over its whole page takes its head and bar away, and Back brings them back before it leaves", async () => {
  await start(atView("paper"));
  expect([item().dataset.full, item().dataset.bare]).toEqual(["", undefined]);
  expect(list().dataset.full).toBeUndefined();
  await press(buttonIn(item(), "Page 1"));
  expect(item().dataset.bare).toBe("");
  expect(await preview(0.4)).toBe(false);
  expect(await back()).toBe(true);
  expect(shown()).toBe("item");
  expect(item().dataset.bare).toBeUndefined();
  expect(await back()).toBe(true);
  expect(shown()).toBe("list");
  // Another view in its place has the page's head over it, not on it.
  await press(row("north"));
  expect(item().dataset.full).toBeUndefined();
});

test("off a phone a view over its whole page changes nothing", async () => {
  await start(atView("paper"), { width: 390, coarse: false });
  await press(buttonIn(item(), "Page 1"));
  expect(container.querySelector("[data-full], [data-bare]")).toBeNull();
});

test("Back that moves is followed; called off, the item comes back; committed, the list shows from there", async () => {
  await start(atNorth);
  expect(await preview(0.25)).toBe(true);
  expect(itemAway()).toBeCloseTo(0.25);
  expect(await preview(0.6)).toBe(true);
  expect(itemAway()).toBeCloseTo(0.6);
  expect(shown()).toBe("item");
  await preview(null);
  expect(motions.of(item().parentElement)).toMatchObject({
    from: { transform: "translate3d(60%,0,0)" },
    to: { transform: "translate3d(0%,0,0)" },
  });
  await act(async () => motions.finish());
  expect([shown(), moving()]).toEqual(["item", false]);
  await preview(0.5);
  expect(await back()).toBe(true);
  expect(shown()).toBe("list");
  expect(motions.of(item().parentElement)).toMatchObject({
    from: { transform: "translate3d(50%,0,0)" },
    to: { transform: "translate3d(100%,0,0)" },
  });
});

test("a finger from the left edge carries the item, and settles by how far and how fast", async () => {
  await start(atNorth);
  // Slow and short: it comes back.
  await finger("pointerdown", 10, 300, 0);
  await finger("pointermove", 30, 302, 100);
  await finger("pointermove", 108, 302, 700);
  expect(itemAway()).toBeCloseTo(78 / 390, 1);
  await finger("pointerup", 108, 302, 1500);
  expect(shown()).toBe("item");
  await act(async () => motions.finish());
  // Slow and past the middle: the list.
  await finger("pointerdown", 10, 300, 2000);
  await finger("pointermove", 30, 302, 2100);
  await finger("pointermove", 290, 302, 3000);
  await finger("pointerup", 290, 302, 4000);
  expect(shown()).toBe("list");
  await act(async () => motions.finish());
  await press(row("north"));
  await act(async () => motions.finish());
  // Short and fast: the list too, sooner than a tap's.
  await finger("pointerdown", 10, 300, 5000);
  await finger("pointermove", 30, 302, 5016);
  await finger("pointermove", 160, 302, 5050);
  await finger("pointerup", 160, 302, 5052);
  expect(shown()).toBe("list");
  expect(motions.of(item().parentElement)?.duration).toBeLessThan(280);
});

test("a finger that goes down the page, or starts inside it, moves nothing", async () => {
  await start(atNorth);
  await finger("pointerdown", 10, 300);
  await finger("pointermove", 14, 330);
  await finger("pointermove", 120, 340);
  expect(moving()).toBe(false);
  await finger("pointerup", 120, 340);
  await finger("pointerdown", 60, 300);
  await finger("pointermove", 200, 300);
  expect(moving()).toBe(false);
  await finger("pointerup", 200, 300);
  expect(shown()).toBe("item");
});

test("a page on its way is caught where it is, and goes back", async () => {
  await start();
  await press(row("north"));
  motions.play(0.4);
  await finger("pointerdown", 200, 300, 0);
  expect(itemAway()).toBeCloseTo(0.6);
  await finger("pointermove", 278, 300, 100);
  expect(itemAway()).toBeCloseTo(0.8);
  await finger("pointerup", 278, 300, 600);
  expect(shown()).toBe("list");
});

test("under reduced motion the pages fade across and nothing slides", async () => {
  still = true;
  await start();
  await press(row("north"));
  const across = motions.of(item().parentElement);
  expect(across?.from).toEqual({ opacity: "0" });
  expect(across?.to).toEqual({ opacity: "1" });
  expect(motions.of(list().parentElement)?.to).toEqual({ opacity: "0" });
});

test("each page's … holds its own acts, and the item's head has one glyph", async () => {
  await start(atNorth);
  const labels = () =>
    [...document.querySelectorAll(".matter-sheets:not([data-leaving]) .matter-action")].map(
      (each) => each.textContent?.trim(),
    );
  // The end panel's glyph goes before the view's own act.
  expect(buttonIn(item(), "Changes")).not.toBeNull();
  expect(buttonIn(item(), "Share")).toBeNull();
  await press(buttonIn(item(), "More for The north"));
  expect(labels()).toEqual(["Share", "Changes", "About this quark", "Close window"]);
  await back();
  expect(shown()).toBe("item");
  await back();
  await press(buttonIn(list(), "More for Atlas"));
  expect(labels()).toEqual(["New entry", "About this quark", "Close window"]);
});

test.each([
  ["the desk", 1200, true],
  ["a narrow desktop window", 390, false],
])("at %s there are no pages: the drawers and heads are as they were", async (_, width, coarse) => {
  await start(atNorth, { width, coarse });
  expect(layout().hasAttribute("data-pages")).toBe(false);
  expect(container.querySelector(".hand-head, .matter-page-head")).toBeNull();
  expect(container.querySelector('button[aria-label$="sidebar"]')).not.toBeNull();
  await press(row("south"));
  expect(motions.all()).toEqual([]);
  // Its sides are still the head's to put away.
  await press(container.querySelector('button[aria-label="Hide sidebar"]'));
  expect(list().hasAttribute("inert")).toBe(true);
});

test("a press on the title scrolls the page to its top, and the head draws its line while it is scrolled", async () => {
  await start(atNorth);
  const page = one(".matter-sidebar-main article");
  const went: ScrollToOptions[] = [];
  page.scrollTo = ((to: ScrollToOptions) => went.push(to)) as typeof page.scrollTo;
  const head = one(".matter-sidebar-main .hand-head");
  // Its top is the head's foot.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function rect(
    this: HTMLElement,
  ) {
    return this === head ? new DOMRect(0, 0, 390, 48) : new DOMRect(0, 48, 390, 700);
  });
  const scroll = (top: number) =>
    act(async () => {
      page.scrollTop = top;
      page.dispatchEvent(new Event("scroll"));
    });
  await scroll(120);
  expect(head.hasAttribute("data-scrolled")).toBe(true);
  expect(one(".matter-sidebar .hand-head").hasAttribute("data-scrolled")).toBe(false);
  await press(one(".matter-sidebar-main .hand-head-name"));
  expect(went).toEqual([{ top: 0, behavior: "smooth" }]);
  await scroll(0);
  expect(head.hasAttribute("data-scrolled")).toBe(false);
});

test("the phone's shell hears as Back comes to leave the app, and as it no longer does", async () => {
  device(390, true);
  saveArea(opened);
  const said: boolean[] = [];
  const phone = scriptedPhone([]);
  const shell = { ...phone.bridge, backLeaves: (leaves: boolean) => void said.push(leaves) };
  const on = phoneDevice(shell, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms device={on} starting={[[windowAreaAtom, startedAt(EMPTY_AREA, "conversation")]]}>
        <MatterWorkspace device={on} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(home()).toBe(false);
  expect(said).toEqual([]);
  await back();
  expect(home()).toBe(true);
  expect(said).toEqual([true]);
  await act(async () =>
    container.querySelector<HTMLElement>(".nucleus-mark")?.closest("button")?.click(),
  );
  expect(home()).toBe(false);
  expect(said).toEqual([true, false]);
});

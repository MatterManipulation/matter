// @vitest-environment jsdom
// A quark's window in the hand: its list and its item as pages, one motion
// for them (a tap's, a finger's from the edge, the system's Back as it moves),
// the head of each, and what Back does there.
import {
  AgentConversation,
  ConfirmModal,
  Icon,
  SidebarLayout,
  useFullPage,
  useSidebar,
  WindowActions,
} from "@matter/ui";
import * as Schema from "effect/Schema";
import { act, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp, MatterWorkspace } from "../src/renderer/App.tsx";
import { connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { pageStart, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import {
  EMPTY_AREA,
  navigated,
  started,
  opened as startedAt,
  type WindowArea,
  withPage,
} from "../src/renderer/window-area.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge, FinishedCard } from "../src/sdk/desktop.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";
import { defineUi, type LayoutProps, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate } from "../src/sdk/window/everywhere.tsx";
import { agentBridge, desktopBridge, heldAs } from "./bridge-fixture.ts";
import { type FakeMotions, fakeMotions } from "./fake-motions.ts";
import { buttonIn, press, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";
import { quarkOf, quarkWindow, stateOf, WITH_WINDOW } from "./window-fixture.ts";

const views = defineViews({
  all: { title: "All", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
  part: { title: "Part", params: Schema.Struct({}), parent: "all" },
  parts: { title: "Parts", params: Schema.Struct({}) },
  piece: { title: "Piece", params: Schema.Struct({}), parent: "parts" },
  paper: { title: "Paper", params: Schema.Struct({}) },
  thread: { title: "Thread", params: Schema.Struct({ id: Schema.String }) },
});
const ROWS = ["north", "south", "west"];
const did: string[] = [];
/** The end panel draws a conversation, `side`, as a review's might. */
let aside = false;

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
      endPanel={
        aside ? (
          <AgentConversation agent={{ key: "side", name: "Ada" }} onOpenLink={() => {}} />
        ) : (
          <button type="button">A change</button>
        )
      }
      endPanelLabel="Changes"
      endPanelIcon="history"
    >
      {children}
    </SidebarLayout>
  );
}
function Entry({ params }: PlaceProps<typeof views, "entry">) {
  const [asking, setAsking] = useState(false);
  const { showList } = useSidebar();
  useWindowName(`The ${params.id}`);
  return (
    <article>
      <WindowActions
        actions={[{ label: "Share", icon: "share", onSelect: () => did.push("share") }]}
      />
      <h2 tabIndex={-1}>Words of {params.id}</h2>
      <input aria-label="Note" />
      <button type="button" onClick={showList}>
        End it
      </button>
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
      thread: ({ params }) => (
        <AgentConversation agent={{ key: params.id, name: "Ada" }} onOpenLink={() => {}} />
      ),
    },
    layout: Layout,
  }),
};
const atlasOf = (kit: string) =>
  quarkOf(
    "atlas",
    { ...WITH_WINDOW, title: "Atlas", kit, views: viewsManifest(views) },
    { run: 1, rendererUrl: "app://matter/quarks/atlas/ui.js" },
  );

let motions: FakeMotions;
let still = false;
beforeEach(() => {
  localStorage.clear();
  did.length = 0;
  aside = false;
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
async function start(
  area: WindowArea = opened,
  {
    width = 390,
    coarse = true,
    kit = KIT,
    ...told
  }: { width?: number; coarse?: boolean; kit?: string } & Partial<DesktopBridge> = {},
) {
  device(width, coarse);
  saveArea(area);
  const state = async () => stateOf(atlasOf(kit));
  const bridge = desktopBridge({ platform: "darwin", state, ...told });
  await act(async () =>
    root.render(
      <MatterApp bridge={bridge} agentBridge={agentBridge({})} loadQuark={async () => ui} />,
    ),
  );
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

const finger = (type: string, x: number, y = 300, at = 0, on: Element = item()) =>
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
    on.dispatchEvent(event);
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

test("the head's arrow goes back and leaves a card that waits; the system's Back puts the card away first", async () => {
  const asks: ConfirmationRequest = {
    id: "outside",
    title: "Add a repository?",
    rows: [],
    confirmLabel: "Add",
    askedAt: 2,
    requester: { id: "code", installation: "code", title: "Code" },
    caller: { kind: "outside" },
  };
  await start(atNorth, {
    confirmations: {
      snapshot: async () => [asks],
      subscribe: () => () => {},
      resolve: async () => ({ ok: true }),
    },
  });
  const card = () => document.querySelector(".hand-card-layer:not([data-leaving]) > .hand-card");
  const before = card();
  expect(before?.textContent).toContain("Add a repository?");
  await press(buttonIn(item(), "Back to Atlas"));
  await act(async () => motions.finish());
  expect(shown()).toBe("list");
  expect(card()).toBe(before);
  await press(row("south"));
  await act(async () => motions.finish());
  expect(await back()).toBe(true);
  expect(card()).toBeNull();
  expect(shown()).toBe("item");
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

test("a view whose item is gone returns to the list, as Back does", async () => {
  await start(atNorth);
  await press(buttonIn(item(), "End it"));
  expect(shown()).toBe("list");
  expect(motions.of(item().parentElement)?.to.transform).toBe("translate3d(100%,0,0)");
  expect(home()).toBe(false);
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

/** Settings in the hand, on its list, at the first of the computers `names`. */
async function settingsOf(...names: string[]) {
  device(390, true);
  const on = phoneDevice(scriptedPhone([]).bridge, pageStorage());
  const held = names.map((name, n) =>
    heldAs(
      desktopBridge({
        computer: { ...computerNamed(name, n + 1), icon: "desktop" },
        state: async () => stateOf(atlasOf(KIT)),
      }),
      agentBridge({}),
    ),
  );
  await act(async () =>
    root.render(
      <ShellAtoms
        device={on}
        held={connections(null, held)}
        starting={[[windowAreaAtom, withPage(started(["settings"]), "settings", "list")]]}
      >
        <MatterWorkspace device={on} loadQuark={async () => ui} />
      </ShellAtoms>,
    ),
  );
  while (!container.querySelector(".matter-sidebar"))
    await act(() => new Promise<void>((done) => setTimeout(done, 20)));
}
/** Picks the first of what Settings' search finds for `words`. */
async function find(words: string) {
  await typeInto(container.querySelector('input[aria-label^="Search"]'), words);
  await press(container.querySelector('[aria-label="Settings found"] button'));
}
const headLine = (page: HTMLElement) => page.querySelector(".hand-head-computer")?.textContent;

test("a page of a computer's that search finds names it under its title while there are several", async () => {
  await settingsOf("studio", "mini");
  // A page over Providers, and a quark's.
  for (const [words, title] of [
    ["Continue interrupted", "All agents"],
    ["Atlas", "Atlas"],
  ] as const) {
    await find(words);
    expect(item().querySelector(".hand-head-title")?.textContent).toBe(title);
    expect(headLine(item())).toBe("studio");
    // The list isn't one of its pages.
    expect(headLine(list())).toBeUndefined();
    while (shown() === "item") await back();
  }
  // The device's own says none, and a page with the computers' menu says it there alone.
  await find("Theme");
  expect(headLine(item())).toBeUndefined();
  await back();
  await find("Schedules");
  expect(headLine(item())).toBeUndefined();
  expect(item().querySelector(".settings-computer-name")?.textContent).toBe("studio");
});

test("with one computer no page of Settings names it", async () => {
  await settingsOf("studio");
  await find("Continue interrupted");
  expect(item().querySelector(".hand-head-title")?.textContent).toBe("All agents");
  expect(headLine(item())).toBeUndefined();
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

test("the phone's shell hears as the page in front is bare, and no longer is under home", async () => {
  const said: boolean[] = [];
  device(390, true);
  const state = async () => stateOf(atlasOf(KIT));
  const page = pageStart({
    bridge: desktopBridge({ platform: "darwin", state }),
    agent: agentBridge({}),
  });
  const on = { ...page.device, bare: (bare: boolean) => void said.push(bare) };
  await act(async () =>
    root.render(
      <ShellAtoms device={on} held={page.held} starting={[[windowAreaAtom, atView("paper")]]}>
        <MatterWorkspace device={on} loadQuark={async () => ui} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  await press(buttonIn(item(), "Page 1"));
  expect(said).toEqual([true]);
  await act(async () =>
    container.querySelector<HTMLElement>(".nucleus-mark")?.closest("button")?.click(),
  );
  expect(home()).toBe(true);
  expect(said).toEqual([true, false]);
  await act(async () =>
    container.querySelector<HTMLElement>(".nucleus-mark")?.closest("button")?.click(),
  );
  expect(said).toEqual([true, false, true]);
  await back();
  expect(said).toEqual([true, false, true, false]);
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

test("a finger's whole way heard at once, as a phone that stalls tells it, counts from where it came down", async () => {
  await start(atNorth);
  await finger("pointerdown", 10, 300, 0);
  await finger("pointermove", 310, 302, 120);
  expect(itemAway()).toBeGreaterThan(0.7);
  await finger("pointerup", 310, 302, 124);
  expect(shown()).toBe("list");
  await act(async () => motions.finish());
  await press(row("north"));
  await act(async () => motions.finish());
  // Short, by its speed.
  await finger("pointerdown", 10, 300, 1000);
  await finger("pointermove", 160, 302, 1120);
  await finger("pointerup", 160, 302, 1124);
  expect(shown()).toBe("list");
  await act(async () => motions.finish());
  await press(row("north"));
  await act(async () => motions.finish());
  // Short, and held still before it lifts: it comes back.
  await finger("pointerdown", 10, 300, 2000);
  await finger("pointermove", 160, 302, 2120);
  await finger("pointerup", 160, 302, 2300);
  expect(shown()).toBe("item");
});

test("a finger that rests at the edge and then flicks goes by the flick", async () => {
  await start(atNorth);
  await finger("pointerdown", 10, 300, 0);
  await finger("pointermove", 30, 301, 600);
  await finger("pointermove", 70, 302, 608);
  await finger("pointermove", 130, 302, 624);
  await finger("pointerup", 130, 302, 626);
  expect(shown()).toBe("list");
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

test("a finger from the edge does what Back does where no page returns: once, and only past the point a page would", async () => {
  await start(atView("piece"));
  const across = async (to: number, from: number) => {
    await finger("pointerdown", 10, 300, from);
    await finger("pointermove", 30, 302, from + 100);
    await finger("pointermove", to, 302, from + 1000);
    expect(moving()).toBe(false);
    await finger("pointerup", to, 302, from + 2000);
  };
  // Its parent isn't the list: short of the middle nothing, past it the parent.
  await across(150, 0);
  expect(item().textContent).toContain("A piece");
  await across(290, 3000);
  expect(item().textContent).toContain("Every part");
  expect(shown()).toBe("item");
  // At the list, home.
  await back();
  await act(async () => motions.finish());
  expect(shown()).toBe("list");
  expect(home()).toBe(false);
  await across(290, 6000);
  expect(home()).toBe(true);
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

test("a finger on what lies over the window leaves a page on its way alone", async () => {
  await start();
  await press(row("north"));
  motions.play(0.4);
  await finger("pointerdown", 38, 760, 0, one(".nucleus-mark"));
  await finger("pointerup", 38, 760, 100, one(".nucleus-mark"));
  expect(shown()).toBe("item");
  expect(motions.of(item().parentElement)).toMatchObject({
    to: { transform: "translate3d(0%,0,0)" },
  });
});

test("from the edge, what was scrolled across takes the finger back first", async () => {
  await start(atNorth);
  const table = document.createElement("div");
  table.style.overflowX = "auto";
  item().append(table);
  const across = async () => {
    await finger("pointerdown", 10, 300, 0, table);
    await finger("pointermove", 30, 302, 100, table);
    await finger("pointermove", 108, 302, 700, table);
  };
  table.scrollLeft = 80;
  await across();
  expect(moving()).toBe(false);
  await finger("pointerup", 108, 302, 1500, table);
  table.scrollLeft = 0;
  await across();
  expect(moving()).toBe(true);
  await finger("pointerup", 108, 302, 1500, table);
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

const labels = () =>
  [...document.querySelectorAll(".matter-sheets:not([data-leaving]) .matter-action")].map((each) =>
    each.textContent?.trim(),
  );
/** Presses a row of the sheet that shows. */
const choose = (label: string) =>
  press(
    [
      ...document.querySelectorAll<HTMLElement>(
        ".matter-sheets:not([data-leaving]) .matter-action",
      ),
    ].find((each) => each.textContent?.trim() === label),
  );

test("each page's … holds its own acts, and the item's head has one glyph", async () => {
  await start(atNorth);
  // The end panel's glyph goes before the view's own act.
  const changes = buttonIn(item(), "Changes")?.querySelector("svg")?.innerHTML;
  expect(renderToStaticMarkup(<Icon name="history" />)).toContain(changes);
  expect(buttonIn(item(), "Share")).toBeNull();
  await press(buttonIn(item(), "More for The north"));
  // The glyph beside it is the end panel's one way there.
  expect(labels()).toEqual(["Share", "About this quark", "Open windows", "Close window"]);
  await back();
  expect(shown()).toBe("item");
  await back();
  await press(buttonIn(list(), "More for Atlas"));
  expect(labels()).toEqual(["New entry", "About this quark", "Open windows", "Close window"]);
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
  // Known by now, the page's scroller is measured no more.
  const measured = vi.mocked(HTMLElement.prototype.getBoundingClientRect).mock.calls.length;
  await scroll(240);
  expect(HTMLElement.prototype.getBoundingClientRect).toHaveBeenCalledTimes(measured);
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

/** The page's front window, to the desktop's eye. */
const front = () => one('.floating-window[aria-current="true"]').getAttribute("aria-label");
const openWindows = () => document.querySelector('[role="dialog"][aria-label="Open windows"]');
const goHome = () => press(container.querySelector(".nucleus-mark"));
/** Whether the windows are out of reach (jsdom draws no `inert` of its own). */
const outOfReach = () => one(".matter-workspace").inert === true;

test("Open windows, just over Close window in every page's …, goes from one to another; the page a window was left at is kept", async () => {
  await start(startedAt(atNorth, "settings"));
  while (!container.querySelector('[data-window-id="settings"] .hand-head'))
    await act(() => new Promise<void>((done) => setTimeout(done, 20)));
  const atlasPage = (selector: string) => one(`[data-window-id="${ATLAS}"] ${selector}`);
  await press(one('[data-window-id="settings"] .hand-head [aria-label^="More for"]'));
  expect(labels().slice(-2)).toEqual(["Open windows", "Close window"]);
  await choose("Open windows");
  expect(openWindows()).not.toBeNull();
  await press(buttonIn(openWindows(), "Atlas · The north"));
  expect(front()).toBe("Atlas · The north");
  await press(buttonIn(atlasPage(".matter-sidebar-main"), "Changes"));
  await press(atlasPage('.matter-end-panel [aria-label^="More for"]'));
  await choose("Open windows");
  await press(buttonIn(openWindows(), "Settings"));
  await press(one('[data-window-id="settings"] .hand-head [aria-label^="More for"]'));
  await choose("Open windows");
  await press(buttonIn(openWindows(), "Atlas · The north"));
  // Only come back to, it is as it was left.
  expect(atlasPage(".matter-end-panel").hasAttribute("inert")).toBe(false);
});

test("a notification's place shows over whatever page its window was at", async () => {
  let tell = (_: UnseenNotification) => {};
  const ready: UnseenNotification = {
    id: "n1",
    at: 1,
    quark: { id: "atlas", title: "Atlas", installation: "atlas" },
    notification: { title: "South is ready", place: { view: "entry", params: { id: "south" } } },
  };
  await start(atNorth, {
    notifications: {
      ...desktopBridge().notifications,
      snapshot: async () => ({ unseen: [ready], allowed: {} }),
      onShow: (listener) => {
        tell = listener;
        return () => {};
      },
    },
  });
  await press(buttonIn(item(), "Changes"));
  expect(shown()).toBe("end");
  await act(async () => tell(ready));
  await press(buttonIn(document.querySelector(".hand-card[data-line]"), "Open South is ready"));
  expect(shown()).toBe("item");
  expect(item().textContent).toContain("Words of south");
});

test("a quark made before the hand has its page in its list's …, named as the page is", async () => {
  await start(withPage(atNorth, ATLAS, "list"), { kit: "2026.12.28.22" });
  // Its content says so to the styles, whose icon buttons are narrower there.
  expect(list().closest("[data-before-hand]")).not.toBeNull();
  await press(buttonIn(list(), "More for Atlas"));
  expect(labels()).toContain("The north");
  await choose("The north");
  expect(shown()).toBe("item");
  await press(buttonIn(item(), "More for The north"));
  expect(labels()).not.toContain("The north");
});

test("a quark made before the hand opens at its own view, as it did before, and Back goes to its list", async () => {
  await start(EMPTY_AREA, { kit: "2026.12.28.22" });
  const tile = () => buttonIn(one(".nucleus-panel"), "Atlas");
  await press(tile());
  expect(shown()).toBe("item");
  await back();
  expect(shown()).toBe("list");
  // Opened again from home, it is at its own view again.
  await back();
  expect(home()).toBe(true);
  await press(tile());
  expect(shown()).toBe("item");
});

test("a turn that ended says so while its conversation isn't on the page that shows, or is under home", async () => {
  let tell = (_: FinishedCard) => {};
  const onThread = withPage(
    navigated(opened, ATLAS, { view: "thread", params: { id: "north" } }),
    ATLAS,
    "item",
  );
  await start(onThread, {
    onFinished: (listener) => {
      tell = listener;
      return () => {};
    },
  });
  let turns = 0;
  const said = async () => {
    turns += 1;
    const line = `Turn ${turns} ended`;
    const conversation = { kind: "quark", installation: "atlas", key: "north" } as const;
    await act(async () => tell({ id: `f${turns}`, from: "Atlas", line, conversation }));
    return document.body.textContent?.includes(line);
  };
  expect(await said()).toBe(false);
  await press(buttonIn(item(), "Changes"));
  expect(await said()).toBe(true);
  await back();
  expect(await said()).toBe(false);
  await back();
  expect(shown()).toBe("list");
  expect(await said()).toBe(true);
});

test("news of a turn opens the page its conversation was drawn on", async () => {
  aside = true;
  let tell = (_: FinishedCard) => {};
  await start(atNorth, {
    onFinished: (listener) => {
      tell = listener;
      return () => {};
    },
  });
  const conversation = { kind: "quark", installation: "atlas", key: "side" } as const;
  await act(async () => tell({ id: "f", from: "Atlas", line: "Reviewed", conversation }));
  const card = [...document.querySelectorAll(".hand-card[data-line]")].find((each) =>
    each.textContent?.includes("Reviewed"),
  );
  await press(buttonIn(card, "Open Atlas"));
  expect(shown()).toBe("end");
});

test.each([
  ["in the hand home over a finished conversation doesn't keep it quiet", true],
  ["home in a narrow desktop window keeps the conversation behind it quiet, as before", false],
])("%s", async (_, coarse) => {
  let tell = (_: FinishedCard) => {};
  await start(startedAt(EMPTY_AREA, "conversation"), {
    coarse,
    onFinished: (listener) => {
      tell = listener;
      return () => {};
    },
  });
  const finished = { from: "Matter", conversation: { kind: "matter" } } as const;
  // A card on its way out is no news: the test before may have left one sinking.
  const says = (line: string) =>
    [...document.querySelectorAll("[data-matter-overlay]:not([data-leaving])")].some((card) =>
      card.textContent?.includes(line),
    );
  await act(async () => tell({ ...finished, id: "f1", line: "Seen as it ended" }));
  expect(says("Seen as it ended")).toBe(false);
  await goHome();
  expect(home()).toBe(true);
  await act(async () => tell({ ...finished, id: "f2", line: "Ended under home" }));
  expect(says("Ended under home")).toBe(coarse);
});

test("home over a window takes it out of reach in the hand, and gives it back as the window shows", async () => {
  await start(atNorth);
  expect(outOfReach()).toBe(false);
  await goHome();
  expect(home()).toBe(true);
  expect(outOfReach()).toBe(true);
  expect(one(".matter-workspace").contains(document.activeElement)).toBe(false);
  await goHome();
  expect(home()).toBe(false);
  expect(outOfReach()).toBe(false);
});

test("home in a narrow desktop window leaves the window as it was", async () => {
  await start(atNorth, { coarse: false });
  await goHome();
  expect(home()).toBe(true);
  expect(outOfReach()).toBe(false);
});

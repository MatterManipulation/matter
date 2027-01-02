// @vitest-environment jsdom
// Which page a window shows in the hand, its list or its item: as each way
// into it opens it, kept and restored with the area; what the hand is; and a
// quark's layout, which stays while the view inside it changes.
import { useInHand, useWindowInSight } from "@matter/ui";
import { WindowFrameContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, type ReactNode, useContext, useState } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { navigated, started, type WindowArea, withPage } from "../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { defineUi, type LayoutProps } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate } from "../src/sdk/window/everywhere.tsx";
import type { ShellRequest, WindowReply } from "../src/sdk/windows.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { buttonIn, press } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { quarkOf, quarkWindow, WITH_WINDOW } from "./window-fixture.ts";

const views = defineViews({
  list: { title: "List", params: Schema.Struct({}) },
  entry: { title: "Entry", params: Schema.Struct({ id: Schema.String }) },
});
const north = { view: "entry", params: { id: "north" } };

/** The frame the last drawn view is in, as the view reads it. */
let frame: {
  at: string | undefined;
  go(to: "list" | "item"): void;
  inHand: boolean;
  inSight: boolean;
};
function Reads({ children }: { children?: ReactNode }) {
  const page = useContext(WindowFrameContext)?.page;
  const inSight = useWindowInSight();
  frame = { at: page?.at, go: (to) => page?.go(to), inHand: useInHand(), inSight };
  return <p>{children}</p>;
}
const plain: QuarkUiModule = {
  default: defineUi({
    views,
    components: {
      list: () => <Reads>all</Reads>,
      entry: ({ params }) => <Reads>{params.id}</Reads>,
    },
  }),
};

const atlas = quarkOf(
  "atlas",
  { ...WITH_WINDOW, title: "Atlas", views: viewsManifest(views), kit: KIT },
  { run: 1, rendererUrl: "app://matter/quarks/atlas/ui.js" },
);

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());
rootPerTest();

/** The page's width, and whether its pointer is a finger. */
function device(width: number, coarse: boolean) {
  const was = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: was });
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
    addEventListener() {},
    removeEventListener() {},
  }));
}

/** Matter's page with Atlas, opened on `area`; answers how an agent asks it. */
async function start(area: WindowArea = started([]), ui = plain) {
  saveArea(area);
  let answer: ((request: ShellRequest) => Promise<WindowReply>) | undefined;
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => ({
      quarks: [atlas],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready" as const,
    }),
    answerWindows(next) {
      answer = next;
      return () => {};
    },
  });
  await act(async () => root.render(<MatterApp bridge={bridge} loadQuark={async () => ui} />));
  await act(async () => {});
  return async (request: Omit<Extract<ShellRequest, { action: "open" }>, "action" | "quark">) => {
    let reply: Promise<WindowReply> | undefined;
    await act(async () => {
      reply = answer?.({ action: "open", quark: "atlas", ...request });
    });
    await act(async () => {});
    expect(await reply).toMatchObject({ ok: true });
  };
}
/** The area as the page saves it when it goes. */
const kept = () => {
  window.dispatchEvent(new Event("pagehide"));
  return savedArea();
};
/** Presses `label` in the mark's bar, where the tiles are. */
async function pressTile(label: string) {
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="dialog"][aria-label^="Matter"]',
  );
  if (mark?.getAttribute("aria-expanded") !== "true") await press(mark);
  // A tile says its quark is open after its name.
  await press(
    container.querySelector(
      `.nucleus-menu :is(button[aria-label="${label}"], button[aria-label^="${label},"])`,
    ),
  );
}
const atNorth = navigated(started([quarkWindow("atlas")]), "quark:atlas", north);

test("a tile opens the list, and takes a window at an item to its list, its place kept", async () => {
  await start();
  await pressTile("Atlas");
  expect(frame.at).toBe("list");
  await act(async () => frame.go("item"));
  expect(frame.at).toBe("item");
  await pressTile("Atlas");
  expect(frame.at).toBe("list");
  expect(kept().open).toEqual(["quark:atlas"]);
});

test("a tile keeps the place of the window it takes to its list", async () => {
  await start(withPage(atNorth, "quark:atlas", "item"));
  await pressTile("Atlas");
  expect(frame.at).toBe("list");
  expect(kept().places["quark:atlas"]).toEqual(north);
});

test("an open at a place goes to the item, in a new window and in one already there", async () => {
  const open = await start();
  await open(north);
  expect(frame.at).toBe("item");
  await act(async () => frame.go("list"));
  await open(north);
  expect(frame.at).toBe("item");
  // Asked for by name, the first view is a place too: nothing is read from the params.
  await open({ view: "list" });
  expect(kept().pages).toEqual({ "quark:atlas": "item", "quark:atlas#2": "item" });
});

test("a window named with no place is only brought forward, as it was", async () => {
  const open = await start(withPage(atNorth, "quark:atlas", "item"));
  await open({ window: "quark:atlas" });
  expect(frame.at).toBe("item");
  await act(async () => frame.go("list"));
  await open({ window: "quark:atlas" });
  expect(frame.at).toBe("list");
});

test("Settings opens on its list, and at what it was asked for on that", async () => {
  await start(atNorth);
  await pressTile("Settings");
  expect(kept().pages.settings).toBe("list");
  await press(container.querySelector('button[aria-label="About this quark"]'));
  expect(kept().pages.settings).toBe("item");
});

test.each(["list", "item"] as const)("a window left at its %s comes back there", async (page) => {
  await start(withPage(atNorth, "quark:atlas", page));
  expect(frame.at).toBe(page);
  expect(container.textContent).toContain("north");
});

test.each([
  [390, true, true],
  [390, false, false],
  [1024, true, false],
  [1024, false, false],
])("a page %i px wide, under a finger %s, is in the hand: %s", async (width, coarse, inHand) => {
  device(width, coarse);
  await start(atNorth);
  expect(document.documentElement.hasAttribute("data-hand")).toBe(inHand);
  expect(container.querySelector(".app-root")?.hasAttribute("data-hand")).toBe(inHand);
  expect(frame.inHand).toBe(inHand);
});

test.each([
  ["a phone", 390, true, false],
  ["a computer", 1024, false, true],
])("the page of %s put away has its window in sight: %s", async (_, width, coarse, inSight) => {
  device(width, coarse);
  await start(atNorth);
  expect(frame.inSight).toBe(true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  onTestFinished(() => hidden.mockRestore());
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(frame.inSight).toBe(inSight);
  hidden.mockReturnValue(false);
  await act(async () => document.dispatchEvent(new Event("visibilitychange")));
  expect(frame.inSight).toBe(true);
});

test("a phone unfolded at home has its window in sight", async () => {
  device(390, true);
  await start(atNorth);
  await press(container.querySelector(".nucleus-mark"));
  expect(frame.inSight).toBe(false);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
  await act(async () => window.dispatchEvent(new Event("resize")));
  expect(frame.inSight).toBe(true);
});

test("at the desk the page is kept and draws nothing else", async () => {
  await start(withPage(atNorth, "quark:atlas", "item"));
  const drawn = container.innerHTML;
  await act(async () => frame.go("list"));
  expect(frame.at).toBe("list");
  expect(container.innerHTML).toBe(drawn);
});

test("a quark's layout stays mounted, with what it holds, while the view inside it changes", async () => {
  function Layout({ client, place, children }: LayoutProps<typeof views>) {
    const navigate = useNavigate<typeof views>();
    const [count, setCount] = useState(0);
    return (
      <section aria-label="Layout" data-client={typeof client.pickFile}>
        <output>{place.view === "entry" ? place.params.id : "all"}</output>

        <button type="button" onClick={() => setCount(count + 1)}>
          Count {count}
        </button>
        <button type="button" onClick={() => navigate("entry", { id: "south" })}>
          Go south
        </button>
        {children}
      </section>
    );
  }
  const list = () => <em>every entry</em>;
  const entry = ({ params }: { params: { id: string } }) => <em>entry {params.id}</em>;
  await start(started([quarkWindow("atlas")]), {
    default: defineUi({ views, components: { list, entry }, layout: Layout }),
  });
  const layout = container.querySelector('[aria-label="Layout"]');
  expect(layout?.querySelector("em")?.textContent).toBe("every entry");
  expect(layout?.getAttribute("data-client")).toBe("function");
  await press(buttonIn(container, "Count 0"));
  await press(buttonIn(container, "Go south"));
  expect(container.querySelector('[aria-label="Layout"]')).toBe(layout);
  expect(layout?.querySelector("em")?.textContent).toBe("entry south");
  expect(layout?.querySelector("output")?.textContent).toBe("south");
  expect(buttonIn(container, "Count 1")).not.toBeNull();
});

// @vitest-environment jsdom
// A quark's window that changes computer at the same source keeps what its
// code mounted: its frame and sidebar as they were, while the place beside
// them is drawn anew for the other computer, reading it. Each computer loads
// its own copy of the quark's code, as two computers' packages are two
// modules; their IDs collide, as each computer mints its own.
import { RunOn, SidebarLayout } from "@matter/ui";
import { act, type ReactNode, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { navigated, quarkWindowId, started, type WindowArea } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor, QuarkUiModule, QuarkViewProps } from "../src/sdk/contracts.ts";
import { defineUi, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import type { Navigate } from "../src/sdk/views.ts";
import { On, useEverywhere, useNavigate } from "../src/sdk/window/everywhere.tsx";
import { useLive } from "../src/sdk/window/hooks.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { AT_COMMIT, computer, items, reached, STUDIO, views } from "./spans-fixture.tsx";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

/** Each sidebar and page a copy of the code mounted, once committed. */
let mounted: { side: Set<symbol>; page: Set<symbol> };
const mounts = () => ({ side: mounted.side.size, page: mounted.page.size });
/** One `part` of the code, counted as it mounts. */
function useMounted(part: "side" | "page") {
  const [me] = useState(() => Symbol(part));
  useEffect(() => void mounted[part].add(me), [me, part]);
}

/**
 * One copy of Board's code, as one computer's package loads it: a frame
 * shaped as Code's is (each place draws it, the sidebar beside the place).
 * Its sidebar lists the items of every computer that runs Board at this
 * source, each row under `On` for its computer, and keeps what the person
 * did in it (a fold, a search, a pick by `on` and ID). A row's press opens
 * its item by `useNavigate`; its "here" press opens it by the `navigate`
 * the place was given; a second reader of every computer's list can be
 * closed. Unless it `reads` everywhere, its sidebar lists its own computer's
 * items alone, with `RunOn` over them. The page says what it reads, by whom it is drawn, and names
 * the window after it.
 */
function boardCode({ reads = true }: { readonly reads?: boolean } = {}): QuarkUiModule {
  function Row({
    item,
    picked,
    pick,
    given,
  }: {
    item: { id: string; title: string };
    picked: boolean;
    pick(): void;
    given: Navigate<typeof views>;
  }) {
    const navigate = useNavigate<typeof views>();
    return (
      <li>
        <button
          type="button"
          aria-current={picked || undefined}
          onClick={() => {
            pick();
            navigate("item", { id: item.id });
          }}
        >
          {item.title}
        </button>
        <button
          type="button"
          aria-label={`${item.title} by the place's navigate`}
          onClick={() => given("item", { id: item.id })}
        >
          here
        </button>
      </li>
    );
  }
  /** A second reader of every computer's list, which the person can close. */
  function Second() {
    useEverywhere(items.items);
    return null;
  }
  function Side({ given }: { given: Navigate<typeof views> }) {
    useMounted("side");
    return reads ? <Everywhere given={given} /> : <HereOnly />;
  }
  /** A sidebar that reads its own computer alone. */
  function HereOnly() {
    const listed = useLive(items.items);
    const [query, setQuery] = useState("");
    return (
      <div className="board-side">
        <input
          aria-label="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <RunOn />
        <ul>
          {listed.map((item) => (
            <li key={item.id}>{item.title}</li>
          ))}
        </ul>
      </div>
    );
  }
  function Everywhere({ given }: { given: Navigate<typeof views> }) {
    const everywhere = useEverywhere(items.items);
    const [second, setSecond] = useState(true);
    const [folded, setFolded] = useState(false);
    const [query, setQuery] = useState("");
    const [picked, setPicked] = useState<string | null>(null);
    return (
      <div className="board-side">
        <button type="button" aria-pressed={folded} onClick={() => setFolded(!folded)}>
          Fold
        </button>
        <input
          aria-label="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button type="button" onClick={() => setSecond(false)}>
          Close the second reader
        </button>
        {second && <Second />}
        <p className="board-reads">
          {everywhere.map(({ name, read }) => `${name || "here"} ${read.state}`).join(", ")}
        </p>
        {!folded && (
          <ul>
            {everywhere.flatMap(({ on, read }) =>
              read.state === "ready"
                ? read.value
                    .filter((item) => item.title.includes(query))
                    .map((item) => (
                      <On key={`${on}/${item.id}`} on={on}>
                        <Row
                          item={item}
                          picked={picked === `${on}/${item.id}`}
                          pick={() => setPicked(`${on}/${item.id}`)}
                          given={given}
                        />
                      </On>
                    ))
                : [],
            )}
          </ul>
        )}
      </div>
    );
  }
  function Page({ client, id }: QuarkViewProps & { id?: string }) {
    useMounted("page");
    const listed = useLive(items.items);
    const shown = id === undefined ? listed[0] : listed.find((item) => item.id === id);
    const on = useContext(ConversationHostContext)?.connection.computer;
    useWindowName(shown?.title);
    return <output>{`${shown?.title}, host ${on}, file ${client.fileUrl("/notes")}`}</output>;
  }
  const Frame = ({ children, given }: { children: ReactNode; given: Navigate<typeof views> }) => (
    <SidebarLayout width={230} sidebar={<Side given={given} />}>
      {children}
    </SidebarLayout>
  );
  return {
    default: defineUi({
      views,
      components: {
        home: function Home({ client }: PlaceProps<typeof views, "home">) {
          const navigate = useNavigate<typeof views>();
          return (
            <Frame given={navigate}>
              <Page client={client} />
            </Frame>
          );
        },
        item: function Item({ client, params }: PlaceProps<typeof views, "item">) {
          const navigate = useNavigate<typeof views>();
          return (
            <Frame given={navigate}>
              <Page client={client} id={params.id} />
            </Frame>
          );
        },
      },
    }),
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  mounted = { side: new Set(), page: new Set() };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** The Mac's own window with the Studio reached, Board's window on the Mac
 * (and `area`'s others, when given). */
async function boardOnTheMac(
  studioSource = AT_COMMIT,
  area: WindowArea = started([quarkWindow("board", 1, HERE)]),
  reads = true,
  studioQuark: Partial<QuarkDescriptor> = {},
) {
  // The same IDs on both computers, for different things.
  const mac = computer(HERE, "mac", [
    { id: "i1", title: "Mac plan" },
    { id: "i2", title: "Mac notes" },
  ]);
  const studio = computer(
    STUDIO,
    "studio",
    [
      { id: "i1", title: "Studio plan" },
      { id: "i2", title: "Studio logs" },
    ],
    studioSource,
    { quark: studioQuark },
  );
  saveArea(area);
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        // Each computer's package is a module of its own.
        loadQuark={async () => boardCode({ reads })}
      />,
    ),
  );
  await act(async () => {});
  await act(async () => {});
  return { mac, studio };
}

const side = () => container.querySelector<HTMLElement>(".board-side");
const page = () => container.querySelector("output")?.textContent;
const buttonIn = (scope: ParentNode | null | undefined, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  ) ?? null;

/** What the person did in the sidebar: typed a search. */
async function useTheSidebar() {
  const search = side()?.querySelector<HTMLInputElement>('input[aria-label="Search"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "plan");
    search?.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Opens the Studio's item by its row in the window's sidebar. */
async function openStudios(title: string) {
  await act(async () => buttonIn(side(), title)?.click());
  await act(async () => {});
  await act(async () => {});
}

test("a window that changes computer at the same source keeps its sidebar as it was, and draws its place anew for the other computer", async () => {
  const first = quarkWindow("board", 1, HERE);
  await boardOnTheMac(
    AT_COMMIT,
    navigated(started([first]), quarkWindowId(first), { view: "item", params: { id: "i1" } }),
  );
  expect(page()).toBe(`Mac plan, host ${HERE}, file /files-of-mac/%2Fnotes`);
  await useTheSidebar();
  const before = side();
  expect(mounts()).toEqual({ side: 1, page: 1 });
  await openStudios("Studio plan");
  // The sidebar is the one the person used: the same element, the search as typed.
  expect(side()).toBe(before);
  expect(mounts()).toEqual({ side: 1, page: 2 });
  expect(side()?.querySelector<HTMLInputElement>('input[aria-label="Search"]')?.value).toBe("plan");
  // The place is the Studio's: mounted anew, reading the Studio, its client and host the Studio's.
  expect(page()).toBe(`Studio plan, host ${STUDIO}, file /files-of-studio/%2Fnotes`);
  // The sidebar reads both computers, in the page's order: nothing moved.
  expect(rows()).toEqual(["Mac plan", "Studio plan"]);
});

/** The sidebar's rows, by their titles. */
const rows = () =>
  [...(side()?.querySelectorAll("li button:not([aria-label])") ?? [])].map(
    (row) => row.textContent,
  );
/** The window's head's computer, as it names it. */
const headComputer = () => container.querySelector(".window-title-on")?.textContent;

test("a list read everywhere holds each computer's things, IDs colliding, each said as read", async () => {
  const { mac, studio } = await boardOnTheMac();
  expect(rows()).toEqual(["Mac plan", "Mac notes", "Studio plan", "Studio logs"]);
  expect(side()?.querySelector(".board-reads")?.textContent).toBe("mac ready, studio ready");
  // One watch of each computer's list, whatever reads it.
  expect(mac.watched).toEqual(["items"]);
  expect(studio.watched).toEqual(["items"]);
  // While the window shows and reads the Studio, its Board counts as on screen there.
  expect(studio.seen.at(-1)).toEqual(["board"]);
});

test("a row of another computer opens on its computer through useNavigate, and through a navigate passed down from the place, on the window's own", async () => {
  await boardOnTheMac();
  await act(async () => buttonIn(side(), "Studio plan by the place's navigate")?.click());
  await act(async () => {});
  // The Mac's item of that ID: the place's navigate is the window's.
  expect(page()).toBe(`Mac plan, host ${HERE}, file /files-of-mac/%2Fnotes`);
  expect(headComputer()).toBe(" · mac");
  await act(async () => buttonIn(side(), "Studio plan")?.click());
  await act(async () => {});
  await act(async () => {});
  expect(page()).toBe(`Studio plan, host ${STUDIO}, file /files-of-studio/%2Fnotes`);
  expect(headComputer()).toBe(" · studio");
  // A pick kept by `on` and ID names the Studio's item alone.
  const current = [...(side()?.querySelectorAll('li button[aria-current="true"]') ?? [])];
  expect(current.map((each) => each.textContent)).toEqual(["Studio plan"]);
});

test("a row of another computer that already shows it in a window brings that window forward, and this one stays", async () => {
  const both = started([quarkWindow("board", 1, HERE), quarkWindow("board", 2, STUDIO)]);
  const area = navigated(both, quarkWindowId(quarkWindow("board", 2, STUDIO)), {
    view: "item",
    params: { id: "i1" },
  });
  await boardOnTheMac(AT_COMMIT, { ...area, active: quarkWindowId(quarkWindow("board", 1, HERE)) });
  const macWindow = () =>
    [...container.querySelectorAll<HTMLElement>(".quark-window")].map((each) => each.textContent);
  const before = macWindow();
  const first = container.querySelector(".board-side");
  await act(async () => buttonIn(first, "Studio plan")?.click());
  await act(async () => {});
  expect(macWindow()).toEqual(before);
  expect(container.querySelectorAll(".quark-window")).toHaveLength(2);
});

test("a quark's window says its computer in plain words, and no control of its title changes it", async () => {
  await boardOnTheMac();
  const header = container.querySelector("header");
  expect(header?.textContent).toContain("Board · Mac plan · mac");
  expect(container.querySelector('button[aria-label^="Computer"]')).toBeNull();
  const menus = [...(header?.querySelectorAll('[aria-haspopup="menu"]') ?? [])];
  expect(menus.map((each) => each.getAttribute("aria-label"))).toEqual([]);
});

/** The window's title, as its frame names it. */
const windowName = () =>
  container.querySelector('[role="dialog"][aria-label^="Board"]')?.getAttribute("aria-label");

test("a window none of whose views reads everywhere draws afresh on a change of computer at the same source", async () => {
  await boardOnTheMac(AT_COMMIT, started([quarkWindow("board", 1, HERE)]), false);
  await useTheSidebar();
  const before = side();
  await act(async () =>
    container.querySelector<HTMLElement>('button[aria-label^="Run on"]')?.click(),
  );
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.startsWith("studio"),
  );
  await act(async () => row?.click());
  await act(async () => {});
  await act(async () => {});
  expect(side()).not.toBe(before);
  expect(mounts()).toEqual({ side: 2, page: 2 });
  expect(side()?.querySelector<HTMLInputElement>('input[aria-label="Search"]')?.value).toBe("");
  expect([...(side()?.querySelectorAll("li") ?? [])].map((row) => row.textContent)).toEqual([
    "Studio plan",
    "Studio logs",
  ]);
});

test("the head's badge stays while any reader of the window still reads everywhere", async () => {
  await boardOnTheMac({ ...AT_COMMIT, commit: "c".repeat(40) });
  const line = () => container.querySelector(".away-chrome-spans-text")?.textContent;
  expect(line()).toBe("Board on studio is another version");
  await act(async () => buttonIn(side(), "Close the second reader")?.click());
  expect(line()).toBe("Board on studio is another version");
});

/** The head's line's control that opens the Studio's own window of Board. */
const openStudio = () => buttonIn(container, "Open Board on studio");
/** Each Board window the page draws, as its frame names it. */
const boardWindows = () =>
  [...container.querySelectorAll('[role="dialog"][aria-label^="Board"]')].map((each) =>
    each.getAttribute("aria-label"),
  );
const ANOTHER = { ...AT_COMMIT, commit: "c".repeat(40) };

test("the line of a computer whose copy is another version opens that computer's own window of it, and brings it forward at its place once it is open", async () => {
  await boardOnTheMac(ANOTHER);
  expect(openStudio()?.textContent).toBe("Open");
  await act(async () => openStudio()?.click());
  await act(async () => {});
  await act(async () => {});
  expect(boardWindows()).toEqual(["Board · Mac plan · mac", "Board · Studio plan · studio"]);
  // At a place of its own, it comes forward there: no second one opens.
  const logs = buttonIn(
    container.querySelector('[aria-label="Board · Studio plan · studio"]'),
    "Studio logs",
  );
  await act(async () => logs?.click());
  await act(async () => {});
  await act(async () => openStudio()?.click());
  await act(async () => {});
  expect(boardWindows()).toEqual(["Board · Mac plan · mac", "Board · Studio logs · studio"]);
});

test("a copy of another version that is off on its computer has no window to open", async () => {
  await boardOnTheMac(ANOTHER, undefined, true, { enabled: false });
  expect(container.querySelector(".away-chrome-spans-text")?.textContent).toBe(
    "Board on studio is another version",
  );
  expect(openStudio()).toBeNull();
});

test("the place a window names keeps naming it as the window changes computer at the same source", async () => {
  await boardOnTheMac();
  expect(windowName()).toBe("Board · Mac plan · mac");
  await openStudios("Studio plan");
  expect(windowName()).toBe("Board · Studio plan · studio");
});

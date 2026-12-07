// @vitest-environment jsdom
// A quark's window that changes computer at the same source keeps what its
// code mounted: its frame and sidebar as they were, while the place beside
// them is drawn anew for the other computer, reading it. Each computer loads
// its own copy of the quark's code, as two computers' packages are two
// modules; their IDs collide, as each computer mints its own.
import { SidebarLayout } from "@matter/ui";
import { act, type ReactNode, useContext, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { QuarkWindowView } from "../src/renderer/QuarkWindowView.tsx";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { navigated, quarkWindowId, started, type WindowArea } from "../src/renderer/window-area.ts";
import { windowPort } from "../src/renderer/window-port.ts";
import type {
  QuarkClient,
  QuarkDescriptor,
  QuarkUiModule,
  QuarkViewProps,
} from "../src/sdk/contracts.ts";
import { defineUi, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import type { Navigate } from "../src/sdk/views.ts";
import { On, useEverywhere, useNavigate } from "../src/sdk/window/everywhere.tsx";
import { useLive } from "../src/sdk/window/hooks.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { oneScreen } from "./one-screen.ts";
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
 * did in it (a search, a pick by `on` and ID). A row's press opens its item
 * by `useNavigate`; its "here" press opens it by the `navigate` the place
 * was given. The page says what it reads, by whom it is drawn, and names
 * the window after it.
 */
function boardCode(): QuarkUiModule {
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
  function Side({ given }: { given: Navigate<typeof views> }) {
    useMounted("side");
    const everywhere = useEverywhere(items.items);
    const [query, setQuery] = useState("");
    const [picked, setPicked] = useState<string | null>(null);
    return (
      <div className="board-side">
        <input
          aria-label="Search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <p className="board-reads">
          {everywhere.map(({ name, read }) => `${name || "here"} ${read.state}`).join(", ")}
        </p>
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
  );
  saveArea(area);
  await act(async () =>
    root.render(
      <MatterApp
        bridge={mac.matter}
        agentBridge={mac.agent}
        elsewhere={[reached(studio)]}
        // Each computer's package is a module of its own.
        loadQuark={async () => boardCode()}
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

// The code a window draws within one installation is its ready code, an update
// or a rebuild in place included, even in a window that reads everywhere: the
// code it drew before is kept only across a change of installation at the same
// source. Matter's page passes through loading as it rebuilds, so this is seen
// directly on QuarkWindowView.
test("a window that reads everywhere draws its installation's new code as it is rebuilt in place", async () => {
  const ignore = () => {};
  const port = windowPort(desktopBridge(), "board", 1, ignore);
  const code = (copy: string) => ({
    default: oneScreen({ View: () => <output>{copy}</output> }),
  });
  const ready = (quark: QuarkDescriptor, module: ReturnType<typeof code>): Runtime => ({
    phase: "ready",
    run: 1,
    ui: { url: quark.rendererUrl ?? "", module, port },
  });
  const draw = (quark: QuarkDescriptor, runtime: Runtime) =>
    act(async () =>
      root.render(
        <QuarkWindowView
          id="quark:board"
          quark={quark}
          runtime={runtime}
          client={{} as QuarkClient}
          location={null}
          navigate={ignore}
          open={ignore}
          peers={{
            owner: {
              on: `here/${quark.installation}`,
              computer: "here",
              name: "",
              icon: "desktop",
              installation: quark.installation,
              here: true,
            },
            all: [],
            unreached: [],
            opensEmpty: () => true,
            reading: () => ignore,
            say: ignore,
          }}
          readsEverywhere
          close={ignore}
          name={ignore}
          drawn={() => ignore}
          onViewFailure={ignore}
          onAskToFix={ignore}
          onStartAgain={ignore}
        />,
      ),
    );
  const mac: QuarkDescriptor = {
    manifest: {
      id: "board",
      title: "Board",
      version: "1",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "A board for tests.",
      window: { width: 600, height: 400 },
      operations: [],
    },
    installation: "board-mac",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: AT_COMMIT,
    rendererUrl: "/quarks/board/board-mac/ui.js",
  };
  const rebuilt = { ...mac, revision: "r2", rendererUrl: `${mac.rendererUrl}?revision=r2` };
  await draw(mac, ready(mac, code("first")));
  expect(page()).toBe("first");
  await draw(rebuilt, ready(rebuilt, code("rebuilt")));
  expect(page()).toBe("rebuilt");
});

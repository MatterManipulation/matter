// @vitest-environment jsdom
// A quark's window across computers in a test without Matter, on
// @matter/testing's `testPeers`: each computer backed by a `testWindowPort()`
// fixture, independent windows via `.window(children, { at?, quark? })`,
// `away(name)`, and `said`.
import { ComputerMark, RunOn } from "@matter/ui";
import { QuarkScopeContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, Suspense, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ComputerIcon } from "../src/sdk/computer-icons.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineUi, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import { defineViews } from "../src/sdk/views.ts";
import { On, useEverywhere, useNavigate } from "../src/sdk/window/everywhere.tsx";
import { useCall } from "../src/sdk/window/hooks.ts";
import { type Lasted, useLastingCall } from "../src/sdk/window/lasting.ts";
import {
  type TestWindowOptions,
  testClient,
  testPeers,
  testWindowPort,
} from "../src/testing/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const Item = Schema.Struct({ id: Schema.String, title: Schema.String });
const board = defineService("board", {
  items: Schema.Array(Item),
  done: { input: { id: Schema.String } },
  save: { input: { edits: Schema.Finite } },
});
const views = defineViews({
  home: { title: "Board", params: Schema.Struct({}) },
  item: { title: "Item", params: Schema.Struct({ id: Schema.String }) },
});

function Row({ item }: { item: typeof Item.Type }) {
  const navigate = useNavigate<typeof views>();
  const done = useCall(board.done);
  return (
    <li>
      <button type="button" onClick={() => navigate("item", { id: item.id })}>
        {item.title}
      </button>
      <button type="button" onClick={() => void done.run({ id: item.id })}>
        Done {item.title}
      </button>
    </li>
  );
}
function Home() {
  const everywhere = useEverywhere(board.items);
  return (
    <>
      <RunOn />
      <ul>
        {everywhere.flatMap(({ on, own, read }) =>
          read.state === "ready"
            ? read.value.map((item) => (
                <On key={`${on}/${item.id}`} on={on}>
                  <Row item={{ ...item, title: `${item.title}${own ? " (own)" : ""}` }} />
                </On>
              ))
            : [],
        )}
      </ul>
    </>
  );
}
function ItemPage({ id }: { id: string }) {
  const navigate = useNavigate<typeof views>();
  return (
    <>
      <RunOn />
      <p>{id}</p>
      <button type="button" onClick={() => navigate("home", {})}>
        Back
      </button>
    </>
  );
}
const ui = defineUi({
  views,
  components: {
    home: Home,
    item: ({ params }: PlaceProps<typeof views, "item">) => <ItemPage id={params.id} />,
  },
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function runs() {
  const mac = testWindowPort();
  mac.set(board.items, [{ id: "i1", title: "Mac plan" }]);
  const studio = testWindowPort();
  studio.set(board.items, [{ id: "i1", title: "Studio plan" }]);
  return { mac, studio };
}
async function draw(peers: ReturnType<typeof testPeers>, options?: TestWindowOptions) {
  const View = ui.View;
  if (!View) throw new Error("Board draws a window");
  const win = peers.window(
    <Suspense>
      <View client={testClient()} />
    </Suspense>,
    options,
  );
  await act(async () => root.render(win.element));
  return win;
}
const press = (words: string) =>
  act(async () =>
    [...host.querySelectorAll("button")].find((each) => each.textContent === words)?.click(),
  );

test("each computer's row reads and acts on its own run, the window's own marked, its place asked of its computer", async () => {
  const { mac, studio } = runs();
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: studio },
  ]);
  const win = await draw(computers);
  await press("Done Studio plan");
  expect(studio.calls).toEqual([{ service: "board", member: "done", input: { id: "i1" } }]);
  expect(mac.calls).toEqual([]);
  await press("Studio plan");
  expect(win.navigationRequests).toEqual([
    { on: "mac", how: "navigate", view: "home", params: {} },
    { on: "studio", how: "navigate", view: "item", params: { id: "i1" } },
  ]);
  expect(
    [...host.querySelectorAll("li > button:first-child")].map((each) => each.textContent),
  ).toEqual(["Mac plan (own)", "Studio plan"]);
});

test("a computer whose run isn't bound has no entry, the window's own too, so none is the window's own", async () => {
  const { mac, studio } = runs();
  await draw(
    testPeers([
      { name: "mac", port: mac, reached: false },
      { name: "studio", port: studio },
    ]),
  );
  expect(
    [...host.querySelectorAll("li > button:first-child")].map((each) => each.textContent),
  ).toEqual(["Studio plan"]);
});

test("at the window's place, RunOn is offered where the view opens with no params, and the window's own moves are recorded", async () => {
  const { mac, studio } = runs();
  const computers = testPeers(
    [
      { name: "mac", port: mac },
      { name: "studio", port: studio },
    ],
    { views },
  );
  const win = await draw(computers, { at: { view: "home", params: {} } });
  expect(host.querySelector('button[aria-label="Run on"]')).not.toBeNull();
  await press("Mac plan (own)");
  expect(win.navigationRequests).toEqual([
    { on: "mac", how: "navigate", view: "item", params: { id: "i1" } },
  ]);
  expect(host.textContent).toContain("i1");
  expect(host.querySelector('button[aria-label="Run on"]')).toBeNull();
  await press("Back");
  expect(win.navigationRequests.at(-1)).toEqual({
    on: "mac",
    how: "navigate",
    view: "home",
    params: {},
  });
});

const drawing = (at: Element | null | undefined) => at?.querySelector("svg")?.innerHTML;

test("RunOn offers the computers reached now, each with its icon, its button the window's own; one away isn't offered", async () => {
  const { mac, studio } = runs();
  const computers = testPeers([
    { name: "mac", icon: "laptop", port: mac },
    { name: "studio", icon: "server", port: studio },
    { name: "mini", icon: "mac-mini", port: testWindowPort() },
  ]);
  await draw(computers);
  const button = () => host.querySelector<HTMLButtonElement>('button[aria-label="Run on"]');
  await act(async () => button()?.click());
  const option = (name: string) =>
    [...document.querySelectorAll('[role="option"]')].find((each) => each.textContent === name);
  const glyph = async (icon: ComputerIcon) => {
    const apart = document.createElement("div");
    const other = createRoot(apart);
    await act(async () => other.render(<ComputerMark computer={{ name: icon, icon }} />));
    const drawn = drawing(apart);
    await act(async () => other.unmount());
    return drawn;
  };
  const chosen = (at: Element | null | undefined) =>
    drawing(at?.querySelector(".matter-menu-name"));
  expect(chosen(button())).toBe(await glyph("laptop"));
  expect(chosen(option("studio"))).toBe(await glyph("server"));
  expect(chosen(option("mini"))).toBe(await glyph("mac-mini"));
  let back = () => {};
  await act(async () => {
    back = computers.away("studio");
  });
  expect(option("studio")).toBeUndefined();
  expect(option("mini")).not.toBeUndefined();
  await act(async () => {
    computers.away("mini");
  });
  expect(button()).toBeNull();
  await act(async () => back());
  expect(button()).not.toBeNull();
});

test("a component drawn on its own in the window reads and calls the window's run, with no view of its own around it", async () => {
  const { mac, studio } = runs();
  function Count() {
    const done = useCall(board.done);
    const everywhere = useEverywhere(board.items);
    return (
      <button type="button" onClick={() => void done.run({ id: "i1" })}>
        {everywhere.map(({ name, read }) => `${name} ${read.state}`).join(", ")}
      </button>
    );
  }
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: studio },
  ]);
  const win = computers.window(
    <Suspense>
      <Count />
    </Suspense>,
  );
  await act(async () => root.render(win.element));
  await press("mac ready, studio ready");
  expect(mac.callsOf(board.done)).toEqual([{ id: "i1" }]);
});

test("a row drawn on its own under On, and a part outside any On, move their computer's place with no view around them", async () => {
  const { mac, studio } = runs();
  function Back() {
    const navigate = useNavigate<typeof views>();
    return (
      <button type="button" onClick={() => navigate("home", {})}>
        Home
      </button>
    );
  }
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: studio },
  ]);
  const win = computers.window(
    <Suspense>
      <On on={"studio" as never}>
        <Row item={{ id: "i1", title: "Studio plan" }} />
      </On>
      <Back />
    </Suspense>,
    { at: { view: "item", params: { id: "i2" } } },
  );
  await act(async () => root.render(win.element));
  await press("Studio plan");
  await press("Home");
  expect(win.navigationRequests).toEqual([
    { on: "studio", how: "navigate", view: "item", params: { id: "i1" } },
    { on: "mac", how: "navigate", view: "home", params: {} },
  ]);
});

test("a lasting call made under `On` outlives its part and lands on that computer's run", async () => {
  const { mac, studio } = runs();
  const release = studio.hold(board.save);
  const computers = testPeers([
    { name: "mac", port: mac },
    { name: "studio", port: studio },
  ]);
  const sent: Promise<Lasted<void, never>>[] = [];
  function Saver() {
    const save = useLastingCall(board.save);
    if (sent.length === 0) sent.push(save({ edits: 3 }));
    return null;
  }
  await act(async () =>
    root.render(
      computers.window(
        <On on={"studio" as never}>
          <Saver />
        </On>,
      ).element,
    ),
  );
  await act(async () => root.render(computers.window(null).element));
  expect(studio.callsOf(board.save)).toEqual([{ edits: 3 }]);
  await act(async () => release());
  expect(await sent[0]).toEqual({ outcome: "answered", ok: true, value: undefined });
  expect(mac.calls).toEqual([]);
});

test("window provides quark scope and independent route per window, recording titles and supporting navigate", async () => {
  const { mac, studio } = runs();
  const computers = testPeers(
    [
      { name: "mac", port: mac },
      { name: "studio", port: studio },
    ],
    { views },
  );
  function ScopedItem({ params }: PlaceProps<typeof views, "item">) {
    const scope = useContext(QuarkScopeContext);
    useWindowName(`Board ${params.id}`);
    return (
      <p>
        {scope?.id}/{scope?.installation}:{params.id}
      </p>
    );
  }
  const scopedUi = defineUi({
    views,
    components: { home: Home, item: ScopedItem },
  });
  const ScopedView = scopedUi.View;
  if (!ScopedView) throw new Error("Expected View");
  const win1 = computers.window(<ScopedView client={testClient()} />, {
    at: { view: "item", params: { id: "i1" } },
    quark: { id: "board", installation: "board-mac" },
  });
  const win2 = computers.window(<ScopedView client={testClient()} />, {
    at: { view: "item", params: { id: "i9" } },
    quark: { id: "board", installation: "board-mac" },
  });
  const otherHost = document.createElement("div");
  document.body.append(otherHost);
  const otherRoot = createRoot(otherHost);
  try {
    await act(async () => {
      root.render(win1.element);
      otherRoot.render(win2.element);
    });
    expect(host.textContent).toBe("board/board-mac:i1");
    expect(otherHost.textContent).toBe("board/board-mac:i9");
    expect(win1.titleChanges).toEqual(["Board i1"]);
    expect(win2.titleChanges).toEqual(["Board i9"]);
    await act(async () => win1.navigate({ view: "item", params: { id: "i2" } }));
    expect(host.textContent).toBe("board/board-mac:i2");
    expect(otherHost.textContent).toBe("board/board-mac:i9");
    expect(win1.titleChanges).toEqual(["Board i1", "Board i2"]);
    expect(win2.titleChanges).toEqual(["Board i9"]);
    expect(win1.navigationRequests).toEqual([]);
  } finally {
    await act(async () => otherRoot.unmount());
    otherHost.remove();
  }
});

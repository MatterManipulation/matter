// @vitest-environment jsdom
// A quark's window drawn in a test without Matter, on @matter/testing's port:
// typed refs keyed by (service, member), independent per-window routes,
// settings, calls/callsOf, follows/following, hold, fail, testFailure, and
// testClient.

import { SidebarLayout, useSidebar } from "@matter/ui";
import { QuarkScopeContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, Suspense, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { CodedError } from "../src/sdk/coded-error.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineSettings, Setting } from "../src/sdk/settings.ts";
import { defineUi, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import { defineViews } from "../src/sdk/views.ts";
import { useNavigate, useOpen } from "../src/sdk/window/everywhere.tsx";
import { useCall, useLive, useRead, useSetting } from "../src/sdk/window/hooks.ts";
import { testClient, testFailure, testFrame, testWindowPort } from "../src/testing/index.ts";
import { internalPortOf } from "../src/testing/window-port.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class Full extends CodedError<Full>()("FULL", { message: "It's full." }) {}

const Counter = defineService("counter", {
  state: Schema.Struct({ count: Schema.Finite }),
  label: Schema.String,
  log: {
    input: { id: Schema.String },
    state: Schema.Struct({ lines: Schema.Array(Schema.String) }),
  },
  add: { input: { by: Schema.Finite }, errors: [Full] },
  double: { input: { n: Schema.Finite }, output: Schema.Struct({ out: Schema.Finite }) },
});

const Other = defineService("other", {
  state: Schema.Struct({ name: Schema.String }),
});

const settings = defineSettings({
  compact: Setting.toggle({ title: "Compact", help: "Compact rows", default: false }),
});

const Views = defineViews({
  home: { title: "Home", params: Schema.Struct({}) },
  item: { title: "Item", params: Schema.Struct({ id: Schema.String }) },
});

function View() {
  const { count } = useLive(Counter.state);
  const add = useCall(Counter.add);
  return (
    <button type="button" aria-busy={add.busy} onClick={() => add.run({ by: 2 })}>
      {count}
    </button>
  );
}

test("a window draws the state a test sets, and its calls are the test's to answer and hold", async () => {
  const run = testWindowPort();
  run.set(Counter.state, { count: 1 });
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  const win = run.window(
    <Suspense fallback={<p>Waiting</p>}>
      <View />
    </Suspense>,
  );
  await act(async () => root.render(win.element));
  const button = host.querySelector("button");
  expect(button?.textContent).toBe("1");
  const release = run.hold(Counter.add);
  await act(async () => button?.click());
  expect(run.calls).toEqual([{ service: "counter", member: "add", input: { by: 2 } }]);
  expect(run.callsOf(Counter.add)).toEqual([{ by: 2 }]);
  expect(button?.getAttribute("aria-busy")).toBe("true");
  await act(async () => release());
  expect(button?.getAttribute("aria-busy")).toBe("false");
  await act(async () => run.set(Counter.state, { count: 3 }));
  expect(button?.textContent).toBe("3");
});

test("two services with a member named state stay separate in fixtures and subscription traces", async () => {
  const run = testWindowPort();
  run.set(Counter.state, { count: 42 });
  run.set(Other.state, { name: "Beta" });
  function Both() {
    const counter = useLive(Counter.state);
    const other = useLive(Other.state);
    return (
      <p>
        {other.name}:{counter.count}
      </p>
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      run.window(
        <Suspense>
          <Both />
        </Suspense>,
      ).element,
    ),
  );
  expect(host.textContent).toBe("Beta:42");
  expect(run.follows).toEqual([
    { service: "counter", member: "state", input: undefined },
    { service: "other", member: "state", input: undefined },
  ]);
  expect(run.following(Counter.state)).toEqual([
    { service: "counter", member: "state", input: undefined },
  ]);
  expect(run.following(Other.state)).toEqual([
    { service: "other", member: "state", input: undefined },
  ]);
  await act(async () => run.set(Other.state, { name: "Gamma" }));
  expect(host.textContent).toBe("Gamma:42");
});

test("two windows drawn on one port have independent initial places, navigation and histories", async () => {
  const run = testWindowPort();
  run.set(Counter.state, { count: 5 });
  function Item({ params }: PlaceProps<typeof Views, "item">) {
    const { count } = useLive(Counter.state);
    const navigate = useNavigate<typeof Views>();
    useWindowName(`Title ${params.id}`);
    return (
      <button type="button" onClick={() => navigate("item", { id: `${params.id}!` })}>
        {params.id}:{count}
      </button>
    );
  }
  const ui = defineUi({ views: Views, components: { home: () => <p>Home</p>, item: Item } });
  const UiView = ui.View;
  if (!UiView) throw new Error("Expected View");

  const hostA = document.createElement("div");
  const hostB = document.createElement("div");
  const rootA = createRoot(hostA);
  const rootB = createRoot(hostB);
  onTestFinished(async () => {
    await act(async () => rootA.unmount());
    await act(async () => rootB.unmount());
  });

  const alpha = run.window(
    <Suspense>
      <UiView client={testClient()} />
    </Suspense>,
    { at: { view: "item", params: { id: "Alpha" } } },
  );
  const beta = run.window(
    <Suspense>
      <UiView client={testClient()} />
    </Suspense>,
    { at: { view: "item", params: { id: "Beta" } } },
  );
  await act(async () => {
    rootA.render(alpha.element);
    rootB.render(beta.element);
  });

  // Each window renders its own initial place and shares backend state.
  expect(hostA.textContent).toBe("Alpha:5");
  expect(hostB.textContent).toBe("Beta:5");
  expect(alpha.location).toEqual({ view: "item", params: { id: "Alpha" } });
  expect(beta.location).toEqual({ view: "item", params: { id: "Beta" } });

  // Clicking in Alpha navigates only Alpha.
  await act(async () => hostA.querySelector("button")?.click());
  expect(hostA.textContent).toBe("Alpha!:5");
  expect(hostB.textContent).toBe("Beta:5");
  expect(alpha.navigationRequests).toEqual([
    { how: "navigate", view: "item", params: { id: "Alpha!" } },
  ]);
  expect(beta.navigationRequests).toEqual([]);
  expect(alpha.titleChanges).toEqual(["Title Alpha", "Title Alpha!"]);
  expect(beta.titleChanges).toEqual(["Title Beta"]);

  // Driving Beta from the test moves only Beta without recording a request.
  await act(async () => beta.navigate({ view: "item", params: { id: "Gamma" } }));
  expect(hostA.textContent).toBe("Alpha!:5");
  expect(hostB.textContent).toBe("Gamma:5");
  expect(beta.navigationRequests).toEqual([]);
  expect(beta.titleChanges).toEqual(["Title Beta", "Title Gamma"]);

  // Shared backend state update reaches both windows.
  await act(async () => run.set(Counter.state, { count: 9 }));
  expect(hostA.textContent).toBe("Alpha!:9");
  expect(hostB.textContent).toBe("Gamma:9");
});

test("on stubs typed method outputs and failures, fail fails directly, and settings work by ref", async () => {
  const run = testWindowPort();
  run.set(settings.compact, false);
  run.on(Counter.double, ({ n }) => ({ out: n * 2 }));
  run.on(Counter.add, ({ by }) => {
    if (by > 10) throw new Full();
    if (by < 0) throw testFailure({ code: "BAD_STEP", message: "Must be positive." });
  });
  run.on(settings.compact, (value) => {
    run.set(settings.compact, value);
  });

  const outcomes: unknown[] = [];
  function Panel() {
    const [compact, setCompact] = useSetting(settings.compact);
    const dbl = useCall(Counter.double);
    const add = useCall(Counter.add);
    return (
      <>
        <p>{String(compact)}</p>
        <button type="button" onClick={() => void setCompact(true)}>
          Toggle
        </button>
        <button type="button" onClick={() => void dbl.run({ n: 4 }).then((r) => outcomes.push(r))}>
          Double
        </button>
        <button
          type="button"
          onClick={() => void add.run({ by: 20 }).then((r) => outcomes.push(r))}
        >
          Over
        </button>
        <button
          type="button"
          onClick={() => void add.run({ by: -1 }).then((r) => outcomes.push(r))}
        >
          Under
        </button>
      </>
    );
  }

  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () =>
    root.render(
      run.window(
        <Suspense>
          <Panel />
        </Suspense>,
      ).element,
    ),
  );
  const buttons = host.querySelectorAll("button");
  await act(async () => buttons[0]?.click());
  expect(host.querySelector("p")?.textContent).toBe("true");
  expect(run.callsOf(settings.compact)).toEqual([true]);

  await act(async () => buttons[1]?.click());
  await act(async () => buttons[2]?.click());
  await act(async () => buttons[3]?.click());
  expect(outcomes[0]).toEqual({ ok: true, value: { out: 8 } });
  expect(outcomes[1]).toMatchObject({
    ok: false,
    problem: { code: "FULL", message: "It's full." },
  });
  expect(outcomes[2]).toMatchObject({
    ok: false,
    problem: { code: "BAD_STEP", message: "Must be positive." },
  });
});

test("a held call or handler call aborted via AbortSignal settles ABORTED", async () => {
  let answered = 0;
  const run = testWindowPort();
  run.on(Counter.add, () => {
    answered += 1;
  });
  run.hold(Counter.add);
  const raw = internalPortOf(run);
  const abort1 = new AbortController();
  const reply1 = raw.call("counter", "add", { by: 1 }, abort1.signal);
  abort1.abort();
  await expect(reply1).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
  expect(answered).toBe(0);

  const run2 = testWindowPort();
  let seen: AbortSignal | undefined;
  run2.on(Counter.add, (_input, signal) => {
    seen = signal;
    return new Promise(() => {});
  });
  const abort2 = new AbortController();
  const reply2 = internalPortOf(run2).call("counter", "add", { by: 1 }, abort2.signal);
  expect(seen).toBe(abort2.signal);
  abort2.abort();
  await expect(reply2).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
});

test("window records navigations, opens and titles, moves via navigate, and provides quark scope", async () => {
  const run = testWindowPort();
  function Home() {
    const navigate = useNavigate<typeof Views>();
    const open = useOpen<typeof Views>();
    const scope = useContext(QuarkScopeContext);
    useWindowName("Start page");
    return (
      <div>
        <span data-scope={`${scope?.id}/${scope?.installation}`} />
        <button type="button" onClick={() => navigate("item", { id: "a1" })}>
          Go
        </button>
        <button type="button" onClick={() => open("item", { id: "a2" }, { mini: true })}>
          Open
        </button>
      </div>
    );
  }
  function Item({ params }: PlaceProps<typeof Views, "item">) {
    useWindowName(`Item ${params.id}`);
    return <p>Showing {params.id}</p>;
  }
  const ui = defineUi({ views: Views, components: { home: Home, item: Item } });
  const UiView = ui.View;
  if (!UiView) throw new Error("Expected a View");
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  const win = run.window(<UiView client={testClient()} />, {
    at: { view: "home", params: {} },
    quark: { id: "counter", installation: "inst-1" },
  });
  await act(async () => root.render(win.element));
  expect(host.querySelector("[data-scope]")?.getAttribute("data-scope")).toBe("counter/inst-1");
  expect(win.titleChanges).toEqual(["Start page"]);
  await act(async () => host.querySelectorAll("button")[1]?.click());
  expect(win.navigationRequests).toEqual([
    { view: "item", params: { id: "a2" }, how: "open", mini: true },
  ]);
  await act(async () => host.querySelectorAll("button")[0]?.click());
  expect(win.navigationRequests.at(-1)).toEqual({
    view: "item",
    params: { id: "a1" },
    how: "navigate",
  });
  expect(host.textContent).toBe("Showing a1");
  expect(win.titleChanges).toEqual(["Start page", "Item a1"]);
  await act(async () => win.navigate({ view: "item", params: { id: "a3" } }));
  expect(host.textContent).toBe("Showing a3");
  expect(win.navigationRequests).toHaveLength(2);
  expect(win.titleChanges.at(-1)).toBe("Item a3");
});

test("follows and following track opened and active follow subscriptions, with wildcard fallback", async () => {
  const run = testWindowPort();
  run.set(Counter.log, { lines: ["first"] }, { id: "t1" });
  run.set(Counter.log, { lines: ["any"] });
  function Follower({ id }: { id: string | undefined }) {
    const read = useRead(Counter.log, id ? { id } : undefined);
    return <p>{read.kind === "ready" ? read.value.lines.join(",") : read.kind}</p>;
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () => root.render(run.window(<Follower id="t1" />).element));
  expect(host.textContent).toBe("first");
  expect(run.following(Counter.log)).toEqual([
    { service: "counter", member: "log", input: { id: "t1" } },
  ]);
  expect(run.follows).toEqual([{ service: "counter", member: "log", input: { id: "t1" } }]);
  await act(async () => root.render(run.window(<Follower id="t2" />).element));
  expect(host.textContent).toBe("any");
  await act(async () => root.render(run.window(<Follower id={undefined} />).element));
  expect(run.following(Counter.log)).toEqual([]);
});

test("a quark's window test sees the panel its own action shows", async () => {
  const run = testWindowPort();
  const frame = testFrame({ endPanel: false });
  run.set(Counter.state, { count: 7 });
  let showEndPanel: () => void;
  function OpenCounter() {
    const { count } = useLive(Counter.state);
    const sidebar = useSidebar();
    showEndPanel = sidebar.showEndPanel;
    return (
      <button type="button" onClick={sidebar.showEndPanel}>
        Open counter {count}
      </button>
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  const win = run.window(
    <SidebarLayout sidebar={<p>Navigation</p>} endPanel={<View />} endPanelLabel="Counter">
      <OpenCounter />
    </SidebarLayout>,
  );
  await act(async () => root.render(frame.wrap(win.element)));
  const panel = host.querySelector<HTMLElement>('section[aria-label="Counter"]');
  expect(panel?.hidden).toBe(true);
  expect(host.querySelector("button")?.textContent).toBe("Open counter 7");
  await act(async () => showEndPanel());
  expect(panel?.hidden).toBe(false);
  expect(panel?.querySelector("button")?.textContent).toBe("7");
  await act(async () => frame.setEndPanel(false));
  expect(panel?.hidden).toBe(true);
  expect(run.calls).toEqual([]);
});

test("a view reading two live states that arrive one after another settles without spinning", async () => {
  const run = testWindowPort();
  function Pair() {
    const { count } = useLive(Counter.state);
    const label = useLive(Counter.label);
    return (
      <p>
        {label}: {count}
      </p>
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(() => act(async () => root.unmount()));
  await act(async () => {
    root.render(
      run.window(
        <Suspense fallback={<p>Loading</p>}>
          <Pair />
        </Suspense>,
      ).element,
    );
  });
  expect(host.textContent).toBe("Loading");
  await act(async () => run.set(Counter.state, { count: 3 }));
  expect(host.textContent).toBe("Loading");
  await act(async () => run.set(Counter.label, "Total"));
  expect(host.textContent).toBe("Total: 3");
});

test("testClient provides typed defaults and rejects unconfigured placeFile", async () => {
  const opened: string[] = [];
  const client = testClient({
    openExternal: async (url) => {
      opened.push(url);
    },
  });
  expect(await client.pickFile()).toBeNull();
  expect(await client.pickDirectory()).toBeNull();
  expect(await client.pickSaveFile()).toBeNull();
  expect(client.pathOf(new File(["x"], "a.txt"))).toBeNull();
  expect(client.fileUrl("/tmp/a.png")).toBe("file:///tmp/a.png");
  await client.openExternal("https://example.com");
  expect(opened).toEqual(["https://example.com"]);
  await expect(client.placeFile(new File(["x"], "a.txt"))).rejects.toMatchObject({
    code: "NOT_IN_MATTER",
  });
});

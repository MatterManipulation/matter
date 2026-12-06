// @vitest-environment jsdom
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, test } from "vitest";
import { publicEntries } from "../src/agent/public-agent.ts";
import { Transcript, type TranscriptFile } from "../src/home/transcript.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import {
  CardOpener,
  callQuarkTool,
  QuarkCard,
  QuarkGluon,
  type SlotPlace,
  SlotPlaceContext,
  slotShowing,
} from "../src/renderer/ViewSlot.tsx";
import { windowPort } from "../src/renderer/window-port.ts";
import { type ToolCard, toolCard } from "../src/sdk/cards.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { conversationHost, desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const port = windowPort(desktopBridge(), "graph", 1, () => {});
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
afterAll(() => port.dispose());

const ignore = () => {};
const refuse = () => Promise.reject(new Error("No tools here"));

/** The Graph quark's card, through the kit's own defineUi, as its build makes it. */
const views = defineViews({
  main: { title: "Graph", params: Schema.Struct({}) },
  chart: {
    title: "Build chart",
    card: {
      input: Schema.Struct({ days: Schema.Finite }),
      result: Schema.Struct({ points: Schema.Array(Schema.Finite) }),
    },
  },
});
const ui = defineUi({
  views,
  components: {
    main: () => (
      <>
        <p>Graph's window</p>
        <QuarkCard card={card} />
      </>
    ),
    chart: function Chart({ input, result, caller, callTool }) {
      const [counted, setCounted] = useState("");
      const recount = async () => {
        const answer = await callTool("recount", { days: input.days });
        setCounted(answer.content[0]?.type === "text" ? answer.content[0].text : "");
      };
      return (
        <figure>
          <figcaption>
            {input.days} days, {result.points.length} points, for {caller.kind}
          </figcaption>
          <button type="button" onClick={() => void recount()}>
            Recount
          </button>
          <output>{counted}</output>
        </figure>
      );
    },
  },
});
const ready = (url = "graph-ui"): Runtime => ({
  phase: "ready",
  run: "none",
  ui: {
    url,
    module: { default: ui },
    port,
  },
});
const graph: QuarkDescriptor = {
  manifest: {
    id: "graph",
    title: "Graph",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Charts builds",
    window: { width: 600, height: 400 },
    views: viewsManifest(views),
    cards: {
      chart: { title: "Build chart" },
    },
    operations: [],
  },
  installation: "graph-1",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/graph" },
  rendererUrl: "graph-ui",
};
const client = {} as QuarkClient;
const card = toolCard(
  {
    quark: { id: "graph", title: "Graph" },
    view: "chart",
    revision: "r1",
    caller: { kind: "matter-agent", address: "matter-agent" },
    call: "call-1",
  },
  { days: 7 },
  { points: [3, 5] },
);

/** A conversation as Matter's page draws it, its cards drawn by the quarks `place` has. */
function conversation(entries: Parameters<typeof publicEntries>[0], place: SlotPlace) {
  return (
    <ConversationHostContext.Provider
      value={conversationHost({
        card: (shown) => <QuarkCard card={shown} />,
        cardOpener: (shown, opened) => <CardOpener card={shown} opened={opened} />,
      })}
    >
      <SlotPlaceContext.Provider value={place}>
        <ConversationTranscript
          entries={publicEntries(entries)}
          name="Matter's agent"
          onOpenLink={ignore}
          onOpenAttachment={ignore}
        />
      </SlotPlaceContext.Provider>
    </ConversationHostContext.Provider>
  );
}

test("a call's card draws from its record when the conversation opens again, with a way to the quark's window at the end of the call's own row, nothing under the card", async () => {
  let text = "";
  const file: TranscriptFile = {
    read: Stream.suspend(() => Stream.fromIterable([text])),
    append: (more) =>
      Effect.sync(() => {
        text += more;
      }),
    truncate: () => Effect.sync(() => {}),
    replace: (pieces) =>
      Effect.sync(() => {
        text = [...pieces].join("");
      }),
  };
  const written = await Effect.runPromise(Transcript.open(file));
  await Effect.runPromise(
    written.put({
      kind: "tool",
      id: "s:chart",
      at: 1,
      turn: null,
      title: "mcp__matter__matter_graph_chart",
      status: "completed",
      output: "Charted",
      engine: "claude",
      card,
    }),
  );
  const reopened = await Effect.runPromise(Transcript.open(file));
  const opened: string[] = [];
  const called: unknown[] = [];
  const place: SlotPlace = {
    quarks: [{ ...graph, run: 1 }],
    runtimes: { "graph-1": { ...ready(), run: 1 } as Runtime },
    here: true,
    computer: { id: "here", name: "", icon: "desktop" },
    client: () => client,
    open: (quark) => opened.push(quark),
    callTool: async (...call) => {
      called.push(call.slice(0, 4));
      return { content: [{ type: "text", text: "9 builds" }] };
    },
    turnOn: async () => {},
  };
  await act(async () => root.render(conversation(reopened.list(), place)));
  expect(container.querySelector("figcaption")?.textContent).toBe(
    "7 days, 2 points, for matter-agent",
  );
  const button = (name: string) =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === name);
  // The card reaches its quark's tools as its window would.
  await act(async () => button("Recount")?.click());
  expect(called).toEqual([["graph", 1, "recount", { days: 7 }]]);
  expect(container.querySelector("output")?.textContent).toBe("9 builds");
  const way = container.querySelector<HTMLButtonElement>('[aria-label="Open in Graph"]');
  expect(way?.parentElement?.className).toBe("conversation-tool");
  expect(way?.closest(".conversation-card")).toBeNull();
  expect(button("Open Graph")).toBeUndefined();
  await act(async () => way?.click());
  expect(opened).toEqual(["graph"]);
});

test("what a card shows follows its quark: removed, without the view, off, stopped, starting or drawn", () => {
  const kind = (shown: ToolCard, quark?: QuarkDescriptor, runtime?: Runtime) =>
    slotShowing({ kind: "card", card: shown }, quark, runtime).kind;
  expect(kind(card, undefined, undefined)).toBe("missing");
  expect(kind(card, { ...graph, manifest: { ...graph.manifest, cards: {} } }, ready())).toBe(
    "missing",
  );
  expect(kind(card, { ...graph, status: "disabled", enabled: false }, ready())).toBe("off");
  expect(kind(card, { ...graph, status: "failed" }, ready())).toBe("missing");
  // Stopping on its way to starting again, it waits, as its windows do.
  expect(kind(card, { ...graph, status: "stopping" }, ready())).toBe("waiting");
  // A UI loaded from the build before: never drawn as this one's, while the new one loads.
  expect(kind(card, graph, ready("graph-ui-old"))).toBe("waiting");
  expect(kind({ ...card, data: undefined }, graph, ready())).toBe("missing");
  expect(kind(card, { ...graph, status: "starting" }, undefined)).toBe("waiting");
  expect(kind(card, graph, { phase: "loading" })).toBe("waiting");
  // Bound for the run before, while the quark's new run binds.
  expect(kind(card, { ...graph, run: 2 }, { ...ready(), run: 1 } as Runtime)).toBe("waiting");
  expect(kind(card, graph, ready())).toBe("card");
});

test("a card's tool call is its window's call of the service its quark's tools are served on, for the run that drew the card, cancelled with its signal", async () => {
  const calls: { quark: string; call: unknown; signal: AbortSignal }[] = [];
  let answer: (reply: Awaited<ReturnType<DesktopBridge["call"]>>) => void = () => {};
  const bridge: Pick<DesktopBridge, "call"> = {
    call: async (quark, call, signal) => {
      calls.push({ quark, call, signal });
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
  };
  const asked = callQuarkTool(bridge, "graph", 4, "recount", { days: 7 });
  answer({ ok: true, value: { content: [{ type: "text", text: "9 builds" }] } });
  expect(await asked).toEqual({ content: [{ type: "text", text: "9 builds" }] });
  expect(calls).toMatchObject([
    {
      quark: "graph",
      call: { service: "graph.agent", member: "recount", input: { days: 7 }, run: 4 },
    },
  ]);
  // Its quark started again since the card was drawn: main refuses, in the host's words.
  const refused = callQuarkTool(bridge, "graph", 4, "recount", {});
  answer({
    ok: false,
    error: {
      code: "QUARK_NOT_RUNNING",
      message: "Graph has started again since.",
      guidance: "Try again.",
    },
  });
  await expect(refused).rejects.toMatchObject({
    code: "QUARK_NOT_RUNNING",
    message: "Graph has started again since.",
  });
  const stop = new AbortController();
  void callQuarkTool(bridge, "graph", 4, "recount", {}, stop.signal).catch(() => {});
  expect(calls[2]?.signal.aborted).toBe(false);
  stop.abort();
  expect(calls[2]?.signal.aborted).toBe(true);
});

test("a card calls the run that drew it; held across a restart, its call names that run and the new run draws it again", async () => {
  const called: unknown[] = [];
  const draw = (run: number) =>
    act(async () =>
      root.render(
        <SlotPlaceContext.Provider
          value={{
            quarks: [{ ...graph, run }],
            runtimes: { "graph-1": { ...ready(), run } as Runtime },
            here: true,
            computer: { id: "here", name: "", icon: "desktop" },
            client: () => client,
            open: ignore,
            callTool: async (...call) => {
              called.push(call.slice(0, 2));
              return { content: [{ type: "text", text: "9 builds" }] };
            },
            turnOn: async () => {},
          }}
        >
          <QuarkCard card={card} />
        </SlotPlaceContext.Provider>,
      ),
    );
  const recount = () =>
    [...container.querySelectorAll("button")].find((each) => each.textContent === "Recount");
  await draw(1);
  const first = container.querySelector("figure");
  const held = recount();
  await act(async () => held?.click());
  expect(called).toEqual([["graph", 1]]);
  // The quark started again: the card is drawn again by the new run, and calls it.
  await draw(2);
  expect(container.querySelector("figure")).not.toBe(first);
  await act(async () => recount()?.click());
  expect(called).toEqual([
    ["graph", 1],
    ["graph", 2],
  ]);
});

test("a call whose MCP server declares an app shows it under the call; a quark's own card stays drawn natively", async () => {
  const tool = (id: string, extra: object) => ({
    kind: "tool" as const,
    id,
    at: 1,
    turn: null,
    title: "mcp__weather__forecast",
    status: "completed" as const,
    engine: "claude" as const,
    ...extra,
  });
  const app = {
    server: "weather",
    digest: "a".repeat(64),
    resource: "ui://weather/forecast",
    session: "s",
  };
  const place: SlotPlace = {
    quarks: [graph],
    runtimes: { "graph-1": ready() },
    here: true,
    computer: { id: "here", name: "", icon: "desktop" },
    client: () => client,
    open: ignore,
    callTool: refuse,
    turnOn: async () => {},
  };
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={conversationHost({
          card: (shown) => <QuarkCard card={shown} />,
          app: (call, owner) => (
            <aside>
              {call.app.server} for {owner.kind}
            </aside>
          ),
        })}
      >
        <SlotPlaceContext.Provider value={place}>
          <ConversationTranscript
            entries={publicEntries([tool("s:1", { app }), tool("s:2", { app, card })])}
            name="Matter's agent"
            onOpenLink={ignore}
            onOpenAttachment={ignore}
            owner={{ kind: "matter" }}
          />
        </SlotPlaceContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  expect([...container.querySelectorAll("aside")].map((each) => each.textContent)).toEqual([
    "weather for matter",
  ]);
  expect(container.querySelector("figcaption")).not.toBeNull();
});

test("a call's app shows once the call runs: its approval stands in its place while it waits, and the app stays through its own calls' approvals", async () => {
  const step = {
    kind: "tool" as const,
    id: "s:1",
    at: 1,
    turn: null,
    title: "mcp__weather__forecast",
    status: "pending" as const,
    engine: "claude" as const,
    app: {
      server: "weather",
      digest: "a".repeat(64),
      resource: "ui://weather/forecast",
      session: "s",
    },
  };
  const asks = (app?: true) => ({
    owner: { kind: "matter" as const },
    kind: "approval" as const,
    approval: {
      id: app ? "a2" : "a1",
      askedAt: 1,
      call: "s:1",
      ...(app ? { app } : {}),
      title: app ? "Run weather's refresh?" : "forecast",
      options: [{ id: "yes", name: "Allow once", kind: "allow_once" as const }],
    },
  });
  const draw = (requests: ReturnType<typeof asks>[]) =>
    act(async () =>
      root.render(
        <ConversationHostContext.Provider
          value={conversationHost({ app: (call) => <aside>{call.app.server}'s app</aside> })}
        >
          <ConversationTranscript
            entries={publicEntries([step])}
            requests={requests}
            name="Matter's agent"
            onOpenLink={ignore}
            onOpenAttachment={ignore}
            owner={{ kind: "matter" }}
          />
        </ConversationHostContext.Provider>,
      ),
    );
  // The panel over the box answers it.
  await draw([asks()]);
  expect(container.querySelector("aside")).toBeNull();
  await draw([]);
  expect(container.querySelector("aside")?.textContent).toBe("weather's app");
  await draw([asks(true)]);
  expect(container.querySelector("aside")?.textContent).toBe("weather's app");
});

/** Graph offering its build runs as gluons, each drawn by its own component. */
const runViews = defineViews({
  list: { title: "Builds", params: Schema.Struct({}) },
  build: { title: "Build", params: Schema.Struct({ id: Schema.String }) },
  run: { title: "Build run", gluon: { place: "build" } },
});
let runBreaks = false;
const runUi = defineUi({
  views: runViews,
  components: {
    list: () => <p>Builds</p>,
    build: ({ params }) => <p>Build {params.id}</p>,
    run: function Run({ id }) {
      if (runBreaks) throw new Error("The run broke");
      return <article>Run {id}</article>;
    },
  },
});
// A quark with a backend: its card's tools reach its run.
const runs: QuarkDescriptor = {
  ...graph,
  run: 3,
  manifest: {
    ...graph.manifest,
    gluons: { run: { title: "Build run", place: "build", param: "run" } },
  },
};
const runsReady = (): Runtime => {
  const loaded = ready();
  if (loaded.phase !== "ready") throw new Error("Expected a ready runtime");
  return { ...loaded, run: 3, ui: { ...loaded.ui, module: { default: runUi } } };
};
const nightly: GluonRef = {
  quark: { id: "graph", installation: "graph-1", title: "Graph" },
  kind: "run",
  id: "r-42",
  title: "Nightly",
};

test("a gluon whose drawing fails says so in its own place, and Try again draws it afresh", async () => {
  const place: SlotPlace = {
    quarks: [runs],
    runtimes: { "graph-1": runsReady() },
    here: true,
    computer: { id: "here", name: "", icon: "desktop" },
    client: () => client,
    open: ignore,
    callTool: refuse,
    turnOn: async () => {},
  };
  runBreaks = true;
  const quiet = console.error;
  console.error = () => {};
  try {
    await act(async () =>
      root.render(
        <SlotPlaceContext.Provider value={place}>
          <QuarkGluon fill={false} gluon={nightly} />
        </SlotPlaceContext.Provider>,
      ),
    );
  } finally {
    console.error = quiet;
  }
  expect(container.querySelector("article")).toBeNull();
  // What it threw is its quark's log's, never the box's.
  expect(container.textContent).not.toContain("The run broke");
  runBreaks = false;
  const again = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Try again",
  );
  await act(async () => again?.click());
  expect(container.querySelector("article")?.textContent).toBe("Run r-42");
});

test("a card and a gluon drawn while their quark runs go when its binding loses its state, saying so with Reload, and draw afresh once it binds again", async () => {
  let reloads = 0;
  const loaded = runsReady();
  if (loaded.phase !== "ready") throw new Error("Expected a ready runtime");
  // Graph's UI with both its chart card and its run gluon.
  const healthy: Runtime = {
    ...loaded,
    ui: { ...loaded.ui, module: { default: { ...runUi, cards: ui.cards } } },
  };
  const lost: Runtime = {
    ...healthy,
    lost: { cause: "a gap", reconnect: () => void reloads++ },
  };
  const draw = (runtime: Runtime) =>
    act(async () =>
      root.render(
        <SlotPlaceContext.Provider
          value={{
            quarks: [runs],
            runtimes: { "graph-1": runtime },
            here: true,
            computer: { id: "here", name: "", icon: "desktop" },
            client: () => client,
            open: ignore,
            callTool: async () => ({ content: [{ type: "text", text: "9 builds" }] }),
            turnOn: async () => {},
          }}
        >
          <QuarkGluon fill={false} gluon={nightly} framed={false} />
          <QuarkCard card={card} />
        </SlotPlaceContext.Provider>,
      ),
    );
  const button = (label: string) =>
    [...container.querySelectorAll("button")].filter((each) => each.textContent === label);
  await draw(healthy);
  expect(container.querySelector("article")?.textContent).toBe("Run r-42");
  await act(async () => button("Recount")[0]?.click());
  expect(container.querySelector("output")?.textContent).toBe("9 builds");

  await draw(lost);
  expect(container.querySelector("article")).toBeNull();
  expect(container.querySelector("figure")).toBeNull();
  expect(container.textContent?.match(/Graph stopped updating\./g)).toHaveLength(2);
  expect(button("Reload")).toHaveLength(2);
  await act(async () => button("Reload")[0]?.click());
  expect(reloads).toBe(1);
  // Reload binding it again: the reload's own wait, never the quark starting.
  await draw({ phase: "loading", ui: healthy.ui, reloading: true });
  expect(
    [...container.querySelectorAll('[role="status"]')].map((each) => each.textContent),
  ).toEqual(["Reloading Graph", "Reloading Graph"]);

  // Bound again: both draw afresh, the card's own state gone with the one before.
  await draw(healthy);
  expect(container.querySelector("article")?.textContent).toBe("Run r-42");
  expect(container.querySelector("figure")).not.toBeNull();
  expect(container.querySelector("output")?.textContent).toBe("");
});

test("what a gluon shows follows its owner's installation: another one under its ID, a kind it no longer offers, starting or drawn", () => {
  const kind = (quark?: QuarkDescriptor, runtime?: Runtime) =>
    slotShowing({ kind: "gluon", gluon: nightly }, quark, runtime).kind;
  expect(kind(undefined)).toBe("missing");
  expect(kind({ ...runs, installation: "graph-2" }, runsReady())).toBe("missing");
  expect(kind({ ...runs, manifest: { ...runs.manifest, gluons: {} } }, runsReady())).toBe(
    "missing",
  );
  expect(kind({ ...runs, status: "starting" })).toBe("waiting");
  expect(kind({ ...runs, status: "disabled", enabled: false })).toBe("off");
  expect(kind(runs, runsReady())).toBe("gluon");
});

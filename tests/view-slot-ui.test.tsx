import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

// @vitest-environment jsdom

import { QuarkScopeContext, WindowRouteContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import { publicEntries } from "../src/agent/public-agent.ts";
import { Transcript, type TranscriptFile } from "../src/home/transcript.ts";
import { useGluonHost } from "../src/renderer/gluon-host.tsx";
import { PageGluons } from "../src/renderer/page-gluons.ts";
import { QuarkWindowView } from "../src/renderer/QuarkWindowView.tsx";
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
import type { EndedTask } from "../src/sdk/agent-entries.ts";
import { type ToolCard, toolCard } from "../src/sdk/cards.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { HeldBeside } from "../src/ui/conversation/HeldBeside.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { ConversationTranscript } from "../src/ui/conversation/Transcript.tsx";
import { GluonBox } from "../src/ui/gluons/GluonBox.tsx";
import { GluonList } from "../src/ui/gluons/GluonList.tsx";
import { GluonRows } from "../src/ui/gluons/GluonRows.tsx";
import { GluonHostContext } from "../src/ui/gluons/host.ts";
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
  proposal: {
    title: "Proposed command",
    card: {
      input: Schema.Struct({ command: Schema.String }),
      result: Schema.Struct({ ran: Schema.Boolean }),
      running: true,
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
    proposal: function Proposal({ input, result }) {
      return (
        <p className="proposal">
          {input.command}: {result === undefined ? "waiting" : result.ran ? "ran" : "denied"}
        </p>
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
      proposal: { title: "Proposed command", running: true },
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

test("a window an agent's call opened has a way there at the end of the call's row on every page but its computer's own window, which a press opens at its place, on the computer it is on", async () => {
  const at = { view: "chart", params: { days: 7 } };
  const elsewhere = "6f1c3f0e-1d2b-4c3a-9e8f-7a6b5c4d3e2f";
  const entries: Parameters<typeof publicEntries>[0] = [
    {
      kind: "tool",
      id: "s:open",
      at: 1,
      turn: null,
      title: "mcp__matter__matter_window_open",
      status: "completed",
      engine: "claude",
      opened: { quark: { id: "graph", title: "Graph" }, at },
    },
    // Where the engine names no call: Matter's row of its own, a quark on a third computer.
    {
      kind: "card",
      id: "card:c2",
      at: 2,
      turn: null,
      owner: { id: ":matter", title: "Matter" },
      tool: "matter_window_open",
      engine: "opencode",
      opened: { quark: { id: "atlas", title: "Atlas" }, computer: elsewhere, at },
    },
  ];
  const pressed: unknown[] = [];
  const place = (here: boolean): SlotPlace => ({
    quarks: [graph],
    runtimes: { "graph-1": ready() },
    here,
    computer: { id: "studio", name: "Studio", icon: "desktop" },
    client: () => client,
    open: (...open) => pressed.push(open),
    callTool: refuse,
    turnOn: async () => {},
  });
  const ways = () => [...container.querySelectorAll<HTMLButtonElement>(".conversation-tool-open")];
  // In the computer's own window, the window is already there.
  await act(async () => root.render(conversation(entries, place(true))));
  expect(ways()).toEqual([]);
  await act(async () => root.render(conversation(entries, place(false))));
  expect(ways().map((way) => way.getAttribute("aria-label"))).toEqual([
    "Open in Graph",
    "Open in Atlas",
  ]);
  for (const way of ways()) await act(async () => way.click());
  expect(pressed).toEqual([
    ["graph", at, undefined],
    ["atlas", at, elsewhere],
  ]);
});

test("a card that draws while its call runs shows under the running call with no result, then its answer in place, and nothing once it ended unanswered", async () => {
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
  const proposal = (phase: "running" | "answered") =>
    toolCard(
      {
        quark: { id: "graph", title: "Graph" },
        view: "proposal",
        revision: "r1",
        caller: { kind: "matter-agent", address: "matter-agent" },
        call: "c1",
      },
      { command: "ls" },
      phase === "answered" ? { ran: true } : undefined,
    );
  // A call that ended with no answer keeps no card.
  const call = (phase: "running" | "answered" | "ended") => [
    {
      kind: "tool" as const,
      id: "s:propose",
      at: 1,
      turn: null,
      title: "mcp__matter__matter_graph_propose",
      status: phase === "running" ? ("pending" as const) : ("completed" as const),
      engine: "claude" as const,
      ...(phase === "ended" ? {} : { card: proposal(phase) }),
    },
  ];
  await act(async () => root.render(conversation(call("running"), place)));
  expect(container.querySelector(".proposal")?.textContent).toBe("ls: waiting");
  await act(async () => root.render(conversation(call("answered"), place)));
  expect(container.querySelector(".proposal")?.textContent).toBe("ls: ran");
  await act(async () => root.render(conversation(call("ended"), place)));
  expect(container.querySelector(".proposal")).toBeNull();
});

test("a task that finished keeps its call's card and gluons under its line, the card one line named by it that opens to it, when the conversation opens again; one that failed has none", async () => {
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
  const about = { owner: { id: "graph", title: "Graph" }, tool: "matter_graph_chart" };
  const report = (task: EndedTask) =>
    Effect.runPromise(
      written.put({
        kind: "matter",
        id: `matter:${task.id}`,
        at: 1,
        text: `Matter: task ${task.id} ended.`,
        task,
        delivery: { state: "accepted", turn: "t1" },
      }),
    );
  const chart = {
    quark: { id: "graph", installation: graph.installation, title: "Graph" },
    kind: "chart",
    id: "c-1",
    title: "Weekly builds",
  };
  await report({
    id: "t-1",
    ...about,
    status: "done",
    card: { ...card, title: "Build chart" },
    gluons: [chart],
  });
  await report({ id: "t-2", ...about, status: "failed", reason: "No data" });
  const reopened = await Effect.runPromise(Transcript.open(file));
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
  await act(async () => root.render(conversation(reopened.list(), place)));
  const captions = () =>
    [...container.querySelectorAll("figcaption")].map((each) => each.textContent);
  const named = [...container.querySelectorAll("button")].filter(
    (each) => each.textContent === "Build chart",
  );
  // Closed, as long as a message may be: one line, named by the card.
  expect(named).toHaveLength(1);
  expect(named[0]?.getAttribute("aria-expanded")).toBe("false");
  expect(captions()).toEqual([]);
  await act(async () => named[0]?.click());
  expect(captions()).toEqual(["7 days, 2 points, for matter-agent"]);
  // Under the line of the task that finished, before the failed one's.
  const drawn = container.textContent ?? "";
  expect(drawn.indexOf("finished")).toBeLessThan(drawn.indexOf("7 days"));
  expect(drawn.indexOf("7 days")).toBeLessThan(drawn.indexOf("failed"));
  expect(container.querySelector('[aria-label="Gluons"]')?.textContent).toBe("Weekly builds");
  expect(drawn.indexOf("Weekly builds")).toBeLessThan(drawn.indexOf("failed"));
});

test("a card whose quark isn't running draws none of its UI, and one starting shows the wait", async () => {
  const place = (quark: QuarkDescriptor, runtime?: Runtime): SlotPlace => ({
    quarks: [quark],
    runtimes: runtime ? { "graph-1": runtime } : {},
    here: true,
    computer: { id: "here", name: "", icon: "desktop" },
    client: () => client,
    open: ignore,
    callTool: refuse,
    turnOn: async () => {},
  });
  const call = {
    kind: "tool" as const,
    id: "s:chart",
    at: 1,
    turn: null,
    title: "Chart",
    status: "completed" as const,
    engine: "claude" as const,
    card,
  };
  await act(async () => root.render(conversation([call], place({ ...graph, status: "failed" }))));
  expect(container.querySelector("figure")).toBeNull();
  expect(container.querySelector('[role="status"]')).toBeNull();
  await act(async () =>
    root.render(conversation([call], place({ ...graph, status: "starting" }, ready()))),
  );
  expect(container.querySelector("figure")).toBeNull();
  expect(container.querySelector('[role="status"]')).not.toBeNull();
});

test("a call that no longer fits its card's schemas never reaches the card's component", async () => {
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
  const stale = { ...card, data: { input: { days: "seven" }, result: { points: [] } } };
  await act(async () =>
    root.render(
      <SlotPlaceContext.Provider value={place}>
        <QuarkCard card={stale} />
      </SlotPlaceContext.Provider>,
    ),
  );
  expect(container.querySelector("figure")).toBeNull();
  expect(container.textContent).not.toBe("Open Graph");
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

test("a card waits through its quark's restart in the frame it drew in, at the size it drew at, and draws afresh once bound to the new run", async () => {
  // The frame measures what the card drew: 300 pixels wide, 124 tall.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private heard: (entries: unknown[]) => void) {}
      observe(target: Element) {
        this.heard([{ target, borderBoxSize: [{ blockSize: 124, inlineSize: 300 }] }]);
      }
      disconnect() {}
    },
  );
  try {
    const draw = (quark: Partial<QuarkDescriptor>, runtime: Runtime) =>
      act(async () =>
        root.render(
          <SlotPlaceContext.Provider
            value={{
              quarks: [{ ...graph, ...quark }],
              runtimes: { "graph-1": runtime },
              here: true,
              computer: { id: "here", name: "", icon: "desktop" },
              client: () => client,
              open: ignore,
              callTool: refuse,
              turnOn: async () => {},
            }}
          >
            <CardOpener card={card} />
            <QuarkCard card={card} />
          </SlotPlaceContext.Provider>,
        ),
      );
    const ran = (run: number, url = "graph-ui"): Runtime => ({ ...ready(url), run }) as Runtime;
    const wait = () => container.querySelector<HTMLElement>('[role="status"]');
    const opener = () => container.querySelector('[aria-label="Open in Graph"]') !== null;
    await draw({ run: 1 }, ran(1));
    expect(container.querySelector("figure")).not.toBeNull();
    // Stopping, starting, ready but bound to the run before, then its new build loading: one wait.
    await draw({ run: 1, status: "stopping" }, ran(1));
    // The wait's line, in the frame the card drew in.
    const frame = wait()?.parentElement;
    expect(frame?.textContent).toBe("Starting Graph");
    expect(frame?.style.minHeight).toBe("124px");
    expect([frame?.style.width, frame?.style.maxWidth]).toEqual(["300px", "100%"]);
    expect(container.querySelector("figure")).toBeNull();
    expect(opener()).toBe(true);
    await draw({ run: 2, status: "starting", rendererUrl: "graph-ui-2" }, { phase: "loading" });
    await draw({ run: 2, rendererUrl: "graph-ui-2" }, ran(1));
    await draw({ run: 2, rendererUrl: "graph-ui-2" }, ran(1, "graph-ui-2"));
    expect(wait()?.parentElement).toBe(frame);
    expect(frame?.textContent).toBe("Starting Graph");
    // Bound to the new run, the card draws in the same frame, as tall as it draws.
    await draw({ run: 2, rendererUrl: "graph-ui-2" }, ran(2, "graph-ui-2"));
    expect(wait()).toBeNull();
    expect(frame?.querySelector("figcaption")?.textContent).toBe(
      "7 days, 2 points, for matter-agent",
    );
    expect(frame?.style.minHeight).toBe("");
    expect([frame?.style.width, frame?.style.maxWidth]).toEqual(["", ""]);
  } finally {
    vi.unstubAllGlobals();
  }
});

afterAll(() => port.dispose());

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

test("a finished call that shows an app reads as a step, as every finished step does, with its app under it", async () => {
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={conversationHost({ app: (call) => <aside>{call.app.server}'s app</aside> })}
      >
        <ConversationTranscript
          entries={publicEntries([
            {
              kind: "tool",
              id: "s:1",
              at: 1,
              turn: null,
              title: "mcp__weather__forecast",
              status: "completed",
              engine: "claude",
              app: {
                server: "weather",
                digest: "a".repeat(64),
                resource: "ui://weather/forecast",
                session: "s",
              },
            },
          ])}
          name="Matter's agent"
          onOpenLink={ignore}
          onOpenAttachment={ignore}
          owner={{ kind: "matter" }}
        />
      </ConversationHostContext.Provider>,
    ),
  );
  expect(container.querySelector('[role="img"][aria-label="Done"]')).toBeNull();
  expect(container.querySelector("aside")?.textContent).toBe("weather's app");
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
    run: function Run({ id, place, framed }) {
      if (runBreaks) throw new Error("The run broke");
      return (
        <>
          <article>
            Run {id}
            <input aria-label="Run draft" />
          </article>
          <span role="note" aria-label="Drawing place">
            {place}
          </span>
          <span role="note" aria-label="Owner action">
            {framed ? "framed" : "own"}
          </span>
        </>
      );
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

test.each([
  ["slot preview", "preview", "framed"],
  ["message preview", "preview", "framed"],
  ["list preview", "preview", "framed"],
  ["beside conversation", "pane", "framed"],
  ["quark panel", "pane", "own"],
  ["quark box", "preview", "own"],
])(
  "a gluon in %s receives its drawing place and who offers the owner's action",
  async (where, expectedPlace, action) => {
    const bridge = desktopBridge();
    const page = new PageGluons(bridge.gluons);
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
    function Drawing() {
      const host = useGluonHost({ bridge, gluons: page, quarks: [runs], place });
      return (
        <GluonHostContext.Provider
          value={{
            ...host,
            watch: (_gluon, hear) => {
              hear({ state: "live", title: "Nightly", needsYou: false });
              return ignore;
            },
          }}
        >
          {where === "slot preview" ? (
            <QuarkGluon gluon={nightly} />
          ) : where === "message preview" ? (
            <GluonRows gluons={[nightly]} label="Gluons" previews />
          ) : where === "list preview" ? (
            <GluonList held={[nightly]} onChange={ignore} listKey="drawing" label="Held" />
          ) : where === "beside conversation" ? (
            <HeldBeside gluon={nightly} onClose={ignore} />
          ) : (
            <GluonBox gluon={nightly} fill={where === "quark panel"} />
          )}
        </GluonHostContext.Provider>
      );
    }
    await act(async () =>
      root.render(
        <SlotPlaceContext.Provider value={place}>
          <Drawing />
        </SlotPlaceContext.Provider>,
      ),
    );
    if (where === "list preview")
      await act(async () =>
        [...container.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')]
          .find((button) => button.textContent?.includes("Nightly"))
          ?.click(),
      );
    expect(container.querySelector('[aria-label="Drawing place"]')?.textContent).toBe(
      expectedPlace,
    );
    expect(container.querySelector('[aria-label="Owner action"]')?.textContent).toBe(action);
  },
);

test("a held gluon is drawn by its owner's component with its ID, and the slot adds no way out: what holds it gives one", async () => {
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
  await act(async () =>
    root.render(
      <SlotPlaceContext.Provider value={place}>
        <QuarkGluon gluon={nightly} />
      </SlotPlaceContext.Provider>,
    ),
  );
  expect(container.querySelector("article")?.textContent).toBe("Run r-42");
  expect(container.querySelectorAll("button")).toHaveLength(0);
});

test.each([false, true])(
  "a gluon whose drawing fails says so in its own place, and Try again draws it afresh (fill=%s)",
  async (fill) => {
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
            <QuarkGluon fill={fill} gluon={nightly} />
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
  },
);

test.each([false, true])(
  "a gluon whose owner is off says so with Turn on, which turns it on (fill=%s)",
  async (fill) => {
    const turned: string[] = [];
    let finish = () => {};
    const place: SlotPlace = {
      quarks: [{ ...runs, status: "disabled", enabled: false }],
      runtimes: {},
      here: true,
      computer: { id: "here", name: "", icon: "desktop" },
      client: () => client,
      open: ignore,
      callTool: refuse,
      turnOn: (quark) => {
        turned.push(quark);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    };
    await act(async () =>
      root.render(
        <SlotPlaceContext.Provider value={place}>
          <QuarkGluon fill={fill} gluon={nightly} />
        </SlotPlaceContext.Provider>,
      ),
    );
    expect(container.textContent).toContain("Graph is off.");
    const turnOn = [...container.querySelectorAll("button")].find(
      (each) => each.textContent === "Turn on",
    );
    await act(async () => turnOn?.click());
    expect(turned).toEqual(["graph"]);
    // The wait shows at once, before Matter has taken it.
    expect(container.querySelector('[role="status"]')?.textContent).toBe("Turning on Graph…");
    await act(async () => finish());
  },
);

test.each([false, true])(
  "a card and a gluon drawn while their quark runs go when its binding loses its state, saying so with Reload, and draw afresh once it binds again (fill=%s)",
  async (fill) => {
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
            <QuarkGluon fill={fill} gluon={nightly} framed={false} />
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
  },
);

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

test("a holder can change fill without losing the owner's draft or focus", async () => {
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
  const draw = (fill?: boolean) =>
    act(async () =>
      root.render(
        <SlotPlaceContext.Provider value={place}>
          <QuarkGluon gluon={nightly} fill={fill} framed={false} />
        </SlotPlaceContext.Provider>,
      ),
    );
  await draw();
  const draft = container.querySelector<HTMLInputElement>('input[aria-label="Run draft"]');
  if (!draft) throw new Error("No run draft");
  draft.value = "Keep my draft";
  draft.focus();
  await draw(true);
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("Keep my draft");
  await draw(false);
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("Keep my draft");
});

test("a card offers Open in its quark only outside the installed owner's window, regardless of its displayed name", async () => {
  const button = (name: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
    );
  const opened: unknown[] = [];
  const place: SlotPlace = {
    quarks: [graph],
    runtimes: { "graph-1": ready() },
    here: true,
    computer: { id: "here", name: "", icon: "desktop" },
    client: () => client,
    open: (...at) => opened.push(at),
    callTool: refuse,
    turnOn: async () => {},
  };
  const draw = async (id: string, installation: string, window: boolean) =>
    act(async () =>
      root.render(
        <SlotPlaceContext.Provider value={place}>
          <QuarkScopeContext.Provider value={{ id: "graph", installation: "graph-1" }}>
            <WindowRouteContext.Provider
              value={
                window
                  ? {
                      quark: { id, installation },
                      location: { view: "thread", params: { id: "t1" } },
                      navigate: ignore,
                      open: ignore,
                    }
                  : null
              }
            >
              <CardOpener card={card} />
              <QuarkCard card={card} />
            </WindowRouteContext.Provider>
          </QuarkScopeContext.Provider>
        </SlotPlaceContext.Provider>,
      ),
    );
  await draw("graph", "graph-1", true);
  expect(container.querySelector("figcaption")?.textContent).toContain("7 days");
  expect(button("Open in Graph")).toBeUndefined();
  for (const [id, installation, window] of [
    ["other", "other-1", true],
    ["graph", "reinstalled", true],
    ["graph", "graph-1", false],
  ] as const) {
    await draw(id, installation, window);
    const open = button("Open in Graph");
    expect(open).toBeDefined();
    await act(async () => open?.click());
  }
  expect(opened).toEqual(Array.from({ length: 3 }, () => ["graph"]));
});

test("Matter's real window gives a nested card its containing installation", async () => {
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
      <SlotPlaceContext.Provider value={place}>
        <QuarkWindowView
          id="quark:graph"
          quark={graph}
          runtime={ready()}
          client={client}
          location={null}
          navigate={ignore}
          open={ignore}
          peers={{
            owner: {
              on: "here/graph",
              computer: "here",
              name: "",
              icon: "desktop",
              installation: "graph",
              here: true,
            },
            all: [],
            unreached: [],
            opensEmpty: () => true,
            reading: () => ignore,
            say: ignore,
          }}
          readsEverywhere={false}
          close={ignore}
          name={ignore}
          drawn={() => ignore}
          onViewFailure={ignore}
          onAskToFix={ignore}
          onStartAgain={ignore}
        />
      </SlotPlaceContext.Provider>,
    ),
  );
  expect(container.querySelector("figcaption")?.textContent).toContain("7 days");
});

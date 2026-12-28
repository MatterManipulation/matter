// @vitest-environment jsdom
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, vi } from "vitest";
import { Connection } from "../src/door/connection.ts";
import { pollerOf } from "../src/quark-host/poller.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { SeenLeases, SeenOn } from "../src/renderer/SeenQuarks.tsx";
import { ShownWindow, type WindowActions, WindowContents } from "../src/renderer/ShownWindow.tsx";
import { QuarkGluon, type SlotPlace, SlotPlaceContext } from "../src/renderer/ViewSlot.tsx";
import { started, type WindowId } from "../src/renderer/window-area.ts";
import { windowView } from "../src/renderer/window-view.ts";
import type { QuarkClient, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews } from "../src/sdk/views.ts";
import { useWindowInSight } from "../src/ui/window-actions.tsx";
import { testSides } from "./test-connection.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const source: QuarkDescriptor = {
  manifest: {
    id: "source",
    title: "Source",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Offers items",
    operations: [],
    gluons: { item: { title: "Item", place: "main", param: "id" } },
  },
  installation: "source-1",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/source" },
  rendererUrl: "source-ui",
};
const item: GluonRef = {
  quark: { id: "source", installation: "source-1", title: "Source" },
  kind: "item",
  id: "one",
  title: "First item",
};
const ui = defineUi({
  views: defineViews({
    main: { title: "Items", params: Schema.Struct({}) },
    item: { title: "Item", gluon: { place: "main" } },
  }),
  components: {
    main: () => null,
    item: function Item({ id }) {
      return (
        <output aria-label="Held item">
          {id}: {useWindowInSight() ? "seen" : "covered"}
        </output>
      );
    },
  },
});
const ready: Runtime = {
  phase: "ready",
  run: "none",
  ui: { url: "source-ui", module: { default: ui } },
};
const place: SlotPlace = {
  quarks: [source],
  runtimes: { "source-1": ready },
  here: true,
  computer: { id: "here", name: "", icon: "desktop" },
  client: () => ({}) as QuarkClient,
  open() {},
  turnOn: async () => {},
  callTool: async () => ({ content: [] }),
};
const actions: WindowActions = {
  change() {},
  raise() {},
  focusEntered() {},
  minimize() {},
  toggleFocus() {},
  close() {},
  navigate() {},
  about() {},
  showOn() {},
  swap: { start() {}, move() {}, finish() {}, cancel() {}, keyDown() {} },
  showAsks: () => () => {},
};
interface Drawing {
  id: WindowId;
  owner?: string;
  held?: GluonRef;
}
const holder: Drawing = { id: "quark:holder", owner: "holder", held: item };
interface Scene {
  windows?: Drawing[];
  minimized?: WindowId[];
  workspaceShows?: boolean;
  zoomed?: WindowId;
  front?: WindowId;
  layout?: "floating" | "columns";
  width?: number;
  at?: SlotPlace;
}

let root: Root;
let container: HTMLDivElement;
let sent: string[][];
/** What the computer counts, and its end, from the first draw on. */
let counted: { leases: SeenLeases; end: () => void } | undefined;
const send = async (ids: string[]) => {
  sent.push(ids);
};
const seen = () => sent.at(-1);

beforeEach(() => {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  sent = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  counted?.end();
  counted = undefined;
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The real window projection and drawing, without an Electron or quark process. */
function draw(
  {
    windows = [holder],
    minimized = [],
    workspaceShows = true,
    zoomed,
    front,
    layout = "floating",
    width = 1600,
    at = place,
  }: Scene = {},
  tell = send,
) {
  if (!counted) {
    const leases = new SeenLeases(tell);
    counted = { leases, end: leases.watch() };
  }
  const { leases } = counted;
  const open = windows.map(({ id }) => id);
  const area = {
    ...started([]),
    open,
    recent: open,
    order: open,
    active: front ?? open.at(-1) ?? null,
    zoomed: zoomed ?? null,
  };
  const { frames } = windowView({
    area,
    open,
    minimized,
    layout,
    workspaceShows,
    viewport: { width, height: 1000 },
    compact: false,
    row: { start: 0, end: width },
    sizeOf: () => [600, 400],
    describe: (id) => ({ quark: null, title: id, view: null, params: null }),
  });
  return act(async () =>
    root.render(
      <StrictMode>
        <SeenOn leases={leases}>
          <SlotPlaceContext value={at}>
            <WindowContents
              value={(id) => {
                const held = windows.find((each) => each.id === id)?.held;
                return held ? <QuarkGluon gluon={held} /> : null;
              }}
            >
              {frames.map(({ id, rect, tile, onScreen, inSight }) => (
                <ShownWindow
                  compact={false}
                  keys={{}}
                  key={id}
                  id={id}
                  title={id}
                  tabs={tile?.tabs ?? [id]}
                  titles={{ [id]: { quark: id } }}
                  active={area.active === id}
                  inSight={inSight}
                  band={100}
                  tiled={layout !== "floating"}
                  zoomed={zoomed === id}
                  hidden={!onScreen}
                  flashing={false}
                  geometry={rect}
                  sidebarCollapsed={false}
                  sidebarWidth={undefined}
                  endPanelCollapsed={false}
                  endPanelWidth={undefined}
                  back={undefined}
                  quark={windows.find((each) => each.id === id)?.owner}
                  actions={actions}
                />
              ))}
            </WindowContents>
          </SlotPlaceContext>
        </SeenOn>
      </StrictMode>,
    ),
  );
}

it("a drawn gluon counts its owner without an owner window, only until its box unmounts", async () => {
  await draw();
  expect(container.querySelector('[aria-label="Held item"]')?.textContent).toBe("one: seen");
  expect(seen()).toEqual(["holder", "source"]);
  await draw({ windows: [{ ...holder, held: undefined }] });
  expect(seen()).toEqual(["holder"]);
  await draw();
  expect(seen()).toEqual(["holder", "source"]);
  await draw({ windows: [] });
  expect(seen()).toEqual([]);
});

it("a mounted box in a minimized window, background tab, zoomed-away window or first open counts nothing", async () => {
  const conversation: Drawing = { id: "conversation" };
  await draw();
  expect(seen()).toContain("source");
  await draw({ minimized: [holder.id] });
  expect(seen()).toEqual([]);
  expect(container.querySelector('[aria-label="Held item"]')?.textContent).toBe("one: covered");
  await draw({
    windows: [holder, conversation],
    layout: "columns",
    width: 500,
    front: "conversation",
  });
  expect(seen()).toEqual([]);
  await draw({ windows: [holder, conversation], zoomed: "conversation" });
  expect(seen()).toEqual([]);
  await draw({ workspaceShows: false });
  expect(seen()).toEqual([]);
  await draw();
  expect(seen()).toEqual(["holder", "source"]);
});

it("two holders release separately, and the owner's own window keeps it seen after both boxes leave", async () => {
  const other: Drawing = { id: "quark:other", owner: "other", held: item };
  await draw({ windows: [holder, other] });
  expect(seen()).toEqual(["holder", "other", "source"]);
  await draw({ windows: [other] });
  expect(seen()).toEqual(["other", "source"]);
  const own: Drawing = { id: "quark:source", owner: "source" };
  await draw({ windows: [other, own] });
  await draw({ windows: [own] });
  expect(seen()).toEqual(["source"]);
  await draw({ windows: [own], minimized: [own.id] });
  expect(seen()).toEqual([]);
});

it("a hidden Matter page clears every lease's contribution and restores it on return", async () => {
  await draw();
  expect(seen()).toEqual(["holder", "source"]);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(seen()).toEqual([]);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(seen()).toEqual(["holder", "source"]);
});

it("only a box in view counts its owner", async () => {
  const watching = new Set<IntersectionObserverCallback>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly changed: IntersectionObserverCallback) {}
      observe() {
        watching.add(this.changed);
      }
      disconnect() {
        watching.delete(this.changed);
      }
    },
  );
  const intersect = (isIntersecting: boolean) =>
    act(async () => {
      for (const changed of watching)
        changed([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
  await draw();
  expect(seen()).toEqual(["holder"]);
  await intersect(true);
  expect(seen()).toEqual(["holder", "source"]);
  await intersect(false);
  expect(seen()).toEqual(["holder"]);
  await intersect(true);
  expect(seen()).toEqual(["holder", "source"]);
  await draw({ windows: [] });
  expect(seen()).toEqual([]);
});

it("a gluon reads its holder's overlap even while its owner's own window is on screen", async () => {
  await draw({ windows: [holder, { id: "quark:source", owner: "source" }], front: "quark:source" });
  expect(seen()).toEqual(["holder", "source"]);
  expect(container.querySelector('[aria-label="Held item"]')?.textContent).toBe("one: covered");
  await draw({ windows: [holder, { id: "quark:source", owner: "source" }], front: holder.id });
  expect(container.querySelector('[aria-label="Held item"]')?.textContent).toBe("one: seen");
});

it("a waiting owner or a reference to a replaced installation draws no owner's view and counts nothing", async () => {
  await draw();
  expect(seen()).toContain("source");
  await draw({ at: { ...place, runtimes: { "source-1": { phase: "loading" } } } });
  expect(container.querySelector('[aria-label="Held item"]')).toBeNull();
  expect(seen()).toEqual(["holder"]);
  await draw({
    windows: [{ ...holder, held: { ...item, quark: { ...item.quark, installation: "old" } } }],
  });
  expect(seen()).toEqual(["holder"]);
});

it.effect(
  "a visible held gluon wakes its owner's paced checks, which pause when the holder leaves",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const states = yield* QuarkStates;
        const visible = yield* SubscriptionRef.make(false);
        yield* SubscriptionRef.changes(states.seen).pipe(
          Stream.runForEach((ids) => SubscriptionRef.set(visible, ids.has("source"))),
          Effect.forkScoped,
        );
        const checks = yield* Ref.make(0);
        yield* pollerOf(visible)
          .every(
            "10 seconds",
            Ref.update(checks, (n) => n + 1),
            undefined,
          )
          .pipe(Effect.asVoid);
        const run = Effect.runPromiseWith(yield* Effect.context<never>());
        const window = yield* Connection.make("window", testSides().sides);
        const tell = (ids: string[]) =>
          run(states.setSeen(ids).pipe(Effect.provideService(Connection, window)));
        yield* TestClock.adjust("1 minute");
        expect(yield* Ref.get(checks)).toBe(0);
        yield* Effect.promise(() => draw({}, tell));
        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(checks)).toBe(1);
        yield* TestClock.adjust("10 seconds");
        expect(yield* Ref.get(checks)).toBe(2);
        yield* Effect.promise(() => draw({ minimized: [holder.id] }, tell));
        yield* TestClock.adjust("1 minute");
        expect(yield* Ref.get(checks)).toBe(2);
        yield* Effect.promise(() => draw({}, tell));
        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(checks)).toBe(3);
        yield* Effect.promise(() => draw({ windows: [] }, tell));
        yield* TestClock.adjust("1 minute");
        expect(yield* Ref.get(checks)).toBe(3);
      }).pipe(Effect.provide(QuarkStates.layer({ installed: [] }))),
    ),
);

// @vitest-environment jsdom
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { EMPTY_AREA, started } from "../src/renderer/window-area.ts";
import { type Appearance, DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { ONBOARDED, type Onboarding } from "../src/sdk/onboarding.ts";
import { defineUi, type PlaceProps } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate } from "../src/sdk/window/everywhere.tsx";
import type { AgentWindow, ShellRequest, WindowReply } from "../src/sdk/windows.ts";
import { windowAnswer } from "../src/sdk/windows-schema.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
HTMLCanvasElement.prototype.toDataURL = () => "";

const views = defineViews({
  place: {
    title: "Place",
    params: Schema.Struct({ name: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))) }),
  },
});

/** A quark that draws the place Matter gives it, as Pages or Board do. */
function PlaceView({ params }: PlaceProps<typeof views, "place">) {
  const navigate = useNavigate<typeof views>();
  return (
    <div>
      <output>{params.name ? `at ${params.name}` : "at start"}</output>
      <button type="button" onClick={() => navigate("place", { name: "north" })}>
        Go north
      </button>
    </div>
  );
}
const placeUi: QuarkUiModule = {
  default: defineUi({ views, components: { place: PlaceView } }),
};

function quark(
  id: string,
  title: string,
  own: ReturnType<typeof viewsManifest> = viewsManifest(views),
): QuarkDescriptor {
  return {
    manifest: {
      id,
      title,
      version: "1.0.0",
      kit: "2026.11.30.05",
      backend: { entry: "matter/backend.mjs" },
      renderer: "ui.js",
      window: { width: 600, height: 400 },
      icon: "icon.svg",
      views: own,
      description: `${title} for tests.`,
      operations: [],
    },
    installation: id,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: `/quarks/${id}` },
    rendererUrl: `app://matter/quarks/${id}/ui.js`,
  };
}

/** A desktop bridge whose window requests the test sends, as main would. */
function desktop(
  quarks: QuarkDescriptor[],
  permissions: MatterState["permissions"] = { installations: {}, seeWindows: true },
  appearance: Appearance = DEFAULT_APPEARANCE,
  onboarding: Onboarding = ONBOARDED,
) {
  let answer: ((request: ShellRequest) => Promise<WindowReply>) | undefined;
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => ({ quarks, permissions, hostStatus: "ready" as const }),
    appearance: {
      snapshot: appearanceSnapshot({ appearance }),
      save: async () => {},
      onChange: () => () => {},
    },
    answerWindows(next) {
      answer = next;
      return () => {
        if (answer === next) answer = undefined;
      };
    },
    onboarding: {
      snapshot: onboarding,
      save: async () => {},
    },
  });
  /** Asks one request the way the server does and waits for the page's answer. */
  const ask = async (request: ShellRequest) => (await askTogether(request))[0] as WindowReply;
  /** Asks requests together, before the page has drawn any of them. */
  const askTogether = async (...requests: ShellRequest[]) => {
    let answers: Promise<WindowReply>[] = [];
    await act(async () => {
      answers = requests.map(
        (request) => answer?.(request) ?? Promise.reject(new Error("Nothing answers")),
      );
    });
    await act(async () => {});
    return Promise.all(answers);
  };
  return { bridge, ask, askTogether };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === label) ?? null;
const labelled = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = async (element: HTMLElement | null) => {
  if (!element) throw new Error("Nothing to press");
  await act(async () => element.click());
};
/** Opens the mark's bar, where Settings and the quarks are. */
const menu = async () => {
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="dialog"][aria-label^="Matter"]',
  );
  if (mark?.getAttribute("aria-expanded") !== "true") await press(mark);
};
const windowOf = (title: string) =>
  container.querySelector<HTMLElement>(`[role="dialog"][aria-label="${title}"]`);
/** Matter quit with these quarks' first windows open. */
const leftOpen = (...quarkIds: string[]) =>
  saveArea(started(quarkIds.map((quarkId) => quarkWindow(quarkId))));
const start = async (bridge: DesktopBridge) => {
  await act(async () => root.render(<MatterApp bridge={bridge} loadQuark={async () => placeUi} />));
  await act(async () => {});
};
const listed = async (ask: ReturnType<typeof desktop>["ask"]) => {
  const reply = await ask({ action: "list" });
  if (!reply.ok) throw new Error(reply.message);
  return windowAnswer("list", reply).windows;
};

test("an unreadable window area stays untouched until the person starts a fresh area", async () => {
  const key = "matter:ui:window-area:v1";
  localStorage.setItem(key, "unreadable");
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  await start(bridge);
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(windowOf("Atlas")).toBeNull();
  expect(localStorage.getItem(key)).toBe("unreadable");
  expect(button("Start with no windows open")).not.toBeNull();

  await press(button("Start with no windows open"));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  // Only the mark's bar, open by itself on the empty stage.
  expect(
    container.querySelector('[role="dialog"]:not([aria-label="Open or ask Matter"])'),
  ).toBeNull();
  expect(savedArea()).toEqual(EMPTY_AREA);
  await menu();
  await press(labelled("Atlas"));
  expect(windowOf("Atlas")).not.toBeNull();
});

test("agent window requests open, place, move, report and close windows", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  saveArea({ ...EMPTY_AREA, arrangement: "tiles" });
  await start(bridge);

  const opened = await ask({
    action: "open",
    quark: "atlas",
    view: "place",
    params: { name: "harbour" },
    placement: "left",
  });
  expect(opened).toMatchObject({ ok: true, window: { id: "quark:atlas", view: "place" } });
  await ask({
    action: "open",
    quark: "beacon",
    view: "place",
    params: { name: "lighthouse" },
    placement: "right",
  });
  expect(windowOf("Atlas")?.textContent).toContain("at harbour");
  expect(windowOf("Beacon")?.textContent).toContain("at lighthouse");
  const both = await listed(ask);
  expect(both).toEqual<AgentWindow[]>([
    {
      id: "quark:atlas",
      quark: "atlas",
      title: "Atlas",
      view: "place",
      params: { name: "harbour" },
      placement: "left",
      focused: false,
      minimized: false,
      onScreen: true,
    },
    {
      id: "quark:beacon",
      quark: "beacon",
      title: "Beacon",
      view: "place",
      params: { name: "lighthouse" },
      placement: "right",
      focused: true,
      minimized: false,
      onScreen: true,
    },
  ]);

  // A place that is open brings its window forward; nothing new opens.
  expect(
    await ask({ action: "open", quark: "atlas", view: "place", params: { name: "harbour" } }),
  ).toMatchObject({ ok: true, window: { id: "quark:atlas", focused: true } });
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(2);

  // Any other place opens a new window beside the others, with its own id and place.
  expect(
    await ask({ action: "open", quark: "atlas", view: "place", params: { name: "reef" } }),
  ).toMatchObject({ ok: true, window: { id: "quark:atlas#2", title: "Atlas 2" } });
  expect(windowOf("Atlas 2")?.textContent).toContain("at reef");
  expect(windowOf("Atlas")?.textContent).toContain("at harbour");

  // Naming a window moves that window.
  expect(
    await ask({
      action: "open",
      quark: "atlas",
      view: "place",
      params: { name: "cove" },
      window: "quark:atlas",
    }),
  ).toMatchObject({ ok: true, window: { id: "quark:atlas", params: { name: "cove" } } });
  expect(
    await ask({
      action: "open",
      quark: "beacon",
      view: "place",
      params: {},
      window: "quark:atlas",
    }),
  ).toMatchObject({ ok: false, code: "UNKNOWN_WINDOW" });
  expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(3);

  // The person's click moves only the window it was in, and the list reports it.
  await press(windowOf("Atlas")?.querySelector("button:not([aria-label])") ?? null);
  const places = Object.fromEntries(
    (await listed(ask)).map((window) => [window.id, window.params]),
  );
  expect(places).toEqual({
    "quark:atlas": { name: "north" },
    "quark:beacon": { name: "lighthouse" },
    "quark:atlas#2": { name: "reef" },
  });

  expect(await ask({ action: "open", quark: "atlas", placement: "maximized" })).toMatchObject({
    ok: true,
    window: { placement: "maximized" },
  });

  expect(await ask({ action: "close", id: "quark:beacon" })).toEqual({ ok: true });
  expect(windowOf("Beacon")).toBeNull();
  expect(await ask({ action: "close", id: "quark:beacon" })).toMatchObject({
    ok: false,
    code: "UNKNOWN_WINDOW",
  });
});

test("Settings and Marketplace are listed but can't be opened or closed by an agent", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  await menu();
  await press(labelled("Settings"));
  await menu();
  await press(labelled("Marketplace"));
  expect((await listed(ask)).map((window) => [window.id, window.quark])).toEqual([
    ["quark:atlas", "atlas"],
    ["settings", null],
    ["marketplace", null],
  ]);
  for (const id of ["settings", "marketplace"] as const) {
    expect(await ask({ action: "close", id })).toMatchObject({ code: "WINDOW_NOT_ALLOWED" });
    expect(await ask({ action: "open", quark: id })).toMatchObject({ code: "WINDOW_NOT_ALLOWED" });
  }
  expect(windowOf("Settings")).not.toBeNull();
  expect(windowOf("Marketplace")).not.toBeNull();
});

test("a view that fails to render takes down its own window alone, until it shows another place", async () => {
  const notesUi: QuarkUiModule = {
    default: defineUi({
      views,
      components: {
        place: (props) => {
          if (props.params.name === "gone") throw new Error("Note not found");
          return <PlaceView {...props} />;
        },
      },
      Controller: () => <span>Atlas in the background</span>,
    }),
  };
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  vi.spyOn(console, "error").mockImplementation(() => {});
  leftOpen("atlas");
  await act(async () => root.render(<MatterApp bridge={bridge} loadQuark={async () => notesUi} />));
  await act(async () => {});
  expect(
    await ask({ action: "open", quark: "atlas", view: "place", params: { name: "gone" } }),
  ).toMatchObject({
    ok: true,
    window: { id: "quark:atlas#2", unavailable: expect.stringContaining("Note not found") },
  });
  // The other window and the quark's Controller carry on.
  expect(windowOf("Atlas")?.textContent).toContain("at start");
  expect(container.textContent).toContain("Atlas in the background");
  expect((await listed(ask)).map(({ id, unavailable }) => ({ id, unavailable }))).toEqual([
    { id: "quark:atlas", unavailable: undefined },
    { id: "quark:atlas#2", unavailable: expect.stringContaining("Note not found") },
  ]);
  // Taken to another place, the window draws it.
  expect(
    await ask({
      action: "open",
      quark: "atlas",
      view: "place",
      params: { name: "north" },
      window: "quark:atlas#2",
    }),
  ).toMatchObject({ ok: true, window: { id: "quark:atlas#2", params: { name: "north" } } });
  expect(windowOf("Atlas 2")?.textContent).toContain("at north");
  expect((await listed(ask)).map(({ unavailable }) => unavailable)).toEqual([undefined, undefined]);
});

test("windows asked for together each open, under ids of their own", async () => {
  const { bridge, ask, askTogether } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  const replies = await askTogether(
    { action: "open", quark: "atlas", view: "place", params: { name: "harbour" } },
    { action: "open", quark: "atlas", view: "place", params: { name: "lighthouse" } },
  );
  expect(replies.map((reply) => reply.ok && windowAnswer("open", reply).window.id)).toEqual([
    "quark:atlas#2",
    "quark:atlas#3",
  ]);
  expect((await listed(ask)).map((window) => [window.id, window.params])).toEqual([
    ["quark:atlas", {}],
    ["quark:atlas#2", { name: "harbour" }],
    ["quark:atlas#3", { name: "lighthouse" }],
  ]);
});

test("one place asked for twice together comes forward once, in one window", async () => {
  const { bridge, ask, askTogether } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  const harbour = {
    action: "open" as const,
    quark: "atlas",
    view: "place",
    params: { name: "harbour" },
  };
  const replies = await askTogether(harbour, harbour);
  expect(replies.map((reply) => reply.ok && windowAnswer("open", reply).window.id)).toEqual([
    "quark:atlas#2",
    "quark:atlas#2",
  ]);
  expect((await listed(ask)).map((window) => window.id)).toEqual(["quark:atlas", "quark:atlas#2"]);
});

test("while the first open has the screen, no window is on screen to agents, captures or notifications", async () => {
  const { bridge, ask } = desktop(
    [quark("atlas", "Atlas"), quark("beacon", "Beacon")],
    undefined,
    DEFAULT_APPEARANCE,
    { ...ONBOARDED, step: "agent" },
  );
  const fronts: (string | null)[] = [];
  bridge.notifications = {
    snapshot: async () => ({ unseen: [], allowed: { atlas: true } }),
    subscribe: () => () => {},
    inFront: async (quarkId) => void fronts.push(quarkId),
    seen: async () => {},
    allow: async () => {},
    onShow: () => () => {},
  };
  leftOpen("atlas");
  await start(bridge);
  // What Atlas says meanwhile isn't seen already: its window is under the first open.
  expect(fronts).toEqual([null]);
  expect(await ask({ action: "open", quark: "beacon" })).toMatchObject({
    ok: true,
    window: { id: "quark:beacon", onScreen: false },
  });
  expect((await listed(ask)).map(({ id, onScreen }) => ({ id, onScreen }))).toEqual([
    { id: "quark:atlas", onScreen: false },
    { id: "quark:beacon", onScreen: false },
  ]);
  const located = await ask({ action: "locate", id: "quark:atlas" });
  expect(located).toMatchObject({ ok: false, code: "MATTER_NOT_VISIBLE" });
  expect(located.ok === false && located.message).toContain("first open");
});

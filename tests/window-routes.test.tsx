// @vitest-environment jsdom
import { SidebarLayout, useWindowKeys, WindowActions } from "@matter/ui";
import * as Schema from "effect/Schema";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { saveArea, savedArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { CARD_MS } from "../src/renderer/NotificationCard.tsx";
import { TOOLS_WORDS } from "../src/renderer/QuarksPanel.tsx";
import { EMPTY_AREA, started } from "../src/renderer/window-area.ts";
import { type Appearance, DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { MatterState, QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge, QuarksSnapshot } from "../src/sdk/desktop.ts";
import type { NotificationsView, UnseenNotification } from "../src/sdk/notifications.ts";
import { ONBOARDED, type Onboarding } from "../src/sdk/onboarding.ts";
import type { PaletteIndex } from "../src/sdk/palette.ts";
import { defineUi, type PlaceProps, useWindowName } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { useNavigate, useOpen } from "../src/sdk/window/everywhere.tsx";
import {
  type AgentWindow,
  SEE_WINDOWS,
  type ShellRequest,
  type WindowReply,
} from "../src/sdk/windows.ts";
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

/** How many times a quark's view was drawn. */
let drawn = 0;

/** A quark that draws the place Matter gives it, as Pages or Board do. */
function PlaceView({ params, close }: PlaceProps<typeof views, "place">) {
  const navigate = useNavigate<typeof views>();
  const open = useOpen<typeof views>();
  drawn += 1;
  return (
    <div>
      <output>{params.name ? `at ${params.name}` : "at start"}</output>
      <button type="button" onClick={() => navigate("place", { name: "north" })}>
        Go north
      </button>
      <button type="button" onClick={() => open("place", { name: "south" })}>
        Open south beside
      </button>
      <button type="button" onClick={() => open("place", { name: "small" }, { mini: true })}>
        Open small
      </button>
      <button type="button" onClick={() => close?.()}>
        Close this window
      </button>
      <input aria-label="Note" />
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
  const saved: Onboarding[] = [];
  let answer: ((request: ShellRequest) => Promise<WindowReply>) | undefined;
  let pushState: ((state: MatterState) => void) | undefined;
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => ({ quarks, permissions, hostStatus: "ready" as const }),
    subscribe: (listener: (state: MatterState) => void) => {
      pushState = listener;
      return () => {
        pushState = undefined;
      };
    },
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
    windows: { setSeeWindows: vi.fn(async () => {}) },
    onboarding: {
      snapshot: onboarding,
      save: async (next) => void saved.push(next),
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
  /** Main's state changes, as when a quark is removed or installed. */
  const setQuarks = (next: QuarkDescriptor[]) =>
    act(async () => pushState?.({ quarks: next, permissions, hostStatus: "ready" }));
  return { bridge, ask, askTogether, setQuarks, saved };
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
  vi.unstubAllGlobals();
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === label) ?? null;
const labelled = (label: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const press = async (element: HTMLElement | null) => {
  if (!element) throw new Error("Nothing to press");
  await act(async () => element.click());
};
/** Opens the nucleus's menu, where Settings and the quarks are. */
const menu = async () => {
  const mark = container.querySelector<HTMLElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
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
  expect(container.querySelector('[role="dialog"]')).toBeNull();
  expect(savedArea()).toEqual(EMPTY_AREA);
  await menu();
  await press(labelled("Atlas"));
  expect(windowOf("Atlas")).not.toBeNull();
});

test("a failed save of the window area says so once and leaves the page as it is; the next change saves again", async () => {
  const records = new Map<string, string>();
  let writable = true;
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem(key: string, value: string) {
      if (!writable) throw new DOMException("Storage is full", "QuotaExceededError");
      records.set(key, value);
    },
  };
  const previous = started([quarkWindow("atlas")]);
  saveArea(previous, storage);
  vi.stubGlobal("localStorage", storage);
  toast.dismiss();
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  await start(bridge);
  expect(windowOf("Atlas")).not.toBeNull();
  writable = false;
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  // The page goes on as it was, Atlas still open; one notice says why.
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(windowOf("Atlas")).not.toBeNull();
  const notices = () =>
    toast
      .getToasts()
      .filter((shown) => "title" in shown && shown.title === "Matter couldn't save your windows.");
  expect(notices()).toHaveLength(1);
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(notices()).toHaveLength(1);
  expect(savedArea(storage)).toEqual(previous);
  // Once storage takes it again, the next change is saved.
  writable = true;
  await press(labelled("Close Atlas"));
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(savedArea(storage).open).toEqual([]);
  toast.dismiss();
});

test("a quark renders the place Matter holds for its window, which reopens there", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  expect(container.querySelector("output")?.textContent).toBe("at start");
  await press(button("Go north"));
  expect(container.querySelector("output")?.textContent).toBe("at north");

  // Closed and opened again from Matter's menu: the window is where it was.
  await press(labelled("Close Atlas"));
  expect(container.querySelector("output")).toBeNull();
  await menu();
  await press(button("Atlas"));
  expect(container.querySelector("output")?.textContent).toBe("at north");

  // And after Matter starts again.
  await act(async () => root.unmount());
  root = createRoot(container);
  await start(bridge);
  expect(container.querySelector("output")?.textContent).toBe("at north");
});

test("an agent's window change keeps Matter's page when the element the person was in can't take focus back", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas");
  await start(bridge);
  // A field that, like a page not attached yet, throws when focused, and loses focus as windows change.
  const note = container.querySelector<HTMLInputElement>('input[aria-label="Note"]');
  if (!note) throw new Error("No note");
  note.focus();
  note.focus = () => {
    throw new Error("The WebView must be attached to the DOM");
  };
  const blur = new MutationObserver(() => {
    if (document.activeElement === note) note.blur();
  });
  blur.observe(container, { subtree: true, childList: true, attributes: true });
  const answer = await ask({ action: "open", quark: "beacon" });
  blur.disconnect();
  expect(answer).toMatchObject({ ok: true });
  expect(windowOf("Atlas")).not.toBeNull();
  expect(windowOf("Beacon")).not.toBeNull();
});

test("a quark window that throws fails alone, in words, and Reload window draws it again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let broken = true;
  function Breaks() {
    if (broken) throw new Error("drawing exploded");
    return <output>drawn again</output>;
  }
  const breaking: QuarkUiModule = { default: defineUi({ views, components: { place: Breaks } }) };
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas", "beacon");
  await act(async () =>
    root.render(
      <MatterApp
        bridge={bridge}
        loadQuark={async (url) => (url.includes("/atlas/") ? breaking : placeUi)}
      />,
    ),
  );
  await act(async () => {});
  expect(windowOf("Atlas")?.textContent).toContain("Atlas's window stopped working");
  expect(windowOf("Atlas")?.textContent).not.toContain("drawing exploded");
  // Every other window, and what agents ask of windows, go on.
  expect(windowOf("Beacon")?.textContent).toContain("at start");
  expect(await ask({ action: "open", quark: "beacon" })).toMatchObject({ ok: true });
  broken = false;
  await press(button("Reload window"));
  expect(windowOf("Atlas")?.textContent).toContain("drawn again");
});

test("a quark's view opens a place of its own in another window, or brings that window forward", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  const shown = () => [...container.querySelectorAll("output")].map((place) => place.textContent);
  await press(button("Open south beside"));
  expect(shown()).toEqual(["at start", "at south"]);
  // Asked again from the first window, the one already at south comes forward: no third opens.
  await press(
    [...container.querySelectorAll("button")].find(
      (each) => each.textContent === "Open south beside",
    ) ?? null,
  );
  expect(shown()).toEqual(["at start", "at south"]);
});

test("a quark's view opens a place in the small window above the others, which goes back to the layout or closes as the person or its view says", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  const placements = async () =>
    Object.fromEntries(
      (await listed(ask)).map(({ view, params, placement }) => [
        `${view} ${JSON.stringify(params)}`,
        placement,
      ]),
    );
  await press(button("Open small"));
  expect(await placements()).toMatchObject({ 'place {"name":"small"}': "mini" });
  // Its own view closes it.
  const small = [...container.querySelectorAll("output")].findIndex(
    (place) => place.textContent === "at small",
  );
  await press(
    [...container.querySelectorAll("button")].filter(
      (each) => each.textContent === "Close this window",
    )[small] ?? null,
  );
  expect(Object.keys(await placements())).not.toContain('place {"name":"small"}');
});

test("Matter's menu and an agent bring forward the quark's window the person was in last", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas");
  await start(bridge);
  await press(button("Open south beside"));
  await menu();
  await press(labelled("Beacon"));
  expect(windowOf("Beacon")?.getAttribute("aria-current")).toBe("true");
  await menu();
  await press(labelled("Atlas, open"));
  expect(windowOf("Atlas 2")?.getAttribute("aria-current")).toBe("true");
  await menu();
  await press(labelled("Beacon, open"));
  expect(await ask({ action: "open", quark: "atlas" })).toMatchObject({
    ok: true,
    window: { id: "quark:atlas#2", focused: true },
  });
});

test("a place picked in the palette moves the quark's window the person is in, or was in last, and opens one only where none shows", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  const places = ["north", "south", "east"];
  const index: PaletteIndex = {
    quark: "atlas",
    installation: "atlas",
    revision: "r1",
    generation: 1,
    entries: places.map((name) => ({
      id: name,
      title: `Go ${name}`,
      kind: "Place",
      target: { kind: "place", view: "place", params: { name } },
    })),
  };
  bridge.palette = {
    snapshot: async () => [index],
    subscribe: () => () => {},
    run: async () => ({ ok: true }),
  };
  leftOpen("atlas", "beacon");
  await start(bridge);
  const pick = async (title: string) => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    const field = document.querySelector<HTMLInputElement>('[role="combobox"]');
    if (!field) throw new Error("No palette");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, title);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
      each.textContent?.includes(title),
    );
    await press(option ?? null);
  };
  const atlasWindows = () =>
    [...container.querySelectorAll('[role="dialog"]')]
      .filter((each) => each.getAttribute("aria-label")?.startsWith("Atlas"))
      .map((each) => each.querySelector("output")?.textContent);
  // Atlas's window is the one the person was in last: it goes south, and no other opens.
  await menu();
  await press(labelled("Atlas, open"));
  await menu();
  await press(labelled("Beacon, open"));
  await pick("Go south");
  expect(atlasWindows()).toEqual(["at south"]);
  expect(windowOf("Atlas")?.getAttribute("aria-current")).toBe("true");
  expect(windowOf("Beacon")?.querySelector("output")?.textContent).toBe("at start");
  // In it, another place moves it again.
  await pick("Go east");
  expect(atlasWindows()).toEqual(["at east"]);
});

test("a change elsewhere in the window area draws the quarks' views no more", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  const before = drawn;
  // The window area draws again for each of these; the quark's view doesn't.
  await act(async () => window.dispatchEvent(new Event("resize")));
  await menu();
  await press(labelled("Settings"));
  expect(drawn).toBe(before);
  // Its own change draws it.
  await press(button("Go north"));
  expect(drawn).toBeGreaterThan(before);
});

test("a place its quark no longer has stays in its window until the person opens another", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const area = started([quarkWindow("atlas")]);
  const [id = ""] = Object.keys(area.quarks);
  saveArea({ ...area, places: { [id]: { view: "gone", params: {} } } });
  await start(bridge);
  expect(windowOf("Atlas")).not.toBeNull();
  expect(container.querySelector("output")).toBeNull();
  await press(button("Open Place"));
  expect(container.querySelector("output")?.textContent).toBe("at start");
});

describe.each([
  ["tiling", "tiles", ["left", "right", "maximized", "tiled", "mini"]],
  ["floating", "floating", ["left", "right", "top", "bottom", "maximized", "tiled", "mini"]],
] as const)("placements in %s", (_name, arrangement, placements) => {
  test("an agent hears the layout's placements, and one it can't take changes nothing", async () => {
    const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
    saveArea({ ...EMPTY_AREA, arrangement });
    await start(bridge);
    const list = await ask({ action: "list" });
    expect(list).toMatchObject({ ok: true, layout: { placements } });
    for (const placement of ["top", "bottom"] as const) {
      const reply = await ask({ action: "open", quark: "atlas", placement });
      if (placements.includes(placement as never)) expect(reply).toMatchObject({ ok: true });
      else {
        expect(reply).toMatchObject({ ok: false, code: "PLACEMENT_UNAVAILABLE" });
        // It names the placements the layout takes.
        for (const taken of placements)
          expect(reply.ok === false && reply.guidance).toContain(taken);
        // Nothing opened or moved.
        expect(await listed(ask)).toEqual([]);
      }
    }
  });
});

describe.each([
  ["tiling", "tiles"],
  ["floating", "floating"],
] as const)("agent window requests in %s", (_name, arrangement) => {
  test("open, place, move, report and close windows", async () => {
    const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
    saveArea({ ...EMPTY_AREA, arrangement });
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
});

test("Settings is listed but can't be opened or closed by an agent", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  await menu();
  await press(labelled("Settings"));
  expect((await listed(ask)).map((window) => [window.id, window.quark])).toEqual([
    ["quark:atlas", "atlas"],
    ["settings", null],
  ]);
  expect(await ask({ action: "close", id: "settings" })).toMatchObject({
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(await ask({ action: "open", quark: "settings" })).toMatchObject({
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(windowOf("Settings")).not.toBeNull();
});

test("Marketplace opens from the menu and remains the person's own window", async () => {
  const { bridge, ask } = desktop([]);
  await start(bridge);
  await menu();
  await press(labelled("Marketplace"));
  expect(windowOf("Marketplace")).not.toBeNull();
  expect(
    windowOf("Marketplace")?.querySelector('input[aria-label="Search quarks"]'),
  ).not.toBeNull();
  expect((await listed(ask)).map((window) => [window.id, window.quark])).toEqual([
    ["marketplace", null],
  ]);
  expect(await ask({ action: "close", id: "marketplace" })).toMatchObject({
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(await ask({ action: "open", quark: "marketplace" })).toMatchObject({
    code: "WINDOW_NOT_ALLOWED",
  });
  expect(windowOf("Marketplace")).not.toBeNull();
});

test("the list says which windows are on screen, and why one shows none of its quark", async () => {
  const brokenUi: QuarkUiModule = {
    default: defineUi({
      views,
      components: {
        place: () => {
          throw new Error("Cannot read properties of undefined (reading 'map')");
        },
      },
    }),
  };
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("broken", "Broken")]);
  // React reports the render error it recovers from; the window shows it instead.
  vi.spyOn(console, "error").mockImplementation(() => {});
  leftOpen("atlas");
  await act(async () =>
    root.render(
      <MatterApp
        bridge={bridge}
        loadQuark={async (url) => (url.includes("/broken/") ? brokenUi : placeUi)}
      />,
    ),
  );
  await act(async () => {});
  // The open's own answer says the window shows none of its quark.
  expect(await ask({ action: "open", quark: "broken" })).toMatchObject({
    ok: true,
    window: {
      id: "quark:broken",
      // An agent reads what the window's code threw, beside the person's line.
      unavailable: expect.stringContaining("Cannot read properties of undefined (reading 'map')"),
    },
  });
  await press(labelled("Minimize Atlas"));
  expect(
    (await listed(ask)).map(({ id, onScreen, unavailable }) => ({ id, onScreen, unavailable })),
  ).toEqual([
    { id: "quark:atlas", onScreen: false, unavailable: undefined },
    {
      id: "quark:broken",
      onScreen: true,
      unavailable: expect.stringContaining("Cannot read properties of undefined (reading 'map')"),
    },
  ]);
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

test("a quark that goes takes its windows with it, and they come back where they were", async () => {
  const atlas = quark("atlas", "Atlas");
  const beacon = quark("beacon", "Beacon");
  const { bridge, ask, setQuarks } = desktop([atlas, beacon]);
  leftOpen("atlas");
  await start(bridge);
  await ask({ action: "open", quark: "beacon", view: "place", params: { name: "lighthouse" } });
  const ids = async () => (await listed(ask)).map((window) => window.id);
  expect(await ids()).toEqual(["quark:atlas", "quark:beacon"]);
  await setQuarks([atlas]);
  expect(await ids()).toEqual(["quark:atlas"]);
  expect(windowOf("Beacon")).toBeNull();
  await setQuarks([atlas, beacon]);
  expect(await ids()).toEqual(["quark:atlas", "quark:beacon"]);
  expect(windowOf("Beacon")?.textContent).toContain("at lighthouse");

  // A minimized one goes from the bar below the windows too, and comes back minimized.
  await press(labelled("Minimize Beacon"));
  expect(button("Beacon")).not.toBeNull();
  await setQuarks([atlas]);
  // Nothing left for it, not even a nameless button.
  expect(button("Beacon")).toBeNull();
  expect(button("Quark")).toBeNull();
  await setQuarks([atlas, beacon]);
  expect(button("Beacon")).not.toBeNull();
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

test("a quark names its window after what it shows, while it shows it", async () => {
  /** Names its window after the place, and has none at the start. */
  function Named({ params }: PlaceProps<typeof views, "place">) {
    const navigate = useNavigate<typeof views>();
    useWindowName(params.name ? `At ${params.name}` : undefined);
    return (
      <div>
        <button type="button" onClick={() => navigate("place", { name: "north" })}>
          Go north
        </button>
        <button type="button" onClick={() => navigate("place", {})}>
          Go back
        </button>
      </div>
    );
  }
  const namingUi: QuarkUiModule = {
    default: defineUi({ views, components: { place: Named } }),
  };
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await act(async () =>
    root.render(<MatterApp bridge={bridge} loadQuark={async () => namingUi} />),
  );
  await act(async () => {});
  const titles = async () => (await listed(ask)).map((window) => window.title);
  expect(windowOf("Atlas")).not.toBeNull();
  await press(button("Go north"));
  // Its title bar says its quark, then the place the quark named.
  expect(windowOf("Atlas · At north")?.textContent).toContain("Atlas · At north");
  expect(await titles()).toEqual(["Atlas · At north"]);
  // Back at a place it doesn't name, the window has its quark's name again.
  await press(button("Go back"));
  expect(await titles()).toEqual(["Atlas"]);
});

test("a window starts unnamed when its quark's UI is loaded afresh", async () => {
  function Named({ params }: PlaceProps<typeof views, "place">) {
    useWindowName(params.name ? `At ${params.name}` : undefined);
    return <output>{params.name}</output>;
  }
  const namingUi: QuarkUiModule = {
    default: defineUi({ views, components: { place: Named } }),
  };
  const atlas = quark("atlas", "Atlas");
  const { bridge, ask, setQuarks } = desktop([atlas]);
  await act(async () =>
    root.render(
      <MatterApp
        bridge={bridge}
        loadQuark={async (url) => (url.endsWith("?2") ? placeUi : namingUi)}
      />,
    ),
  );
  await ask({ action: "open", quark: "atlas", view: "place", params: { name: "north" } });
  expect((await listed(ask)).map((window) => window.title)).toEqual(["Atlas · At north"]);
  // An update's UI that names nothing: the old UI's name goes with it.
  await setQuarks([{ ...atlas, rendererUrl: `${atlas.rendererUrl}?2` }]);
  await act(async () => {});
  expect((await listed(ask)).map((window) => window.title)).toEqual(["Atlas"]);
});

test("a window change leaves the caret in the field being typed in", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas");
  await start(bridge);
  const note = windowOf("Atlas")?.querySelector("input");
  note?.focus();
  expect(document.activeElement).toBe(note);
  await ask({ action: "open", quark: "beacon", view: "place", params: { name: "x" } });
  await ask({ action: "open", quark: "atlas", view: "place", params: { name: "y" } });
  await ask({ action: "open", quark: "beacon", placement: "left" });
  expect(windowOf("Beacon")).not.toBeNull();
  expect(document.activeElement).toBe(note);
});

test("a window an agent opens stays in front when the caret goes back to where the person typed", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("comet", "Comet")]);
  // Comet's view takes the focus as it opens, as a search box might.
  const takesFocus: QuarkUiModule = {
    default: defineUi({
      views,
      components: {
        place: () => <input aria-label="Comet search" ref={(input) => input?.focus()} />,
      },
    }),
  };
  leftOpen("atlas");
  await act(async () =>
    root.render(
      <MatterApp
        bridge={bridge}
        loadQuark={async (url) => (url.includes("/comet/") ? takesFocus : placeUi)}
      />,
    ),
  );
  await act(async () => {});
  const note = windowOf("Atlas")?.querySelector("input");
  note?.focus();
  await ask({ action: "open", quark: "comet" });
  expect(document.activeElement).toBe(note);
  expect(windowOf("Comet")?.getAttribute("aria-current")).toBe("true");
});

test("a screenshot finds its window, then flashes it", async () => {
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  leftOpen("atlas");
  await start(bridge);
  expect(await ask({ action: "locate", id: "quark:atlas" })).toMatchObject({
    ok: true,
    rect: { x: expect.any(Number), width: expect.any(Number) },
  });
  expect(await ask({ action: "locate", id: "quark:gone" })).toMatchObject({
    code: "UNKNOWN_WINDOW",
  });
  await press(labelled("Minimize Atlas"));
  expect(await ask({ action: "locate", id: "quark:atlas" })).toMatchObject({
    code: "MATTER_NOT_VISIBLE",
  });
  await ask({ action: "open", quark: "atlas" });
  await ask({ action: "flash", id: "quark:atlas" });
  expect(windowOf("Atlas")?.hasAttribute("data-flash")).toBe(true);
  // Getting ready for the next capture takes an earlier flash out of it.
  expect(await ask({ action: "locate" })).toEqual({ ok: true });
  expect(windowOf("Atlas")?.hasAttribute("data-flash")).toBe(false);
});

test("Settings → Allowed actions holds Matter's own, letting agents see its windows, on until turned off", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  await start(bridge);
  await menu();
  await press(labelled("Settings"));
  await press(button("Allowed actions"));
  const toggle = container.querySelector<HTMLButtonElement>(
    `button[role="switch"][aria-label="${SEE_WINDOWS.title}"]`,
  );
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  await press(toggle);
  expect(bridge.windows?.setSeeWindows).toHaveBeenCalledWith(false);

  await act(async () => root.unmount());
  root = createRoot(container);
  const off = desktop([quark("atlas", "Atlas")], { installations: {}, seeWindows: false });
  await start(off.bridge);
  await menu();
  await press(labelled("Settings"));
  await press(button("Allowed actions"));
  expect(
    container
      .querySelector(`button[role="switch"][aria-label="${SEE_WINDOWS.title}"]`)
      ?.getAttribute("aria-checked"),
  ).toBe("false");
});

/** Main's side of quarks' notifications, as the test drives it. */
function notificationsOf(bridge: DesktopBridge, allowed: Record<string, boolean> = {}) {
  const heard = { fronts: [] as (string | null)[], seen: [] as string[], allowed: [] as unknown[] };
  let push: (view: NotificationsView) => void = () => {};
  let shown: (unseen: UnseenNotification) => void = () => {};
  bridge.notifications = {
    snapshot: async () => ({ unseen: [], allowed }),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
    inFront: async (quarkId) => void heard.fronts.push(quarkId),
    seen: async (id) => void heard.seen.push(id),
    allow: async (quarkId, on) => void heard.allowed.push([quarkId, on]),
    onShow: (listener) => {
      shown = listener;
      return () => {};
    },
  };
  const sent = (id: string, title: string, name: string): UnseenNotification => ({
    id,
    quark: { id: "atlas", title: "Atlas", installation: "atlas" },
    notification: { title, place: { view: "place", params: { name } } },
    at: 1,
  });
  return {
    heard,
    sent,
    tell: (unseen: UnseenNotification[]) => act(async () => push({ unseen, allowed })),
    /** One arrives while Matter is in front: main shows it, after saying it is unseen. */
    show: async (unseen: UnseenNotification) => {
      await act(async () => push({ unseen: [unseen], allowed }));
      await act(async () => shown(unseen));
    },
  };
}

test("a notification not seen yet shows in Matter's menu, and opening it takes the person to its place", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { heard, sent, tell } = notificationsOf(bridge, { atlas: true });
  await start(bridge);
  expect(heard.fronts).toEqual([null]);
  const north = sent("n1", "North changed", "north");
  await tell([north]);
  await menu();
  expect(labelled("Atlas, North changed")).not.toBeNull();
  // The menu's status line shows it too.
  expect(container.textContent).toContain("North changed");
  await press(labelled("Open what it's about"));
  expect(container.querySelector("output")?.textContent).toBe("at north");
  expect(heard.seen).toEqual(["n1"]);
  // Main hears its window is in front: what Atlas says is seen while Matter is.
  expect(heard.fronts.at(-1)).toBe("atlas");

  // Another takes the same window to its place, as a link would, instead of opening one.
  await tell([sent("n2", "South changed", "south")]);
  await menu();
  await press(labelled("Open what it's about"));
  expect([...container.querySelectorAll("output")].map((shown) => shown.textContent)).toEqual([
    "at south",
  ]);
  expect(heard.seen).toEqual(["n1", "n2"]);
});

test("a quark without a window says it on its page, where each notification is read and dismissed", async () => {
  const watcher = quark("watcher", "Watcher");
  const { renderer: _renderer, window: _window, views: _views, ...manifest } = watcher.manifest;
  watcher.manifest = manifest;
  delete watcher.rendererUrl;
  const { bridge } = desktop([watcher]);
  const { heard, tell } = notificationsOf(bridge, { watcher: true });
  await start(bridge);
  const said = (id: string, title: string, body: string): UnseenNotification => ({
    id,
    quark: { id: "watcher", title: "Watcher", installation: "watcher" },
    notification: { title, body },
    at: 1,
  });
  await tell([
    said("n1", "Disk almost full", "92% of /data"),
    said("n2", "Backup done", "At 03:00"),
  ]);
  await menu();
  await press(labelled("Open what it's about"));
  // Nothing is seen until the person reads it there.
  expect(heard.seen).toEqual([]);
  const list = () => container.querySelector('ul[aria-label="What Watcher told you"]');
  expect(list()?.textContent).toContain("Disk almost full92% of /data");
  expect(list()?.textContent).toContain("Backup doneAt 03:00");
  await press(labelled("Dismiss Backup done"));
  expect(heard.seen).toEqual(["n2"]);
});

test("a notification arriving while Matter is in front drops from the mark on a card for a few seconds", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { heard, sent, show } = notificationsOf(bridge, { atlas: true });
  await start(bridge);
  // The card hangs from the mark, over the windows, outside them.
  const card = () => document.querySelector('[role="status"][aria-label^="Atlas:"]');
  const onCard = (label: string) =>
    [...(card()?.querySelectorAll("button") ?? [])].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === label,
    ) ?? null;

  // Open takes the person to its place, and the notification is seen.
  await show(sent("n1", "North changed", "north"));
  expect(card()?.textContent).toContain("North changed");
  await press(onCard("Open"));
  expect(container.querySelector("output")?.textContent).toBe("at north");
  expect(heard.seen).toEqual(["n1"]);
  expect(card()).toBeNull();

  // Dismissed, it is seen without opening anything.
  await show(sent("n2", "South changed", "south"));
  expect(onCard("Dismiss")?.getAttribute("aria-label")).toBe("Dismiss");
  await press(onCard("Dismiss"));
  expect(heard.seen).toEqual(["n1", "n2"]);
  expect(card()).toBeNull();

  // Left alone, it goes after a few seconds; the notification stays for the mark's menu.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await show(sent("n3", "East changed", "east"));
    expect(card()).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(CARD_MS));
    expect(card()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
  expect(heard.seen).toEqual(["n1", "n2"]);
  await menu();
  expect(labelled("Atlas, East changed")).not.toBeNull();
});

test("on the empty screen, the menu steps aside while a card hangs from the mark, and comes back once it goes", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { sent, show } = notificationsOf(bridge, { atlas: true });
  await start(bridge);
  const shownMenu = () => container.querySelector('[role="menu"][aria-label="Matter"]');
  const card = () => document.querySelector('[role="status"][aria-label^="Atlas:"]');
  expect(shownMenu()).not.toBeNull();
  await show(sent("n1", "North changed", "north"));
  expect(card()).not.toBeNull();
  expect(shownMenu()).toBeNull();
  await press(card()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]') ?? null);
  expect(card()).toBeNull();
  expect(shownMenu()).not.toBeNull();
});

test("an install an agent asked for hangs from the mark as it builds, and stays to say what it means until dismissed", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  let push: (snapshot: QuarksSnapshot) => void = () => {};
  const cancelled: string[] = [];
  bridge.quarks = {
    ...bridge.quarks,
    snapshot: async () => ({ installed: [], building: [], failed: [] }),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
    cancelInstall: async (id) => {
      cancelled.push(id);
    },
  };
  await start(bridge);
  const tell = (snapshot: Partial<QuarksSnapshot>) =>
    act(async () => push({ installed: [], building: [], failed: [], ...snapshot }));
  const card = () => document.querySelector('[role="status"][aria-label="Installing quarks"]');
  const onCard = (label: string) =>
    [...(card()?.querySelectorAll("button") ?? [])].find((each) => each.textContent === label) ??
    null;
  const update = { id: "i1", quark: "atlas", title: "Atlas", kind: "update", by: "agent" } as const;

  // The person's own install shows where they started it.
  await tell({ building: [{ ...update, by: "person", step: "packages" }] });
  expect(card()).toBeNull();

  await tell({ building: [{ ...update, step: "packages" }] });
  expect(card()?.textContent).toContain("Atlas");
  const packages = card()?.textContent;
  await press(onCard("Cancel"));
  expect(cancelled).toEqual(["i1"]);
  // It follows the step; once it stores the package, it can't be cancelled.
  await tell({ building: [{ ...update, step: "installing" }] });
  expect(card()?.textContent).not.toBe(packages);
  expect(onCard("Cancel")).toBeNull();

  const failed = {
    id: "f1",
    source: { kind: "folder", path: "/work/atlas" },
    quark: "atlas",
    title: "Atlas",
    kind: "update",
    by: "agent",
    reason: "It doesn't build.",
    problem: {
      code: "QUARK_BUILD_FAILED",
      message: "The build stopped at ui/index.tsx",
      report: "ui/index.tsx(3,7): error TS2322",
    },
  } as const;
  await tell({ failed: [failed] });
  // What it means to the person, never what the tools said.
  expect(card()?.textContent).toContain(failed.reason);
  expect(card()?.textContent).not.toContain(failed.problem.message);
  expect(card()?.textContent).not.toContain(failed.problem.report);
  expect(onCard("Ask Matter to fix it")).not.toBeNull();
  await press(onCard("Dismiss"));
  expect(card()).toBeNull();
  // Dismissed, it stays gone; another failure shows.
  await tell({ failed: [failed] });
  expect(card()).toBeNull();
  await tell({ failed: [{ ...failed, id: "f2" }] });
  expect(card()).not.toBeNull();
  // One the person started shows where they started it, never here.
  await tell({ failed: [{ ...failed, id: "f3", by: "person" }] });
  expect(card()).toBeNull();
  // Built and installed, nothing hangs there.
  await tell({});
  expect(card()).toBeNull();
});

test("a notification shows while an install only reports, and waits while one that failed asks the person", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { sent, show } = notificationsOf(bridge, { atlas: true });
  let push: (snapshot: QuarksSnapshot) => void = () => {};
  bridge.quarks = {
    ...bridge.quarks,
    snapshot: async () => ({ installed: [], building: [], failed: [] }),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
  };
  await start(bridge);
  const tell = (snapshot: Partial<QuarksSnapshot>) =>
    act(async () => push({ installed: [], building: [], failed: [], ...snapshot }));
  const note = () => document.querySelector('[role="status"][aria-label^="Atlas:"]');
  const install = {
    id: "i1",
    quark: "board",
    title: "Board",
    kind: "install",
    by: "agent",
  } as const;

  await tell({ building: [{ ...install, step: "packages" }] });
  await show(sent("n1", "North changed", "north"));
  expect(note()?.textContent).toContain("North changed");
  await press(note()?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]') ?? null);

  await tell({
    failed: [
      {
        ...install,
        source: { kind: "folder", path: "/work/board" },
        reason: "It doesn't build.",
        problem: { code: "QUARK_BUILD_FAILED", message: "The build stopped" },
      },
    ],
  });
  await show(sent("n2", "South changed", "south"));
  expect(note()).toBeNull();
  await press(
    [...document.querySelectorAll("button")].find(
      (each) => each.getAttribute("aria-label") === "Dismiss Board",
    ) ?? null,
  );
  expect(note()?.textContent).toContain("South changed");
});

/** Main's installs, which the test reports. */
function reportedInstalls(bridge: DesktopBridge) {
  let push: (snapshot: QuarksSnapshot) => void = () => {};
  bridge.quarks = {
    ...bridge.quarks,
    snapshot: async () => ({ installed: [], building: [], failed: [] }),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
  };
  return (snapshot: Partial<QuarksSnapshot>) =>
    act(async () => push({ installed: [], building: [], failed: [], ...snapshot }));
}
const board = { id: "i1", quark: "board", title: "Board", kind: "install", by: "agent" } as const;
const installsCard = () =>
  document.querySelector('[role="status"][aria-label="Installing quarks"]');

test("one card hangs from the mark: a failed install keeps a notification waiting its turn, and none is lost", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { sent, show } = notificationsOf(bridge, { atlas: true });
  const installs = reportedInstalls(bridge);
  await start(bridge);
  const note = () => document.querySelector('[role="status"][aria-label^="Atlas:"]');
  await installs({
    failed: [
      {
        ...board,
        source: { kind: "folder", path: "/work/board" },
        reason: "It doesn't build.",
        problem: { code: "QUARK_BUILD_FAILED", message: "The build stopped" },
      },
    ],
  });
  await show(sent("n1", "North changed", "north"));
  expect(installsCard()).not.toBeNull();
  expect(note()).toBeNull();
  // The failed install dismissed, the notification that waited shows.
  await press(document.querySelector<HTMLElement>('button[aria-label="Dismiss Board"]'));
  expect(note()?.textContent).toContain("North changed");
});

test("a card that goes while one of its buttons has the focus gives the focus back where it came from", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas")]);
  const { sent, show } = notificationsOf(bridge, { atlas: true });
  await start(bridge);
  await show(sent("n1", "North changed", "north"));
  const mark = container.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
  await act(async () => mark?.focus());
  const dismiss = document
    .querySelector('[role="status"][aria-label^="Atlas:"]')
    ?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
  expect(dismiss?.getAttribute("aria-label")).toBe("Dismiss");
  await act(async () => dismiss?.focus());
  expect(document.activeElement).toBe(dismiss);
  await press(dismiss ?? null);
  expect(document.activeElement).toBe(mark);
});

test("Matter building quarks again hangs from the mark as one card: what builds, how many more wait, and what failed", async () => {
  const waiting = (id: string, title: string) => ({ ...quark(id, title), rebuild: {} });
  const descriptors = [
    waiting("atlas", "Atlas"),
    waiting("board", "Board"),
    waiting("notes", "Notes"),
  ];
  const { bridge, setQuarks } = desktop([...descriptors, quark("pages", "Pages")]);
  let push: (snapshot: QuarksSnapshot) => void = () => {};
  bridge.quarks = {
    ...bridge.quarks,
    snapshot: async () => ({ installed: [], building: [], failed: [] }),
    subscribe: (listener) => {
      push = listener;
      return () => {};
    },
  };
  await start(bridge);
  const tell = (snapshot: Partial<QuarksSnapshot>) =>
    act(async () => push({ installed: [], building: [], failed: [], ...snapshot }));
  const card = () =>
    document.querySelector('[role="status"][aria-label="Updating your quarks for this Matter"]');
  // The card's own, not the line that opens it.
  const buttons = () =>
    [...(card()?.querySelectorAll("section button") ?? [])].map((each) => each.textContent);
  const rebuilding = (id: string, title: string) =>
    ({ id: `r-${id}`, quark: id, title, kind: "rebuild", by: "matter", step: "building" }) as const;

  // Waiting, before any builds, on Matter's tools: the card already says so.
  await tell({ kit: { status: "preparing" } });
  expect(card()?.textContent).toContain(TOOLS_WORDS);
  expect(card()?.textContent).toContain("3 more waiting");
  await tell({ kit: { status: "ready" } });
  expect(card()?.textContent).not.toContain(TOOLS_WORDS);
  expect(card()?.textContent).toContain("3 more waiting");
  // Two build at once; one more waits. What Matter builds again has nothing to press.
  await tell({ building: [rebuilding("atlas", "Atlas"), rebuilding("board", "Board")] });
  expect(card()?.textContent).toContain("Atlas");
  expect(card()?.textContent).toContain("Board");
  expect(card()?.textContent).toContain("1 more waiting");
  expect(buttons()).toEqual([]);

  // Notes fails, the rest are built: what it means stays until dismissed.
  const failed = {
    id: "f-notes",
    source: { kind: "folder", path: "/work/notes" },
    quark: "notes",
    title: "Notes",
    kind: "rebuild",
    by: "matter",
    reason: "The repository can't be found.",
    problem: {
      code: "GIT_REPO_NOT_FOUND",
      message: "The repository can't be found",
      report: "fatal: '/tmp/quarks.git' does not appear to be a git repository",
    },
  } as const;
  await setQuarks([
    quark("atlas", "Atlas"),
    quark("board", "Board"),
    { ...quark("notes", "Notes"), rebuild: { failed: failed.problem } },
    quark("pages", "Pages"),
  ]);
  await tell({ failed: [failed] });
  expect(card()?.textContent).not.toContain("more waiting");
  expect(card()?.textContent).toContain("Notes");
  expect(card()?.textContent).toContain(failed.reason);
  expect(card()?.textContent).not.toContain(failed.problem.report);
  expect(buttons()).toEqual(["Ask Matter to fix it", "Dismiss"]);
  const dismiss = [...(card()?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === "Dismiss",
  );
  await press(dismiss ?? null);
  expect(card()).toBeNull();
});

test("while the first open has the screen, no window is on screen to agents, captures or notifications", async () => {
  const { bridge, ask } = desktop(
    [quark("atlas", "Atlas"), quark("beacon", "Beacon")],
    undefined,
    DEFAULT_APPEARANCE,
    { ...ONBOARDED, step: "agent" },
  );
  const { heard } = notificationsOf(bridge, { atlas: true });
  leftOpen("atlas");
  await start(bridge);
  // What Atlas says meanwhile isn't seen already: its window is under the first open.
  expect(heard.fronts).toEqual([null]);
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

test("a quark asked once whether it may notify has its switch on its page in Settings", async () => {
  const asked = desktop([quark("atlas", "Atlas"), quark("pages", "Pages")]);
  const { heard } = notificationsOf(asked.bridge, { atlas: false });
  await start(asked.bridge);
  await menu();
  await press(labelled("Settings"));
  // A quark's page, found by its name: the rail lists Matter's pages alone.
  const quarkPage = async (title: string) => {
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        search,
        title,
      );
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await press(container.querySelector(`[role="option"][aria-label="${title} Quark"]`));
  };
  await quarkPage("Atlas");
  const toggle = labelled("Let Atlas notify you");
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  await press(toggle);
  expect(heard.allowed).toEqual([["atlas", true]]);
  // One never asked has no switch.
  await quarkPage("Pages");
  expect(labelled("Let Pages notify you")).toBeNull();
});

test("a tiled window moves by trading places: Option and an arrow, or its title dragged onto another pane", async () => {
  // jsdom has no pointer capture; the drag needs none to be tested.
  HTMLElement.prototype.setPointerCapture ??= () => {};
  const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  await start(bridge);
  await ask({ action: "open", quark: "atlas", placement: "left" });
  await ask({ action: "open", quark: "beacon", placement: "right" });
  const where = async () =>
    Object.fromEntries((await listed(ask)).map((entry) => [entry.title, entry.placement]));
  expect(await where()).toEqual({ Atlas: "left", Beacon: "right" });

  const titleOf = (name: string) => labelled(`${name} window`);
  await act(async () => {
    titleOf("Atlas")?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }),
    );
  });
  expect(await where()).toEqual({ Atlas: "right", Beacon: "left" });

  const centre = (name: string) => {
    const frame = windowOf(name);
    if (!frame) throw new Error(`No ${name} window`);
    const { left, top, width, height } = frame.style;
    return {
      clientX: Number.parseFloat(left) + Number.parseFloat(width) / 2,
      clientY: Number.parseFloat(top) + Number.parseFloat(height) / 2,
    };
  };
  const pointer = (
    target: Element | null,
    type: string,
    at: { clientX: number; clientY: number },
  ) =>
    act(async () => {
      target?.dispatchEvent(new MouseEvent(type, { ...at, button: 0, bubbles: true }));
    });
  const status = () => container.querySelector('[role="status"]')?.textContent ?? null;

  // Dragged onto the other pane and let go there: they trade places back.
  const from = centre("Beacon");
  const onto = centre("Atlas");
  await pointer(titleOf("Beacon"), "pointerdown", from);
  await pointer(titleOf("Beacon"), "pointermove", onto);
  // The drag says which window it would trade places with.
  expect(status()).toContain("Atlas");
  await pointer(titleOf("Beacon"), "pointerup", onto);
  expect(await where()).toEqual({ Atlas: "left", Beacon: "right" });

  // Escape while dragging changes nothing.
  await pointer(titleOf("Atlas"), "pointerdown", centre("Atlas"));
  await pointer(titleOf("Atlas"), "pointermove", centre("Beacon"));
  expect(status()).toContain("Beacon");
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(status()).toBeNull();
  await pointer(titleOf("Atlas"), "pointerup", centre("Beacon"));
  expect(await where()).toEqual({ Atlas: "left", Beacon: "right" });
});

describe("what a quark's window offers its views", () => {
  const shelf = defineViews({
    shelf: { title: "Shelf", params: Schema.Struct({}) },
    book: { title: "Book", params: Schema.Struct({ id: Schema.String }), parent: "shelf" },
  });
  /** Keys each window heard, by its quark. */
  let heard: string[] = [];
  function Shelf() {
    const navigate = useNavigate<typeof shelf>();
    return (
      <button type="button" onClick={() => navigate("book", { id: "dune" })}>
        Open Dune
      </button>
    );
  }
  function Book({ params }: PlaceProps<typeof shelf, "book">) {
    const [marked, setMarked] = useState(false);
    useWindowKeys((event) => heard.push(`${params.id}:${event.key}`));
    return (
      <SidebarLayout
        width={200}
        sidebar={<p>Notes</p>}
        endPanel={<input aria-label="Rating" />}
        endPanelLabel="Book details"
        endPanelWidth={260}
      >
        <WindowActions
          actions={[
            {
              label: "Bookmark",
              icon: "check",
              pressed: marked,
              onSelect: () => setMarked(!marked),
            },
          ]}
        />
        <output>{params.id}</output>
        <input aria-label="Search" />
      </SidebarLayout>
    );
  }
  const shelfUi: QuarkUiModule = {
    default: defineUi({ views: shelf, components: { shelf: Shelf, book: Book } }),
  };
  const library = (id: string, title: string) => quark(id, title, viewsManifest(shelf));
  const startShelves = async (bridge: DesktopBridge) => {
    await act(async () =>
      root.render(<MatterApp bridge={bridge} loadQuark={async () => shelfUi} />),
    );
    await act(async () => {});
  };
  const key = (key: string, target: EventTarget = window) =>
    act(async () => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  beforeEach(() => {
    heard = [];
  });

  test("a view with a parent gets a back arrow in the header, which goes there", async () => {
    const { bridge } = desktop([library("atlas", "Atlas")]);
    leftOpen("atlas");
    await startShelves(bridge);
    expect(labelled("Back to Shelf")).toBeNull();
    await press(button("Open Dune"));
    expect(container.querySelector("output")?.textContent).toBe("dune");
    await press(labelled("Back to Shelf"));
    expect(button("Open Dune")).not.toBeNull();
    expect(labelled("Back to Shelf")).toBeNull();
  });

  test("a view's actions show in its window's header while it is drawn", async () => {
    const { bridge } = desktop([library("atlas", "Atlas")]);
    leftOpen("atlas");
    await startShelves(bridge);
    expect(labelled("Bookmark")).toBeNull();
    await press(button("Open Dune"));
    const header = () => windowOf("Atlas")?.querySelector("header");
    const bookmark = () => header()?.querySelector<HTMLButtonElement>('[aria-label="Bookmark"]');
    expect(bookmark()?.getAttribute("aria-pressed")).toBe("false");
    await press(bookmark() ?? null);
    expect(bookmark()?.getAttribute("aria-pressed")).toBe("true");
    await press(labelled("Back to Shelf"));
    expect(bookmark()).toBeNull();
  });

  test("a view hears the keys pressed in its window alone, and none typed into a field", async () => {
    const { bridge, ask } = desktop([library("atlas", "Atlas"), library("beacon", "Beacon")]);
    leftOpen("atlas");
    await startShelves(bridge);
    await press(button("Open Dune"));
    await ask({ action: "open", quark: "beacon", view: "book", params: { id: "emma" } });
    expect(windowOf("Beacon")?.getAttribute("aria-current")).toBe("true");
    await key("c");
    expect(heard).toEqual(["emma:c"]);
    await act(async () =>
      windowOf("Atlas")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })),
    );
    await key("c");
    await key("x", windowOf("Atlas")?.querySelector("input") ?? window);
    expect(heard).toEqual(["emma:c", "dune:c"]);
  });

  test("the title-row end-panel toggle follows the view and keeps each window's choice across reopening", async () => {
    const { bridge, ask } = desktop([library("atlas", "Atlas"), library("beacon", "Beacon")]);
    leftOpen("atlas");
    await startShelves(bridge);
    expect(labelled("Hide right panel")).toBeNull();
    await press(button("Open Dune"));
    const rating = () => {
      const found = windowOf("Atlas")?.querySelector<HTMLInputElement>('[aria-label="Rating"]');
      if (!found) throw new Error("No rating input");
      return found;
    };
    expect(rating().closest("[hidden]")).toBeNull();
    await press(labelled("Hide right panel"));
    expect(rating().closest("[hidden]")).not.toBeNull();
    expect(labelled("Show right panel")).not.toBeNull();
    expect(container.querySelector('[aria-label="Resize right panel"]')).toBeNull();
    // The left sidebar still shows, and another window starts open on the right.
    expect(labelled("Hide sidebar")).not.toBeNull();
    await ask({ action: "open", quark: "beacon", view: "book", params: { id: "emma" } });
    expect(
      windowOf("Beacon")?.querySelector('[aria-label="Hide right panel"]') ?? null,
    ).not.toBeNull();
    await ask({ action: "close", id: "quark:atlas" });
    await ask({ action: "open", quark: "atlas", view: "book", params: { id: "dune" } });
    expect(rating().closest("[hidden]")).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    await startShelves(bridge);
    expect(rating().closest("[hidden]")).not.toBeNull();
    await press(windowOf("Atlas")?.querySelector('[aria-label="Show right panel"]') ?? null);
    expect(rating().closest("[hidden]")).toBeNull();
    await press(windowOf("Atlas")?.querySelector('[aria-label="Back to Shelf"]') ?? null);
    expect(windowOf("Atlas")?.querySelector('[aria-label="Hide right panel"]')).toBeNull();
  });

  test("the end edge moves left to widen, keeps its width across a restart, and resets", async () => {
    const { bridge } = desktop([library("atlas", "Atlas")]);
    leftOpen("atlas");
    await startShelves(bridge);
    await press(button("Open Dune"));
    const edge = () => {
      const found = container.querySelector<HTMLElement>('[aria-label="Resize right panel"]');
      if (!found) throw new Error("No end-panel edge");
      return found;
    };
    const width = () => Number(edge().getAttribute("aria-valuenow"));
    // Its 260 is drawn at an end panel's least, 320.
    expect(width()).toBe(320);
    await key("ArrowLeft", edge());
    expect(width()).toBe(336);
    await act(async () =>
      edge().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }),
      ),
    );
    expect(width()).toBe(400);
    await key("ArrowRight", edge());
    expect(width()).toBe(384);
    await act(async () => root.unmount());
    root = createRoot(container);
    await startShelves(bridge);
    expect(width()).toBe(384);
    await key("Home", edge());
    expect(width()).toBe(320);
    HTMLElement.prototype.setPointerCapture ??= () => {};
    await act(async () =>
      edge().dispatchEvent(
        new PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 500, bubbles: true }),
      ),
    );
    await act(async () =>
      edge().dispatchEvent(
        new PointerEvent("pointermove", { pointerId: 1, clientX: 450, bubbles: true }),
      ),
    );
    expect(width()).toBe(370);
    await act(async () =>
      edge().dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true })),
    );
    await act(async () => edge().dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(width()).toBe(320);
  });

  test("a sidebar's edge moves with the arrow keys, and the window keeps the width", async () => {
    const { bridge } = desktop([library("atlas", "Atlas")]);
    leftOpen("atlas");
    await startShelves(bridge);
    await press(button("Open Dune"));
    const edge = () => container.querySelector<HTMLElement>('[aria-label="Resize sidebar"]');
    expect(edge()?.getAttribute("aria-valuenow")).toBe("200");
    await key("ArrowRight", edge() ?? window);
    await key("ArrowRight", edge() ?? window);
    expect(edge()?.getAttribute("aria-valuenow")).toBe("232");

    await act(async () => root.unmount());
    root = createRoot(container);
    await startShelves(bridge);
    expect(edge()?.getAttribute("aria-valuenow")).toBe("232");
    // Home gives the view its own width back.
    await key("Home", edge() ?? window);
    expect(edge()?.getAttribute("aria-valuenow")).toBe("200");
  });
});

test("a window the person opens takes the keys from the field they were in, however they opened it", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas");
  await start(bridge);
  const note = () => windowOf("Atlas")?.querySelector("input") ?? null;
  const focusedIn = () =>
    document.activeElement?.closest('[role="dialog"]')?.getAttribute("aria-label");
  const typingInAtlas = async () => {
    await act(async () => note()?.focus());
    expect(focusedIn()).toBe("Atlas");
  };
  // Settings by its shortcut, pressed in the field.
  await typingInAtlas();
  await act(async () =>
    note()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true }),
    ),
  );
  expect(focusedIn()).toBe("Settings");
  // Settings from the mark's menu.
  await typingInAtlas();
  await menu();
  await press(container.querySelector<HTMLElement>('[role="menuitem"][aria-label="Settings"]'));
  expect(focusedIn()).toBe("Settings");
  // A quark's window from the mark's menu.
  await typingInAtlas();
  await menu();
  await press(labelled("Beacon"));
  expect(focusedIn()).toBe("Beacon");
});

test("the focus goes with the window: after Minimize and Close the window then in front takes it, and one back from the tray does", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas", "beacon");
  await start(bridge);
  const front = () =>
    container
      .querySelector<HTMLElement>('[role="dialog"][aria-current="true"]')
      ?.getAttribute("aria-label");
  const focusIn = () =>
    (document.activeElement as HTMLElement | null)
      ?.closest('[role="dialog"]')
      ?.getAttribute("aria-label");
  const first = front();
  const other = first === "Atlas" ? "Beacon" : "Atlas";
  await press(labelled(`Minimize ${first}`));
  expect(front()).toBe(other);
  expect(focusIn()).toBe(other);
  await press(
    [
      ...container.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Minimized windows"] button',
      ),
    ].find((chip) => chip.textContent === first) ?? null,
  );
  expect(focusIn()).toBe(first);
  await press(
    windowOf(first ?? "")?.querySelector<HTMLElement>(`button[aria-label="Close ${first}"]`) ??
      null,
  );
  expect(focusIn()).toBe(other);
});

test("a layout picked in the search box leaves the focus in the window in front", async () => {
  const { bridge } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  leftOpen("atlas", "beacon");
  await start(bridge);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
  });
  const field = document.querySelector<HTMLInputElement>('[role="combobox"]');
  if (!field) throw new Error("No search box");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "Arrange windows: Two columns",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.includes("Arrange windows: Two columns"),
  );
  await press(option ?? null);
  const front = container.querySelector('[role="dialog"][aria-current="true"]');
  expect(front).not.toBeNull();
  expect(front?.contains(document.activeElement)).toBe(true);
});

test("a closed window's name is forgotten: opened again at the same place, it has its quark's name until the view names it", async () => {
  let naming = true;
  function Naming({ name }: { name: string | undefined }) {
    useWindowName(name ? `At ${name}` : undefined);
    return <output>{name}</output>;
  }
  /** Names its window the first time only; then names nothing, nor clears it. */
  function NamedOnce({ params }: PlaceProps<typeof views, "place">) {
    return naming ? <Naming name={params.name} /> : <output>{params.name}</output>;
  }
  const namingUi: QuarkUiModule = {
    default: defineUi({ views, components: { place: NamedOnce } }),
  };
  const { bridge, ask } = desktop([quark("atlas", "Atlas")]);
  await act(async () =>
    root.render(<MatterApp bridge={bridge} loadQuark={async () => namingUi} />),
  );
  await ask({ action: "open", quark: "atlas", view: "place", params: { name: "north" } });
  expect((await listed(ask)).map((window) => window.title)).toEqual(["Atlas · At north"]);
  await press(labelled("Close Atlas · At north"));
  naming = false;
  await ask({ action: "open", quark: "atlas", view: "place", params: { name: "north" } });
  expect((await listed(ask)).map((window) => window.title)).toEqual(["Atlas"]);
});

test("the window area is saved once it has rested 300 ms, so changes close together write once", async () => {
  const writes: string[] = [];
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem(key: string, value: string) {
      if (key.includes("window-area")) writes.push(value);
      records.set(key, value);
    },
  };
  saveArea(started([quarkWindow("atlas"), quarkWindow("beacon")]), storage);
  vi.stubGlobal("localStorage", storage);
  const { bridge } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
  await start(bridge);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => vi.advanceTimersByTime(1_000));
    writes.length = 0;
    await press(labelled("Minimize Atlas"));
    await act(async () => vi.advanceTimersByTime(100));
    await press(labelled("Minimize Beacon"));
    await act(async () => vi.advanceTimersByTime(299));
    expect(writes).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(1));
    expect(writes).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

describe("Focus ends with its window", () => {
  const place = (title: string) => {
    const style = windowOf(title)?.style;
    return style && [style.left, style.top, style.width, style.height].join(" ");
  };

  test("an agent closing the focused window leaves the rest placed as a close out of Focus does", async () => {
    const { bridge, ask } = desktop([quark("atlas", "Atlas"), quark("beacon", "Beacon")]);
    leftOpen("atlas", "beacon");
    await start(bridge);
    // Where Beacon goes as Atlas closes out of Focus.
    await ask({ action: "close", id: "quark:atlas" });
    const unfocused = place("Beacon");
    await ask({ action: "open", quark: "atlas" });
    await press(labelled("Focus Atlas"));
    await ask({ action: "close", id: "quark:atlas" });
    expect(labelled("Restore Beacon")).toBeNull();
    expect(place("Beacon")).toBe(unfocused);
  });

  test("the focused window's quark going leaves the rest placed as they are without it", async () => {
    const atlas = quark("atlas", "Atlas");
    const beacon = quark("beacon", "Beacon");
    const { bridge, setQuarks } = desktop([atlas, beacon]);
    leftOpen("atlas", "beacon");
    await start(bridge);
    // Where Beacon goes while Atlas's quark is gone, out of Focus.
    await setQuarks([beacon]);
    const alone = place("Beacon");
    await setQuarks([atlas, beacon]);
    await press(labelled("Focus Atlas"));
    await setQuarks([beacon]);
    expect(labelled("Restore Beacon")).toBeNull();
    expect(place("Beacon")).toBe(alone);
  });
});

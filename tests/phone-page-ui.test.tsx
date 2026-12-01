// @vitest-environment jsdom
// Matter's page on a phone: no computer of its own, a scripted native half
// (`phone-fixture.ts`), each computer reached by its ticket on a served door.
// It waits on events alone: what the registry or the page says next.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { AwayWindow } from "../src/renderer/AwayWindow.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { pageStorageOf } from "../src/renderer/phone-kept.ts";
import { ConnectionsPage } from "../src/renderer/settings/connections/ConnectionsPage.tsx";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, deviceAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import {
  conversationOpensAtom,
  openSettingsAtom,
  SHOWN_NOW,
  settingsChosenAtom,
  settingsComputerAtom,
  settingsTargetAtom,
} from "../src/renderer/shell/settings.ts";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { EMPTY_AREA, opened, started } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { reached } from "./computer-facts.ts";
import { cardNames, lineOf, pressConnect } from "./connections-page.tsx";
import { oneScreen } from "./one-screen.ts";
import { answering, computerNamed, pageStorage, refusing, scriptedPhone } from "./phone-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** Settings → Connections at no computer: the phone's roster alone. */
const NO_COMPUTER = { computer: null, devices: undefined, away: null } as const;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);

let container: HTMLDivElement;
let root: Root;
/** A read of a computer's own globals, which a phone's page never makes. */
const readGlobal = (name: string) => () => {
  throw new Error(`window.${name} was read`);
};
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  for (const name of ["matter", "matterAgent"])
    Object.defineProperty(window, name, { configurable: true, get: readGlobal(name) });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const name of ["matter", "matterAgent"]) Reflect.deleteProperty(window, name);
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}: ${document.body.textContent}`);
    found.click();
  });

test("with no computer, the page opens no socket of its own and draws its frame at once, Matter's conversation saying none is connected", async () => {
  const sockets = vi.fn();
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor() {
        sockets();
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  const device = phoneDevice(scriptedPhone().bridge, pageStorage());
  await act(async () => root.render(<MatterApp device={device} />));
  await act(async () => {});
  expect(container.textContent).not.toContain("Starting Matter");
  expect(
    container.querySelector('button[aria-haspopup="menu"][aria-label^="Matter"]'),
  ).not.toBeNull();
  // No first open on a phone: its first open is its app's pairing screen.
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "No computer is connected.",
  );
  expect(sockets).not.toHaveBeenCalled();
});

test("Settings → Connections on a phone: its roster with where each stands, no row of its own; Add opens the app's pairing screen with every computer away, and Remove asks", async () => {
  const phone = scriptedPhone([refusing(STUDIO, "COMPUTER_UNPAIRED"), answering(MINI)]);
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        starting={[
          [
            factsAtom,
            reached({
              [STUDIO.id]: { kind: "unpaired" },
              [MINI.id]: { kind: "unreachable" },
            }),
          ],
        ]}
      >
        <ConnectionsPage
          roster={device.computers}
          at={NO_COMPUTER}
          openExternal={() => {}}
          onAsk={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(cardNames()).toEqual(["studio", "mini"]);
  expect([lineOf("studio"), lineOf("mini")]).toEqual([
    "No longer lets this phone in. Pair it again with a new code from its Settings → Connections.",
    "Not reachable. Check Matter on mini and Tailscale on both.",
  ]);
  expect(button("Rename")).toBeUndefined();
  await press("Add a computer");
  // Unpaired there, it reads Connect, which pairs again.
  await pressConnect("studio");
  expect(phone.asked.pairs).toBe(2);
  // Remove is in the row's More, under its divider.
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="More for mini"]')?.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>(".matter-action")]
      .find((each) => each.textContent === "Remove")
      ?.click(),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "mini's windows close. Pairing mini again needs a new code from mini.",
  );
  await act(async () =>
    document.querySelector<HTMLElement>('[role="dialog"] .matter-confirm-action')?.click(),
  );
  expect(phone.asked.removed).toEqual([MINI.id]);
});

/** A quark of a computer's, with a window that reads only its own computer. */
const chess = (on: string): QuarkDescriptor => ({
  manifest: {
    id: "chess",
    title: "Chess",
    version: "1.0.0",
    kit: "2026.11.30.05",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    icon: "icon.svg",
    description: "Chess for tests.",
    operations: [],
  },
  installation: `chess-${on}`,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: `/${on}/chess` },
  rendererUrl: `/quarks/chess/${on}/ui.js`,
});

/** A computer the page holds, whose person is `name`. */
const held = (computer: typeof STUDIO, name: string): Connection => {
  const matter = desktopBridge({
    computer: { id: computer.id, name: computer.name, icon: "desktop" },
    person: { snapshot: { name } },
  });
  return {
    computer: matter.computer,
    matter,
    agent: undefined,
    base: `/computers/${computer.id}`,
    state: { kind: "live" },
  };
};

test("on a phone, Search opens the second computer's copy of a quark that lists nothing of another's, the first computer away", async () => {
  saveArea(started([quarkWindow("chess", 1, STUDIO.id)]));
  const phone = scriptedPhone([refusing(STUDIO, "COMPUTER_UNREACHABLE"), answering(MINI)]);
  const at = (computer: typeof STUDIO, state: Connection["state"]): Connection => {
    const matter = desktopBridge({
      computer: { id: computer.id, name: computer.name, icon: "server" },
      state: async () => ({
        quarks: [chess(computer.name)],
        permissions: { installations: {}, seeWindows: true },
        hostStatus: "ready",
      }),
    });
    return { ...held(computer, "Ada"), computer: matter.computer, matter, state };
  };
  await act(async () =>
    root.render(
      <MatterApp
        device={phoneDevice(phone.bridge, pageStorage())}
        held={connections(null, [at(STUDIO, { kind: "away" }), at(MINI, { kind: "live" })])}
        loadQuark={async () => ({ default: oneScreen({ View: () => <p>A board</p> }) })}
      />,
    ),
  );
  await act(async () => {});
  const windows = () =>
    [...container.querySelectorAll('[role="dialog"][aria-label^="Chess"]')].map((each) =>
      each.getAttribute("aria-label"),
    );
  expect(windows()).toEqual(["Chess · studio"]);
  await act(async () =>
    container
      .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]')
      ?.click(),
  );
  await act(async () =>
    document.querySelector<HTMLElement>('button[role="menuitem"][aria-label="Search"]')?.click(),
  );
  const row = [...document.querySelectorAll<HTMLElement>('.palette [role="option"]')].find(
    (each) => each.textContent === "Chessmini",
  );
  // Its computer's icon stands before its name.
  expect(row?.querySelectorAll(".palette-detail svg")).toHaveLength(1);
  await act(async () => row?.click());
  await act(async () => {});
  expect(windows()).toEqual(["Chess · studio", "Chess 2 · mini"]);
});

test.each([
  ["one computer", [STUDIO], "Chess"],
  ["two computers", [STUDIO, MINI], "Chess · studio"],
] as const)(
  "on a phone of %s, a quark only the first has names its computer only while there is another",
  async (_of, roster, title) => {
    saveArea(started([quarkWindow("chess", 1, STUDIO.id)]));
    const phone = scriptedPhone(roster.map((each) => answering(each)));
    const having = (computer: typeof STUDIO): Connection => {
      const at = held(computer, "Ada");
      const matter = {
        ...at.matter,
        state: async () => ({
          quarks: computer === STUDIO ? [chess("studio")] : [],
          permissions: { installations: {}, seeWindows: true },
          hostStatus: "ready" as const,
        }),
      };
      return { ...at, matter };
    };
    await act(async () =>
      root.render(
        <MatterApp
          device={phoneDevice(phone.bridge, pageStorage())}
          held={connections(
            null,
            roster.map((each) => having(each)),
          )}
          loadQuark={async () => ({ default: oneScreen({ View: () => <p>A board</p> }) })}
        />,
      ),
    );
    await act(async () => {});
    expect(
      container.querySelector('[role="dialog"][aria-label^="Chess"]')?.getAttribute("aria-label"),
    ).toBe(title);
  },
);

test("Settings on a phone names the computer its pages are of, changed at its top, and says what only that computer's own window does", async () => {
  saveArea(opened(EMPTY_AREA, "settings"));
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  await act(async () =>
    root.render(
      <MatterApp
        device={phoneDevice(phone.bridge, pageStorage())}
        held={connections(null, [held(STUDIO, "Ada"), held(MINI, "Grace")])}
      />,
    ),
  );
  await act(async () => {});
  const name = () => container.querySelector<HTMLInputElement>('input[autocomplete="given-name"]');
  expect(container.querySelector('[aria-label="Computer: studio"]')).not.toBeNull();
  expect(name()?.value).toBe("Ada");
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Computer: studio"]')?.click(),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((each) => each.textContent?.startsWith("mini"))
      ?.click(),
  );
  expect(container.querySelector('[aria-label="Computer: mini"]')).not.toBeNull();
  expect(name()?.value).toBe("Grace");
  // Dictation is a computer's own window's: a phone doesn't list it.
  expect(button("Dictation")).toBeUndefined();
  expect(button("Connections")).toBeDefined();
  // Connections is the phone's, with the computer's parts: it names that computer.
  await press("Connections");
  expect(container.querySelector('[aria-label="Computer: mini"]')).not.toBeNull();
  // Appearance is the phone's own: no computer is named over it.
  await press("Appearance");
  expect(container.querySelector('[aria-label^="Computer:"]')).toBeNull();
  // Replay of the first open is a computer's, and a phone has none.
  expect(button("Replay")).toBeUndefined();
});

test("Settings starts at the computer of the window in front, else the one last chosen", () => {
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phoneDevice(scriptedPhone().bridge, pageStorage())],
      [connectionsAtom, connections(null, [held(STUDIO, "Ada"), held(MINI, "Grace")])],
    ],
  });
  onTestFinished(registry.mount(settingsComputerAtom));
  expect(registry.get(settingsComputerAtom)).toBe(STUDIO.id);
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, MINI.id)]));
  registry.set(openSettingsAtom, { target: { page: "you" }, on: SHOWN_NOW });
  expect(registry.get(settingsComputerAtom)).toBe(MINI.id);
  // Opened again over Settings itself, it stays where it was.
  registry.set(openSettingsAtom, { target: { page: "general" }, on: SHOWN_NOW });
  expect(registry.get(settingsComputerAtom)).toBe(MINI.id);
  // Over a window of a computer that is away, the last choice stays.
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, computerNamed("attic", 7).id)]));
  registry.set(openSettingsAtom, { target: { page: "you" }, on: SHOWN_NOW });
  expect(registry.get(settingsChosenAtom)).toBe(MINI.id);
});

test("Settings and Matter's conversation asked on a computer open on it, whatever window is in front; asked with nothing in hand, Settings takes the front window and conversation keeps its computer", () => {
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, phoneDevice(scriptedPhone().bridge, pageStorage())],
      [connectionsAtom, connections(null, [held(STUDIO, "Ada"), held(MINI, "Grace")])],
    ],
  });
  onTestFinished(registry.mount(settingsComputerAtom));
  // Mini's board in front, the same quark ID as Studio's: asked on Studio, Studio's.
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, MINI.id)]));
  registry.set(openSettingsAtom, { target: { quark: "board" }, on: { computer: STUDIO.id } });
  expect(registry.get(settingsComputerAtom)).toBe(STUDIO.id);
  expect(registry.get(settingsTargetAtom)).toEqual({ quark: "board" });
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, MINI.id)]));
  registry.set(conversationOpensAtom, { computer: STUDIO.id });
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
  // With nothing in hand: on a phone, conversation ignores the window in front and opens on the first; Settings still takes the front window.
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, MINI.id)]));
  registry.set(conversationOpensAtom, SHOWN_NOW);
  expect(registry.get(windowAreaAtom).computers.conversation).toBe(STUDIO.id);
  registry.set(windowAreaAtom, started([quarkWindow("board", 1, MINI.id)]));
  registry.set(openSettingsAtom, { target: { page: "you" }, on: SHOWN_NOW });
  expect(registry.get(settingsComputerAtom)).toBe(MINI.id);
});

test("a phone whose web view gives no storage starts all the same, holding what it can't keep, and says so once", async () => {
  const own = Object.getOwnPropertyDescriptor(window, "localStorage");
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get: () => {
      throw new Error("The operation is insecure.");
    },
  });
  onTestFinished(() => {
    if (own) Object.defineProperty(window, "localStorage", own);
    else Reflect.deleteProperty(window, "localStorage");
  });
  const { storage, unkept } = pageStorageOf(window);
  expect(unkept).toMatchObject({ code: "PHONE_STORAGE_UNAVAILABLE" });
  // Every reader of the page's storage goes on with the one held in memory.
  expect(window.localStorage).toBe(storage);
  saveArea(opened(EMPTY_AREA, "settings"));
  const phone = scriptedPhone([answering(STUDIO)]);
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, storage, unkept)} />),
  );
  await act(async () => {});
  expect(document.body.textContent).toContain(
    "This phone can't keep Matter's windows, drafts or look",
  );
  await press("Connections");
  expect(container.textContent).toContain("studioConnecting");
  await press("Add a computer");
  expect(phone.asked.pairs).toBe(1);
});

test("a phone's page storage that takes nothing it is given is held in memory too", () => {
  const page = { localStorage: pageStorage({}, { write: true }) as unknown as Storage };
  const { storage, unkept } = pageStorageOf(page);
  expect(unkept).not.toBeNull();
  storage.setItem("kept", "yes");
  expect(page.localStorage.getItem("kept")).toBe("yes");
});

test("Connections on a phone whose roster can't be read says why, and still opens the pairing screen; a window of a computer says it too", async () => {
  const phone = scriptedPhone([answering(STUDIO)]);
  phone.unreadable("COMPUTERS_UNREADABLE");
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms device={device}>
        <ConnectionsPage
          roster={device.computers}
          at={NO_COMPUTER}
          openExternal={() => {}}
          onAsk={() => {}}
        />
        <AwayWindow computer={STUDIO.id} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(container.textContent).toContain("This phone can't read the computers it reaches.");
  expect(container.querySelectorAll('[class*="list-state"], .matter-list-state').length).toBe(1);
  await press("Add a computer");
  expect(phone.asked.pairs).toBe(1);
});

test("on a phone, each state a computer can be in says what this phone can do about it", async () => {
  const another = computerNamed("cellar", 6);
  const old = computerNamed("tower", 3);
  const phone = scriptedPhone([answering(another), answering(old), answering(MINI)]);
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        starting={[
          [
            factsAtom,
            reached({
              [another.id]: { kind: "another" },
              [old.id]: { kind: "outdated" },
              [MINI.id]: { kind: "unreachable" },
            }),
          ],
        ]}
      >
        <ConnectionsPage
          roster={device.computers}
          at={NO_COMPUTER}
          openExternal={() => {}}
          onAsk={() => {}}
        />
        <AwayWindow computer={another.id} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(cardNames()).toEqual(["cellar", "tower", "mini"]);
  expect([lineOf("cellar"), lineOf("tower"), lineOf("mini")]).toEqual([
    "Another computer answers there. Remove it here, then pair it again with a new code from it.",
    "Needs an update. Update Matter on tower.",
    // Its reach tries it again by itself: Try now where a try is offered, not Pair again.
    "Not reachable. Check Matter on mini and Tailscale on both.",
  ]);
  expect(container.textContent).toContain(
    "Another computer answers where cellar did.Remove it here, then pair it again with a new code from it.",
  );
  expect(container.textContent).not.toContain("here, so both");
});

test("on a phone, home says a computer that is away with Try now, which asks its ticket at once and says it connects", async () => {
  // A phone upright, whose menu is home; its reach waits only as the test says.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const size = { width: window.innerWidth, height: window.innerHeight };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 780 });
  onTestFinished(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: size.width });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: size.height });
  });
  // Asleep at first; then its ticket is on its way.
  let tickets = 0;
  const phone = scriptedPhone([
    {
      computer: STUDIO,
      ticket: () => {
        tickets += 1;
        return tickets === 1
          ? Promise.reject({ code: "COMPUTER_UNREACHABLE", computer: STUDIO.id })
          : new Promise(() => {});
      },
    },
  ]);
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  /** Lets what the page was told settle, until `holds`. */
  const settled = async (holds: () => boolean) => {
    for (let turns = 0; turns < 50 && !holds(); turns++) await act(async () => {});
    return holds();
  };
  const tryNow = () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Try studio now"]');
  if (!document.querySelector(".nucleus-panel[data-fills]"))
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="Matter"]')
        ?.click(),
    );
  expect(await settled(() => tryNow() !== null)).toBe(true);
  expect(document.querySelector(".nucleus-away")?.textContent).toBe(
    "studio isn't reachable. Check Matter there and Tailscale on both.Try now",
  );
  expect(tickets).toBe(1);
  await act(async () => tryNow()?.click());
  expect(await settled(() => tickets === 2)).toBe(true);
  expect(await settled(() => tryNow() === null)).toBe(true);
  expect(document.querySelector(".nucleus-away")?.textContent).toBe("Connecting to studio");
});

test("Matter's conversation never says no computer while the roster has one: the startup line before it is read, then that computer's line", async () => {
  let answer: (view: { ok: true; computers: (typeof STUDIO)[] }) => void = () => {};
  const phone = scriptedPhone([answering(STUDIO)]);
  phone.bridge.computers.snapshot = () => new Promise((resolve) => (answer = resolve));
  saveArea(opened(EMPTY_AREA, "conversation"));
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  const conversation = () => container.querySelector('[role="dialog"]')?.textContent ?? "";
  expect(conversation()).toContain("Starting Matter");
  await act(async () => answer({ ok: true, computers: [STUDIO] }));
  expect(conversation()).toContain("Connecting to studio");
  expect(conversation()).not.toContain("No computer is connected.");
});

test("Settings on a phone never says no computer while the roster has one: the startup line before it is read, then that computer's line", async () => {
  let answer: (view: { ok: true; computers: (typeof STUDIO)[] }) => void = () => {};
  const phone = scriptedPhone([answering(STUDIO)]);
  phone.bridge.computers.snapshot = () => new Promise((resolve) => (answer = resolve));
  saveArea(opened(EMPTY_AREA, "settings"));
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  const settings = () =>
    [...container.querySelectorAll('[role="dialog"]')].find(
      (each) => each.getAttribute("aria-label") === "Settings",
    )?.textContent ?? "";
  expect(settings()).toContain("Starting Matter");
  expect(settings()).not.toContain("No computer is connected.");
  await act(async () => answer({ ok: true, computers: [STUDIO] }));
  expect(settings()).toContain("Connecting to studio");
  expect(settings()).not.toContain("No computer is connected.");
});

test("Matter's conversation on a phone whose roster read is refused says why, never blank", async () => {
  const phone = scriptedPhone([answering(STUDIO)]);
  phone.unreadable("COMPUTERS_UNREADABLE");
  saveArea(opened(EMPTY_AREA, "conversation"));
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  await act(async () => {});
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "This phone can't read the computers it reaches.",
  );
});

test("with no computer at all, Connections on a phone says none yet, and the conversation that none is connected", async () => {
  const phone = scriptedPhone([]);
  const device = phoneDevice(phone.bridge, pageStorage());
  saveArea(opened(EMPTY_AREA, "conversation"));
  await act(async () => root.render(<MatterApp device={device} />));
  await act(async () => {});
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "No computer is connected.",
  );
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms device={device}>
        <ConnectionsPage
          roster={device.computers}
          at={NO_COMPUTER}
          openExternal={() => {}}
          onAsk={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(container.textContent).toContain("No computers yet.");
  expect(container.textContent).not.toContain("No other computers yet.");
});

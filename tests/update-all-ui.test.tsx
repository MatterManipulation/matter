// @vitest-environment jsdom
// Restart into a release ready here, with other computers added: one sheet
// says what will happen before anything does, lists each other computer
// ticked where a press would work there, sends the existing press to each
// ticked one alone, and restarts this computer last. A phone, which has no
// computer of its own, says on home each connected computer's ready update.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";
import type { PageBridge } from "../src/contract/channels.ts";
import type { PressFor, ReachedComputer } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { type Device, deviceOf } from "../src/renderer/bridges.ts";
import {
  type Connection,
  type Connections,
  connections,
  ownConnection,
} from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { type ComputerRecord, recordsAtom } from "../src/renderer/shell/computers.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { UpdateAllSheet } from "../src/renderer/UpdateAllSheet.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import type { DesktopBridge, InstalledQuarkSummary, QuarkReview } from "../src/sdk/desktop.ts";
import { INSTALLED, sessionOn, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const HERE = "2026.11.21.09";
const NEWER = "2026.11.22.10";
const computer = (n: number, name: string): ReachedComputer => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  name,
  origin: `https://${name}.example.ts.net:4000`,
});
const STUDIO = computer(4, "studio");
const MINI = computer(2, "mini");
const LAPTOP = computer(3, "laptop");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const press = (label: string) =>
  act(async () => {
    const button = [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (each) => each.textContent === label,
    );
    if (!button) throw new Error(`No ${label}`);
    button.click();
  });
const ready = (working: number): PressFor => ({
  kind: "press",
  from: HERE,
  press: { kind: "ready", working },
});

async function sheet({
  bridge = desktopBridge() as PageBridge,
  agent = agentBridge(),
  others = [] as Connection[],
  records = [] as ComputerRecord[],
} = {}) {
  const device = deviceOf(bridge, agent);
  let closed = false;
  function Sheet() {
    const [hidden, hide] = useState(false);
    return (
      <UpdateAllSheet
        device={device}
        initial="all"
        hidden={hidden}
        onClose={() => {
          closed = true;
        }}
        onHide={() => hide(true)}
        onStatus={() => {}}
        ask={() => {}}
      />
    );
  }
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        agent={agent}
        elsewhere={others}
        starting={[[recordsAtom, records]]}
      >
        <Sheet />
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
  });
  return () => closed;
}
const peers = [STUDIO, MINI, LAPTOP].map((computer) =>
  ownConnection(desktopBridge({ computer: { ...computer, icon: "desktop" } }), agentBridge()),
);
const box = (name: string) =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`);
const restart = () => {
  const actions: string[] = [];
  const bridge = desktopBridge() as PageBridge;
  bridge.updates.snapshot = async () => ({
    version: HERE,
    status: { kind: "upToDate" },
    ready: { version: NEWER, how: "restart" },
  });
  bridge.updates.applyReviewed = async (shown) => {
    actions.push(shown.version);
    return true;
  };
  bridge.computers.pressFor = async () => ready(0);
  bridge.computers.update = async (id, from, to) => {
    actions.push([id, from, to].join("/"));
    return { kind: "restarting" };
  };
  return { bridge, actions };
};

test("a review only offers eligible computers, takes exactly the selected versions, and waits for every answer before restarting here", async () => {
  const { bridge, actions } = restart();
  const read = Promise.withResolvers<PressFor>();
  bridge.computers.pressFor = async (id) =>
    id === MINI.id
      ? read.promise
      : id === LAPTOP.id
        ? { kind: "press", from: HERE, press: { kind: "newApp" } }
        : ready(0);
  await sheet({ bridge, others: peers });
  expect(dialog()?.textContent).not.toContain("Update everything");
  await act(async () => read.resolve(ready(0)));
  expect(box("Matter on studio")?.checked).toBe(true);
  expect(box("Matter on laptop")?.disabled).toBe(true);
  await act(async () => box("Matter on mini")?.click());
  expect(actions).toEqual([]);
  await press("Update 2");
  expect(actions).toEqual([[STUDIO.id, HERE, NEWER].join("/"), NEWER]);
});
test("a remote refusal leaves this computer running and says why", async () => {
  const { bridge, actions } = restart();
  bridge.computers.update = async () => ({ kind: "refused", version: HERE, why: "busy" });
  await sheet({ bridge, others: peers.slice(0, 1) });
  await press("Update everything");
  expect(actions).toEqual([]);
  expect(dialog()?.textContent).toContain("An agent program or a quark is installing");
});
test("only a press applies an update, and a changed release cannot restart", async () => {
  const { bridge, actions } = restart();
  const closed = await sheet({ bridge });
  await press("Later");
  expect(closed()).toBe(true);
  expect(actions).toEqual([]);
});
test("a failed provider update holds the restart and keeps the reason", async () => {
  const { bridge, actions } = restart();
  const agent = agentBridge({
    view: async () =>
      viewOf({
        engines: {
          ...viewOf().engines,
          codex: { ...INSTALLED, release: { latest: "2.0.0", by: "npm" } },
        },
      }),
    request: async (request) => {
      if (request.type === "update-engine") actions.push(request.program.latest);
      return { ok: false, problem: { message: "No space" } };
    },
  });
  await sheet({ bridge, agent });
  await press("Update everything");
  expect(actions).toEqual(["2.0.0"]);
  expect(dialog()?.textContent).toContain("No space");
});
test.each(["always", "clean", "ask"] as const)(
  "a restart explains %s and proceeds through a pending approval",
  async (resume) => {
    const { bridge, actions } = restart();
    bridge.agentPreferences.snapshot = { ok: true, preferences: { resume } };
    const agent = agentBridge({
      view: async () =>
        viewOf({ session: sessionOn("codex", { activity: { state: "approval", since: 1 } }) }),
    });
    await sheet({ bridge, agent });
    expect(dialog()?.textContent).not.toContain("Wait for agents");
    expect(dialog()?.textContent).toContain(
      "1 agent will be interrupted. Running commands will stop.",
    );
    expect(dialog()?.textContent).toContain(
      resume === "ask" ? "choose Continue" : "continue automatically",
    );
    await press("Update everything");
    expect(actions).toEqual([NEWER]);
  },
);

function offerQuarks(bridge: PageBridge) {
  const git = (commit: string) =>
    ({
      kind: "git",
      url: "git@bitbucket.org:team/quarks.git",
      ref: "main",
      path: "x",
      commit,
      tree: "c".repeat(40),
    }) as const;
  const quark = (id: string, title: string): InstalledQuarkSummary => ({
    id,
    installation: `installation-${id}`,
    title,
    version: "1.0.0",
    summary: `${title} does things.`,
    enabled: true,
    revision: "a".repeat(64),
    source: git("0".repeat(40)),
    update: { commit: "1".repeat(40) },
  });
  const review = (id: string, title: string): QuarkReview => ({
    id: `review-${id}`,
    kind: "update",
    folder: `/tmp/copy-${id}`,
    quark: { id, title, version: "2.0.0", summary: "" },
    source: git("1".repeat(40)),
    permissions: [],
    current: { version: "1.0.0", source: git("0".repeat(40)) },
    changes: {
      version: { from: "1.0.0", to: "2.0.0" },
      permissionsAdded: [],
      permissionsRemoved: [],
    },
  });
  const reviews: Record<string, QuarkReview> = {
    notes: review("notes", "Notes"),
    code: review("code", "Code"),
  };

  bridge.quarks.snapshot = async () => ({
    installed: [quark("notes", "Notes"), quark("code", "Code")],
    building: [],
    failed: [],
  });
  bridge.quarks.prepareUpdate = async (id) => ({ ok: true, review: reviews[id] as QuarkReview });
  return { quark, review };
}
test("bulk quark updates submit only the ticked review IDs and discard unticked ones", async () => {
  const accepted: string[][] = [];
  const discarded: string[] = [];

  const bridge = desktopBridge() as PageBridge;
  offerQuarks(bridge);
  bridge.quarks.applyUpdates = async (ids) => {
    accepted.push(ids);
    return [null];
  };
  bridge.quarks.discard = async (id) => {
    discarded.push(id);
  };
  await sheet({ bridge });
  const codeBox = [...document.body.querySelectorAll<HTMLLabelElement>("label")]
    .find((each) => each.textContent?.includes("Code"))
    ?.querySelector("input");
  expect(codeBox).toBeTruthy();
  await act(async () => codeBox?.click());
  await press("Update 1");
  expect(accepted).toEqual([["review-notes"]]);
  expect(discarded).toEqual(["review-code"]);
});

/** Six quarks with updates, each review answering only as `answer` says;
 * `asked` and `discarded` in the order the sheet did them. */
function slowReviews(bridge: PageBridge) {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const { quark, review } = offerQuarks(bridge);
  const gates = new Map(
    ids.map((id) => [
      id,
      Promise.withResolvers<Awaited<ReturnType<typeof bridge.quarks.prepareUpdate>>>(),
    ]),
  );
  const asked: string[] = [];
  const discarded: string[] = [];
  bridge.quarks.snapshot = async () => ({
    installed: ids.map((id) => quark(id, `Quark ${id}`)),
    building: [],
    failed: [],
  });
  bridge.quarks.prepareUpdate = (id) => {
    asked.push(id);
    return (gates.get(id) as NonNullable<ReturnType<typeof gates.get>>).promise;
  };
  bridge.quarks.discard = async (id) => {
    discarded.push(id);
  };
  const answer = (id: string, problem?: string) =>
    act(async () => {
      gates
        .get(id)
        ?.resolve(
          problem
            ? { ok: false, problem: { message: problem } }
            : { ok: true, review: review(id, `Quark ${id}`) },
        );
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  return { asked, discarded, answer };
}
test("reviews are prepared a few at once, another as each ends", async () => {
  const bridge = desktopBridge() as PageBridge;
  const { asked, answer } = slowReviews(bridge);
  await sheet({ bridge });
  expect(asked).toEqual(["a", "b", "c", "d"]);
  await answer("c");
  expect(asked).toEqual(["a", "b", "c", "d", "e"]);
});
test("reviews and problems are listed in the quarks' order, whichever is prepared first", async () => {
  const bridge = desktopBridge() as PageBridge;
  const { answer } = slowReviews(bridge);
  await sheet({ bridge });
  await answer("d", "No answer");
  await answer("b", "Not found");
  for (const id of ["c", "a", "f", "e"]) await answer(id);
  expect(
    [...(dialog()?.querySelectorAll("li label") ?? [])].map((each) => each.textContent),
  ).toEqual(["Quark a", "Quark c", "Quark e", "Quark f"]);
  expect(
    [...(dialog()?.querySelectorAll('[role="alert"]') ?? [])].map((each) => each.textContent),
  ).toEqual(["Quark b · Not found", "Quark d · No answer"]);
});
test("closing the sheet while reviews are prepared starts no more and discards each that still comes", async () => {
  const bridge = desktopBridge() as PageBridge;
  const { asked, discarded, answer } = slowReviews(bridge);
  await sheet({ bridge });
  await answer("a");
  await act(async () => root.render(null));
  for (const id of ["b", "c", "d", "e"]) await answer(id);
  expect(asked).toEqual(["a", "b", "c", "d", "e"]);
  expect(new Set(discarded)).toEqual(new Set(asked.map((id) => `review-${id}`)));
});

test("a quark-only review counts just the agents in selected quarks", async () => {
  const bridge = desktopBridge() as PageBridge;
  offerQuarks(bridge);
  const agent = agentBridge({
    view: async () =>
      viewOf({ session: sessionOn("codex", { activity: { state: "working", since: 1 } }) }),
    quarkActivity: {
      snapshot: async () => [
        {
          owner: {
            kind: "quark",
            installation: "installation-code",
            key: "fix",
            record: "code-one",
          },
          quark: { id: "code", title: "Code" },
          name: "Fix navigation",
          place: "Code",
          engine: "codex",
          activity: { state: "working", since: 1 },
        },
      ],
      subscribe: () => () => {},
    },
  });
  await sheet({ bridge, agent });
  expect(dialog()?.textContent).toContain("1 agent will be interrupted");
  await act(async () => box("Code on computer")?.click());
  expect(dialog()?.textContent).not.toContain("interrupted");
});

test("updates run in parallel across computers and independent managers while serializing same-manager CLIs", async () => {
  const local = desktopBridge() as PageBridge;
  const peer = desktopBridge({ computer: { ...STUDIO, icon: "desktop" } }) as PageBridge;
  for (const computer of [local, peer]) {
    computer.updates.snapshot = async () => ({ version: HERE, status: { kind: "upToDate" } });
  }
  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<{ ok: true }>>>();
  const makeAgent = (prefix: string, engines: ReturnType<typeof viewOf>["engines"]) =>
    agentBridge({
      view: async () => viewOf({ engines }),
      request: async (request) => {
        if (request.type !== "update-engine") return { ok: true };
        const key = `${prefix}:${request.engine}`;
        started.push(key);
        const gate = Promise.withResolvers<{ ok: true }>();
        gates.set(key, gate);
        return gate.promise;
      },
    });
  const localAgent = makeAgent("mac", {
    ...viewOf().engines,
    claude: { ...INSTALLED, release: { latest: "2.0.0", by: "native" } },
    codex: { ...INSTALLED, release: { latest: "2.0.0", by: "brew" } },
  });
  const peerAgent = makeAgent("spark", {
    ...viewOf().engines,
    claude: { ...INSTALLED, release: { latest: "2.0.0", by: "native" } },
    codex: { ...INSTALLED, release: { latest: "2.0.0", by: "npm" } },
    pi: { ...INSTALLED, release: { latest: "2.0.0", by: "npm" } },
  });

  await sheet({
    bridge: local,
    agent: localAgent,
    others: [ownConnection(peer, peerAgent)],
  });
  await press("Update everything");

  // Mac native + Mac brew + Spark native + Spark first npm all start immediately;
  // Spark's second npm CLI waits behind its first npm CLI.
  expect(new Set(started)).toEqual(
    new Set(["mac:claude", "mac:codex", "spark:claude", "spark:codex"]),
  );
  expect(dialog()?.textContent).not.toContain("Stop after current update");
  expect(dialog()?.textContent).toContain("Hide");

  await act(async () => gates.get("spark:codex")?.resolve({ ok: true }));
  expect(started).toContain("spark:pi");

  await act(async () => {
    for (const [key, gate] of gates) {
      if (key !== "spark:codex") gate.resolve({ ok: true });
    }
  });
  expect(dialog()?.textContent).toContain("Close");
});
test("checking live computers on the same release needs one call each and no restart probes", async () => {
  const { bridge } = restart();
  const calls: string[] = [];
  const checked = Promise.withResolvers<void>();
  bridge.computers.pressFor = async () => {
    calls.push("probe");
    return ready(0);
  };
  const peer = desktopBridge({ computer: { ...STUDIO, icon: "desktop" } }) as PageBridge;
  for (const computer of [bridge, peer]) {
    computer.updates.snapshot = async () => ({ version: HERE, status: { kind: "upToDate" } });
    computer.updates.check = async () => {
      calls.push(computer.computer.id);
      await checked.promise;
      return {
        matter: await computer.updates.snapshot(),
        quarks: await computer.quarks.snapshot(),
        agent: null,
      };
    };
  }
  await sheet({ bridge, others: [ownConnection(peer, agentBridge())] });
  expect(calls).toEqual([]);
  await press("Check again");
  expect(calls).toEqual([bridge.computer.id, STUDIO.id]);
  await act(async () => checked.resolve());
  expect(calls).toHaveLength(2);
  expect(dialog()?.textContent).toContain("Up to date");
});
test.each([null, "Build failed"])(
  "programs and quarks run in parallel and only successful updates allow a restart (%s)",
  async (error) => {
    const { bridge, actions } = restart();
    offerQuarks(bridge);
    const engineGate = Promise.withResolvers<{ ok: true }>();
    const agent = agentBridge({
      view: async () =>
        viewOf({
          engines: {
            ...viewOf().engines,
            codex: { ...INSTALLED, release: { latest: "2.0.0", by: "npm" } },
          },
        }),
      request: async (request) => {
        actions.push(request.type);
        return engineGate.promise;
      },
    });
    const builds = Promise.withResolvers<(string | null)[]>();
    bridge.quarks.applyUpdates = async (ids) => {
      actions.push(...ids);
      return builds.promise;
    };
    await sheet({ bridge, agent });
    await press("Update everything");
    expect(new Set(actions)).toEqual(new Set(["update-engine", "review-notes", "review-code"]));
    await act(async () => {
      engineGate.resolve({ ok: true });
      builds.resolve([null, error]);
    });
    if (error) {
      expect(dialog()?.textContent).toContain(error);
      expect(actions).toHaveLength(3);
    } else expect(actions.at(-1)).toBe(NEWER);
  },
);

test("an older computer starts unticked and warns before an immediate restart", async () => {
  const { bridge, actions } = restart();
  bridge.computers.update = async (id) => {
    actions.push(id);
    return { kind: "restarting" };
  };
  await sheet({
    bridge,
    records: [
      {
        computer: STUDIO,
        behind: {
          older: "there",
          here: HERE,
          there: "2026.11.20.01",
          press: { kind: "ready", working: 1 },
        },
      },
    ],
  });
  const boxThere = box("Matter on studio");
  expect(boxThere?.checked).toBe(false);
  await act(async () => boxThere?.click());
  expect(dialog()?.textContent).not.toContain("Wait for agents");
  expect(dialog()?.textContent).toContain("Restarts immediately");
  await press("Update everything");
  expect(actions).toEqual([STUDIO.id, NEWER]);
});
test("a successful update hidden during a build closes its review", async () => {
  const bridge = desktopBridge() as PageBridge;
  offerQuarks(bridge);
  const builds = Promise.withResolvers<(string | null)[]>();
  bridge.quarks.applyUpdates = async () => builds.promise;
  const closed = await sheet({ bridge });
  await press("Update everything");
  await press("Hide");
  expect(dialog()).toBeNull();
  expect(closed()).toBe(false);
  await act(async () => builds.resolve([null, null]));
  expect(closed()).toBe(true);
});

/** A computer's Matter on `version`, with `ready` ready to restart into, or nothing. */
const matterOn = (id: string, name: string, version: string, ready?: string) =>
  desktopBridge({
    computer: { id, name, icon: "desktop" },
    updates: {
      ...desktopBridge().updates,
      snapshot: async () => ({
        version,
        status: { kind: "upToDate" },
        ...(ready ? { ready: { version: ready, how: "restart" as const } } : {}),
      }),
    },
  });
const heldOf = (matter: DesktopBridge, away = false): Connection => ({
  computer: matter.computer,
  matter,
  agent: agentBridge(),
  base: `/computers/${matter.computer.id}`,
  state: { kind: away ? "away" : "live" },
});
/** The menu's item of this name. */
const menuItem = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')].find(
    (item) => item.getAttribute("aria-label") === name,
  );
/** Lets the page settle under `act` until `done` holds: Settings loads its pages lazily. */
async function settleUntil(done: () => boolean) {
  for (let tries = 0; tries < 100 && !done(); tries++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
}
async function page(device: Device, held: Connections) {
  await act(async () =>
    root.render(
      <ShellAtoms device={device} held={held} starting={[[windowAreaAtom, started([])]]}>
        <MatterWorkspace device={device} />
      </ShellAtoms>,
    ),
  );
  for (let i = 0; i < 10; i++) await act(async () => {});
}
/** The page at a phone's width, as long as the test. */
function phoneWidth() {
  const width = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  onTestFinished(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  });
}

const IMAC = computer(5, "imac");

test("a phone's home counts its connected computers' ready updates on one line, and its review says where each one restarts", async () => {
  phoneWidth();
  layoutStubs();
  const later = "2026.11.24.12";
  const studio = matterOn(STUDIO.id, "studio", HERE, NEWER);
  const mini = matterOn(MINI.id, "mini", "2026.11.20.08");
  const laptop = matterOn(LAPTOP.id, "laptop", HERE, "2026.11.23.11");
  const imac = matterOn(IMAC.id, "imac", "2026.11.19.07", later);
  const device = phoneDevice(scriptedPhone().bridge, pageStorage());
  await page(
    device,
    connections(null, [heldOf(mini), heldOf(studio), heldOf(laptop, true), heldOf(imac)]),
  );
  // Home, the menu filling the page.
  expect(document.querySelector('[role="menu"][data-home]')).not.toBeNull();
  expect(menuItem("Review 2 updates")?.textContent).toBe("Review");

  await act(async () => menuItem("Review 2 updates")?.click());
  const says = "Restart it in Settings → About.";
  await settleUntil(() => document.body.textContent?.includes(says) ?? false);
  const shown = document.body.textContent ?? "";
  expect(shown.split(says)).toHaveLength(3);
  expect(shown).toContain(`Matter ${NEWER}`);
  expect(shown).toContain(`Matter ${later}`);

  // Open About goes to that computer's own, where Restart is.
  const about = [...document.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Open About on imac",
  );
  await act(async () => about?.click());
  await settleUntil(() => document.body.textContent?.includes("Version 2026.11.19.07") ?? false);
  const words = [...document.querySelectorAll("button")].map((button) => button.textContent);
  expect(words).toContain("Restart");
  expect(document.body.textContent).not.toContain(says);
});

test("Matter's window counts the ready updates on its bar for its one review", async () => {
  layoutStubs();
  const mac = matterOn("00000000-0000-4000-8000-000000000009", "mac", HERE, NEWER);
  const studio = matterOn(STUDIO.id, "studio", HERE, "2026.11.23.11");
  const agent = agentBridge();
  await page(deviceOf(mac, agent), connections(ownConnection(mac, agent), [heldOf(studio)]));
  // With nothing open the bar shows by itself.
  expect(
    document.querySelector('button[aria-haspopup="dialog"]')?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(menuItem("2 updates")?.textContent).toBe("2");
});

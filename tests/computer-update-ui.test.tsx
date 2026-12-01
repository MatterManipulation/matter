// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  type Behind,
  type Press,
  type ReachedComputer,
  type Standing,
  UPDATING_MS,
  type UpdateOutcome,
  updateAsk,
} from "../src/contract/computers.ts";
import { AwayWindow } from "../src/renderer/AwayWindow.tsx";
import { present } from "../src/renderer/computer-presentation.ts";
import {
  type ComputerFacts,
  factsAtom,
  type Pressed,
  reachersAtom,
} from "../src/renderer/shell/computers.ts";
import { ShellAtoms, shellValues } from "../src/renderer/shell/registry.tsx";
import { settingsTargetAtom } from "../src/renderer/shell/settings.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import {
  ALLOW,
  choose,
  connectionsPage,
  isConnected,
  lineOf,
  moreOf,
  REVOKE,
} from "./connections-page.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
const HERE = "2026.11.21.01";
const OLDER = "2026.11.19.03";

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
  vi.useRealTimers();
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });
const dialog = () => document.querySelector('[role="dialog"]');
/** What studio's card says under its name. */
const row = () => lineOf("studio");
/** What studio's "…" menu offers, opened: its actions, then Remove. */
const actions = async () =>
  // Whether studio may open this computer is beside the point here.
  (await moreOf("studio")).flat().filter((label) => label !== ALLOW && label !== REVOKE);
/** Chooses `label` in studio's "…" menu. */
const chooseFor = async (label: string) => {
  await moreOf("studio");
  await choose(label);
};

const olderThere = (press: Press, there: string | undefined = OLDER): Behind => ({
  older: "there",
  here: HERE,
  there,
  press,
});

/** Where Settings is, read from the page's own registry. */
let registry: AtomRegistry.AtomRegistry | undefined;
function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** Settings → Connections with studio on another release, as `behind` says,
 * and its window beside it. */
async function page(
  behind: Behind,
  computers: Partial<DesktopBridge["computers"]> = {},
  reaching: Standing = { kind: "outdated" },
) {
  // A page of its own each time: its atoms start as given.
  await act(async () => root.unmount());
  root = createRoot(container);
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ...computers,
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={
          [[factsAtom, { [STUDIO.id]: { reach: reaching, ...(behind ? { behind } : {}) } }]] as [
            Atom.Writable<unknown>,
            unknown,
          ][]
        }
      >
        <Registry />
        {connectionsPage(bridge)}
        <div className="away">
          <AwayWindow computer={STUDIO.id} />
        </div>
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}
const away = () => container.querySelector(".away")?.textContent;

test("a computer on an older release says the release it runs, in its card and its window, and its menu offers Update", async () => {
  await page(olderThere({ kind: "ready", working: 0 }));
  expect(row()).toBe(`Needs an update. It runs ${OLDER}.`);
  expect(await actions()).toEqual(["Update", "Remove"]);
  expect(away()).toBe(`studio needs an update.It runs ${OLDER}.`);
});

test("Update reads again the agents working there and asks, Cancel first; a yes asks the releases its row showed and says Updating…, and Cancel asks nothing", async () => {
  const asked: [string, string, string][] = [];
  let answer: (outcome: UpdateOutcome) => void = () => {};
  await page(olderThere({ kind: "ready", working: 0 }), {
    behind: async () => olderThere({ kind: "ready", working: 3 }),
    update: (id, from, to) => {
      asked.push([id, from, to]);
      return new Promise((settle) => {
        answer = settle;
      });
    },
  });
  await chooseFor("Update");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Update Matter on studio?");
  expect(dialog()?.textContent).toContain(
    `studio restarts into Matter ${HERE}, and what runs there stops. 3 agents are working on it now.`,
  );
  expect(document.activeElement?.textContent).toBe("Cancel");
  await press("Cancel");
  expect(dialog()).toBeNull();
  expect(asked).toEqual([]);

  await chooseFor("Update");
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  expect(asked).toEqual([[STUDIO.id, OLDER, HERE]]);
  expect(row()).toBe("Updating…");
  expect(away()).toBe("Updating Matter on studio…");
  await act(async () => answer({ kind: "restarting" }));
  expect(row()).toBe("Updating…");
});

test("a press refused says the release it is still on, and why, until its bound; then the row reads as the computer stands", async () => {
  vi.useFakeTimers();
  await page(olderThere({ kind: "ready", working: 0 }), {
    behind: async () => olderThere({ kind: "ready", working: 0 }),
    update: async () => ({ kind: "refused", version: OLDER, why: "notReady" }),
  });
  await chooseFor("Update");
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  await act(async () => {});
  expect(row()).toBe(`Still on ${OLDER}. It has no Matter ${HERE} to update to yet.`);
  await act(async () => vi.advanceTimersByTime(UPDATING_MS));
  // Its old answer of which side is older went with the press: read again
  // as its row next stands outdated, it says only that it needs an update.
  expect(row()).toBe(
    "Needs an update. Update Matter on studio or here, so both run the same version.",
  );
});

test("a press no answer came for says Updating… until its bound, never that it restarted or was refused", async () => {
  vi.useFakeTimers();
  await page(olderThere({ kind: "ready", working: 0 }), {
    behind: async () => olderThere({ kind: "ready", working: 0 }),
    update: async () => ({ kind: "unanswered" }),
  });
  await chooseFor("Update");
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  await act(async () => {});
  expect(row()).toBe("Updating…");
  await act(async () => vi.advanceTimersByTime(UPDATING_MS - 1));
  expect(row()).toBe("Updating…");
  await act(async () => vi.advanceTimersByTime(1));
  expect(row()).not.toContain("Updating…");
});

test("what a press can't do is said in the card, with no Update in its menu", async () => {
  const lines: Record<string, string> = {};
  for (const [kind, behind] of [
    ["atThatComputer", olderThere({ kind: "atThatComputer" })],
    ["tooOld", { older: "there", here: HERE, there: undefined, press: { kind: "tooOld" } }],
    ["newApp", olderThere({ kind: "newApp" })],
    ["noSpace", olderThere({ kind: "noSpace" })],
    ["didntStart", olderThere({ kind: "didntStart" })],
  ] as const) {
    await page(behind);
    lines[kind] = row() ?? "";
    expect(await actions(), kind).toEqual(["Remove"]);
  }
  expect(lines).toEqual({
    atThatComputer: "Needs an update. Update Matter at that computer.",
    tooOld: "Needs an update. Too old to update from here: update it at that computer.",
    newApp: `Needs an update. Matter ${HERE} needs a new app there: install it at that computer.`,
    noSpace: "Needs an update. Its disk is too full for it.",
    didntStart: `Needs an update. Matter ${HERE} didn't start there: update it at that computer.`,
  });
});

test("where this computer is the older one, its card says so, and its menu's Update this computer opens Settings where it updates: General's version", async () => {
  await page({ older: "here", here: OLDER, there: HERE });
  expect(row()).toBe(`This computer needs an update. studio runs ${HERE}.`);
  expect(await actions()).toEqual(["Update this computer", "Remove"]);
  await choose("Update this computer");
  expect(registry?.get(settingsTargetAtom)).toMatchObject({ page: "about", setting: "version" });
});

test("a row after a press: connected beats everything, then that computer's own refusal, then the press under way whatever the reach says meanwhile", () => {
  const press = (stands: Pressed["stands"]): Pressed => ({
    from: OLDER,
    to: HERE,
    stands,
    mark: Symbol("studio"),
  });
  const refused = press({ kind: "refused", version: OLDER, why: "notReady" });
  const ready = olderThere({ kind: "ready", working: 0 });
  const unreachable: Standing = { kind: "unreachable" };
  /** Studio's standing as every place says it, from what the page holds of it. */
  const rowStanding = ({
    reaching,
    ...facts
  }: Omit<ComputerFacts, "reach"> & { reaching?: Standing }) =>
    present(
      { ...facts, ...(reaching ? { reach: reaching } : {}), computer: STUDIO },
      { adds: "link", online: true, link: true },
      facts.trying === true ? "itself" : false,
    ).standing;
  for (const pressed of [press({ kind: "asked" }), press({ kind: "accepted" }), refused])
    expect(rowStanding({ reaching: { kind: "connected" }, pressed: pressed })).toEqual({
      kind: "updated",
      version: HERE,
    });
  expect(rowStanding({ reaching: { kind: "outdated" }, behind: ready, pressed: refused })).toEqual({
    kind: "still",
    version: OLDER,
    to: HERE,
    why: "notReady",
  });
  // A download there outlasting the reach's minute: still on `from`, and still under way.
  for (const pressed of [press({ kind: "asked" }), press({ kind: "accepted" })]) {
    expect(
      rowStanding({ reaching: { kind: "outdated" }, behind: ready, pressed: pressed }),
    ).toEqual({ kind: "updating" });
    expect(rowStanding({ reaching: { kind: "outdated" }, pressed: pressed })).toEqual({
      kind: "updating",
    });
    expect(rowStanding({ reaching: unreachable, pressed: pressed })).toEqual({ kind: "updating" });
  }
  expect(rowStanding({ reaching: unreachable })).toEqual({ kind: "unreachable" });
  expect(rowStanding({})).toEqual({ kind: "connecting" });
});

test("a computer whose ticket says it runs another release reads which side is older as its row stands outdated, and a press its computer restarts for tries it again at once", async () => {
  let tickets = 0;
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ticket: async () => {
        tickets += 1;
        if (tickets === 1)
          throw { [IPC_FAILURE]: true, code: "COMPUTER_OUTDATED", message: "Another version" };
        return new Promise(() => {});
      },
      behind: async () => olderThere({ kind: "ready", working: 1 }),
      update: async () => ({ kind: "restarting" }),
    },
  });
  const shell = AtomRegistry.make({ initialValues: shellValues(bridge) });
  onTestFinished(shell.mount(reachersAtom));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={shell}>{connectionsPage(bridge)}</RegistryContext.Provider>,
    ),
  );
  await act(async () => {});
  expect(row()).toBe(`Needs an update. It runs ${OLDER}.`);
  expect(tickets).toBe(1);
  await chooseFor("Update");
  expect(dialog()?.textContent).toContain(
    `studio restarts into Matter ${HERE}, and what runs there stops. 1 agent is working on it now.`,
  );
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  await act(async () => {});
  // Restarting there: its reach starts afresh, and its row says so until it is back.
  expect(tickets).toBe(2);
  expect(row()).toBe("Updating…");
});

test("the confirmation says what restarts and that what runs stops, with no agent working too, then the count when there is one", () => {
  expect(updateAsk("studio", HERE, 0).line).toBe(
    `studio restarts into Matter ${HERE}, and what runs there stops.`,
  );
  expect(updateAsk("studio", HERE, 2).line).toBe(
    `studio restarts into Matter ${HERE}, and what runs there stops. 2 agents are working on it now.`,
  );
});

test("a read of which side is older that fails clears what the last one said, and one answered unpaired says so in the card, at a press and as the card stands outdated", async () => {
  const failing = (code: string) => async () => {
    throw { [IPC_FAILURE]: true, code, message: "Failed" };
  };
  // At a press: Update goes with what the last read said.
  await page(olderThere({ kind: "ready", working: 0 }), {
    behind: failing("COMPUTER_UNREACHABLE"),
  });
  await chooseFor("Update");
  expect(dialog()).toBeNull();
  expect(row()).not.toContain(OLDER);
  expect(await actions()).toEqual(["Remove"]);
  await page(olderThere({ kind: "ready", working: 0 }), { behind: failing("COMPUTER_UNPAIRED") });
  await chooseFor("Update");
  expect(row()).toContain("No longer lets this computer in");
  expect(isConnected("studio")).toBe(false);
  expect(await actions()).toEqual(["Remove"]);

  // As its reach says it stands outdated again.
  for (const [code, says] of [
    ["COMPUTER_UNREACHABLE", "Needs an update"],
    ["COMPUTER_UNPAIRED", "No longer lets this computer in"],
  ] as const) {
    const bridge = desktopBridge({
      computers: {
        ...desktopBridge().computers,
        snapshot: async () => ({ ok: true, computers: [STUDIO] }),
        ticket: failing("COMPUTER_OUTDATED"),
        behind: failing(code),
      },
    });
    const shell = AtomRegistry.make({
      initialValues: [
        ...shellValues(bridge),
        [
          factsAtom,
          {
            [STUDIO.id]: {
              reach: { kind: "outdated" },
              behind: olderThere({ kind: "ready", working: 0 }),
            },
          },
        ],
      ],
    });
    onTestFinished(shell.mount(reachersAtom));
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () =>
      root.render(
        <RegistryContext.Provider value={shell}>
          {connectionsPage(bridge)}
        </RegistryContext.Provider>,
      ),
    );
    await act(async () => {});
    expect(row(), code).toContain(says);
    expect(row(), code).not.toContain(OLDER);
    expect(await actions(), code).toEqual(["Remove"]);
  }
});

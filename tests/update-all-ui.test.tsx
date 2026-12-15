// @vitest-environment jsdom
// Restart into a release ready here, with other computers added: one sheet
// says what will happen before anything does, lists each other computer
// ticked where a press would work there, sends the existing press to each
// ticked one alone, and restarts this computer last. A phone, which has no
// computer of its own, says on home each connected computer's ready update.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test } from "vitest";
import type { PressFor, ReachedComputer, UpdateOutcome } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { type Device, deviceOf } from "../src/renderer/bridges.ts";
import {
  type Connection,
  type Connections,
  connections,
  ownConnection,
} from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { asksFirst, UpdateAllSheet } from "../src/renderer/UpdateAllSheet.tsx";
import { UpdatesCard } from "../src/renderer/UpdatesCard.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import type { DesktopBridge, InstalledQuarkSummary, QuarkReview } from "../src/sdk/desktop.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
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
const STUDIO = computer(1, "studio");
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

/** The sheet over `computers`, each read as `read` says, each press
 * answered as `answer` says, this computer's own restart as `restart` says:
 * what was pressed, and how often this computer was asked to restart. */
async function sheet(
  computers: readonly ReachedComputer[],
  read: (id: string) => Promise<PressFor>,
  answer: (id: string) => Promise<UpdateOutcome> = async () => ({ kind: "restarting" }),
  workingHere = 0,
  restart: () => Promise<void> = async () => {},
) {
  const pressed: [string, string, string][] = [];
  const done = { restarted: 0, closed: 0 };
  await act(async () =>
    root.render(
      <UpdateAllSheet
        release={NEWER}
        computers={computers}
        roster={{
          working: async () => workingHere,
          pressFor: (id, to) => {
            expect(to).toBe(NEWER);
            return read(id);
          },
          update: (id, from, to) => {
            pressed.push([id, from, to]);
            return answer(id);
          },
        }}
        onRestart={() => {
          done.restarted += 1;
          return restart();
        }}
        onClose={() => {
          done.closed += 1;
        }}
      />,
    ),
  );
  await act(async () => {});
  return { pressed, done };
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
/** Each computer's row in the list: its name, its line, and whether it is ticked or can't be. */
const rows = () =>
  [...(dialog()?.querySelectorAll<HTMLElement>(".update-all-computer") ?? [])].map((each) => {
    const box = each.querySelector<HTMLInputElement>("input[type=checkbox]");
    return [each.textContent, box?.disabled ? "can't" : box?.checked ? "ticked" : "unticked"];
  });
const buttons = () =>
  [...(dialog()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].map((each) => [
    each.textContent,
    each.disabled ? "off" : "on",
  ]);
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
const away = (code: string) => Promise.reject({ [IPC_FAILURE]: true, code, message: "Not now" });

test("the sheet ticks only computers where an update press can work and disables the rest", async () => {
  const reads: Record<string, Promise<PressFor>> = {
    [STUDIO.id]: Promise.resolve(ready(0)),
    [MINI.id]: Promise.resolve(ready(3)),
    [LAPTOP.id]: Promise.resolve({ kind: "press", from: HERE, press: { kind: "newApp" } }),
    a: Promise.resolve({ kind: "current" }),
    b: Promise.resolve({ kind: "press", from: HERE, press: { kind: "noSpace" } }),
    c: away("COMPUTER_UNREACHABLE"),
    d: away("COMPUTER_OFF"),
    e: Promise.resolve({ kind: "devRun" }),
  };
  const more = ["a", "b", "c", "d", "e"].map((id, at) => ({ ...computer(4 + at, `pc${at}`), id }));
  await sheet(
    [STUDIO, MINI, LAPTOP, ...more],
    (id) => reads[id] as Promise<PressFor>,
    undefined,
    2,
  );
  expect(rows().map(([, ticked]) => ticked)).toEqual([
    "ticked",
    "ticked",
    "can't",
    "can't",
    "can't",
    "can't",
    "can't",
    "can't",
  ]);
  expect(buttons()).toEqual([
    ["Cancel", "on"],
    ["Update", "on"],
  ]);
});

test("Update waits until every line is checked: a line still checking says so, and nothing can be pressed past it", async () => {
  let checked: (read: PressFor) => void = () => {};
  const { pressed } = await sheet([STUDIO, MINI], (id) =>
    id === STUDIO.id ? Promise.resolve(ready(0)) : new Promise((settle) => (checked = settle)),
  );
  expect(rows()[1]?.[0]).toMatch(/^miniChecking/);
  expect(buttons()).toEqual([
    ["Cancel", "on"],
    ["Update", "off"],
  ]);
  await act(async () => checked(ready(0)));
  expect(buttons()).toEqual([
    ["Cancel", "on"],
    ["Update", "on"],
  ]);
  expect(pressed).toEqual([]);
});

test("nothing is sent without the yes, and Cancel sends nothing and restarts nothing", async () => {
  const { pressed, done } = await sheet([STUDIO, MINI], async () => ready(0));
  expect(pressed).toEqual([]);
  expect(done.restarted).toBe(0);
  await press("Cancel");
  expect(pressed).toEqual([]);
  expect(done).toEqual({ restarted: 0, closed: 1 });
});

test("the choice is fixed at Update: each ticked computer gets exactly one press with the releases read, an unticked one none and says so; Restart now works while a press is out", async () => {
  const answers = new Map<string, (outcome: UpdateOutcome) => void>();
  const { pressed, done } = await sheet(
    [STUDIO, MINI],
    async () => ready(0),
    (id) => new Promise((settle) => answers.set(id, settle)),
  );
  await act(async () =>
    dialog()?.querySelectorAll<HTMLInputElement>("input[type=checkbox]")[1]?.click(),
  );
  expect(rows().map(([, ticked]) => ticked)).toEqual(["ticked", "unticked"]);
  await press("Update");
  expect(pressed).toEqual([[STUDIO.id, HERE, NEWER]]);
  // Its tick stays on what was pressed; the one left out says so.
  expect(rows().map(([line]) => line)).toEqual([
    "studioUpdating…",
    "miniNot asked: update it from its row.",
  ]);
  expect(
    [...(dialog()?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])].map((box) => [
      box.checked,
      box.disabled,
    ]),
  ).toEqual([
    [true, true],
    [false, true],
  ]);
  // Never locked in: the presses sent go on there by themselves.
  expect(buttons()).toEqual([
    ["Close", "on"],
    ["Restart now", "on"],
  ]);
  expect(done.restarted).toBe(0);
  await press("Restart now");
  expect(done.restarted).toBe(1);
  expect(pressed).toHaveLength(1);
});

test("once every press says it restarts, this computer restarts by itself", async () => {
  const answers = new Map<string, (outcome: UpdateOutcome) => void>();
  const { done } = await sheet(
    [STUDIO, MINI],
    async () => ready(0),
    (id) => new Promise((settle) => answers.set(id, settle)),
  );
  await press("Update");
  await act(async () => answers.get(STUDIO.id)?.({ kind: "restarting" }));
  expect(done.restarted).toBe(0);
  await act(async () => answers.get(MINI.id)?.({ kind: "restarting" }));
  expect(done.restarted).toBe(1);
});

test("any other end stays on the sheet with its why until the person presses Restart now", async () => {
  const { done } = await sheet(
    [STUDIO, MINI, LAPTOP],
    async () => ready(0),
    (id) =>
      id === STUDIO.id
        ? Promise.resolve({ kind: "refused", version: HERE, why: "notReady" })
        : id === MINI.id
          ? Promise.resolve({ kind: "unanswered" })
          : Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_UNREACHABLE", message: "x" }),
  );
  await press("Update");
  await act(async () => {});
  expect(rows().map(([line]) => line)).toEqual([
    `studioStill on ${HERE}. It has nothing to update to yet.`,
    "miniNo answer: update it from its row if it didn't.",
    "laptopNot connected.",
  ]);
  expect(done.restarted).toBe(0);
  await press("Restart now");
  expect(done.restarted).toBe(1);
});

test("this computer's own restart refused says so in place, with Close", async () => {
  await sheet(
    [STUDIO],
    async () => ready(0),
    undefined,
    0,
    () =>
      Promise.reject({
        [IPC_FAILURE]: true,
        code: "UPDATE_CHANGED",
        message: `Matter 2026.11.23.01 is what's ready now, not ${NEWER}`,
      }),
  );
  await press("Update");
  await act(async () => {});
  expect(dialog()?.textContent).toContain(
    `This computer didn't restart: Matter 2026.11.23.01 is what's ready now, not ${NEWER}.`,
  );
  expect(buttons()).toEqual([["Close", "on"]]);
});

test("with no other computer added, Restart is what it was: no sheet", () => {
  expect(asksFirst({ version: NEWER, how: "restart" }, [])).toBe(false);
  expect(asksFirst({ version: NEWER, how: "restart" }, [STUDIO])).toBe(true);
  // An installer is Install, the person's own act on each computer.
  expect(asksFirst({ version: NEWER, how: "install" }, [STUDIO])).toBe(false);
});

test("bulk quark updates submit only the ticked review IDs and discard unticked ones", async () => {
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
  const accepted: string[][] = [];
  const discarded: string[] = [];
  let closed = 0;
  const reviews: Record<string, QuarkReview> = {
    notes: review("notes", "Notes"),
    code: review("code", "Code"),
  };
  await act(async () =>
    root.render(
      <UpdatesCard
        updates={[quark("notes", "Notes"), quark("code", "Code")]}
        quarks={{
          prepareUpdate: async (id) => ({ ok: true as const, review: reviews[id] as QuarkReview }),
          acceptUpdates: async (ids) => {
            accepted.push(ids);
            return { ok: true as const, quarks: { installed: [], building: [], failed: [] } };
          },
          discard: async (id) => {
            discarded.push(id);
          },
        }}
        openExternal={() => {}}
        onAsk={() => {}}
        onClose={() => {
          closed++;
        }}
        onProblem={() => {}}
      />,
    ),
  );
  const codeBox = [...document.body.querySelectorAll<HTMLLabelElement>("label")]
    .find((each) => each.textContent?.includes("Code"))
    ?.querySelector("input");
  expect(codeBox).toBeTruthy();
  await act(async () => codeBox?.click());
  await press("Update 1");
  expect(accepted).toEqual([["review-notes"]]);
  expect(discarded).toEqual(["review-code"]);
  expect(closed).toBe(1);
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
/** The menu's lines of Matter's own update, by their words. */
const readyLines = () =>
  [...document.querySelectorAll('[role="menu"] [role="status"]')]
    .map((line) => line.textContent ?? "")
    .filter((words) => /^Matter \S+ is ready/.test(words));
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

const IMAC = computer(4, "imac");

test("a phone's home says each connected computer's ready update by its name, none of one with nothing ready or away, and each Open shows Settings → About at its own computer", async () => {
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
  const lines = [`Matter ${NEWER} is ready on studio`, `Matter ${later} is ready on imac`];
  expect(readyLines()).toEqual(lines);
  for (const line of lines) expect(menuItem(`Open: ${line}`)?.textContent).toBe("Open");

  await act(async () => menuItem(`Open: Matter ${later} is ready on imac`)?.click());
  // Settings → About of the iMac: its version, what is ready there, and Restart, which takes it from the phone.
  await settleUntil(() => document.body.textContent?.includes("Version 2026.11.19.07") ?? false);
  const shown = document.body.textContent ?? "";
  expect(shown).toContain("Version 2026.11.19.07");
  expect(shown).toContain(`Matter ${later} is ready`);
  expect([...document.querySelectorAll("button")].map((button) => button.textContent)).toContain(
    "Restart",
  );
  expect(shown).not.toContain(`Version ${HERE}`);
});

test("Matter's window says its own ready update as before, with Restart, and no other computer's", async () => {
  layoutStubs();
  const mac = matterOn("00000000-0000-4000-8000-000000000009", "mac", HERE, NEWER);
  const studio = matterOn(STUDIO.id, "studio", HERE, "2026.11.23.11");
  const agent = agentBridge();
  await page(deviceOf(mac, agent), connections(ownConnection(mac, agent), [heldOf(studio)]));
  // With nothing open the menu shows by itself.
  expect(
    document.querySelector('button[aria-haspopup="menu"]')?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(readyLines()).toEqual([`Matter ${NEWER} is ready`]);
  expect(menuItem(`Restart: Matter ${NEWER} is ready`)?.textContent).toBe("Restart");
});

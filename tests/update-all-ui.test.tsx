// @vitest-environment jsdom
// Restart into a release ready here, with other computers added: one sheet
// says what will happen before anything does, lists each other computer
// ticked where a press would work there, sends the existing press to each
// ticked one alone, and restarts this computer last.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { PressFor, ReachedComputer, UpdateOutcome } from "../src/contract/computers.ts";
import { asksFirst, UpdateAllSheet } from "../src/renderer/UpdateAllSheet.tsx";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

test("the sheet says what will happen, each other computer in a line of what a press would meet there, ticked where it would work, never repeating the release", async () => {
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
  expect(dialog()?.querySelector("h2")?.textContent).toBe(`Update to Matter ${NEWER}`);
  // This computer's count is its server's, as another computer reads it.
  expect(dialog()?.querySelector("p")?.textContent).toBe(
    "This computer restarts last, and what runs here stops. 2 agents are working on it now.",
  );
  expect(rows()).toEqual([
    ["studioUpdates and restarts, and what runs there stops.", "ticked"],
    [
      "miniUpdates and restarts, and what runs there stops. 3 agents are working on it now.",
      "ticked",
    ],
    ["laptopIt needs a new app there: install it at that computer.", "can't"],
    ["pc0Already up to date.", "can't"],
    ["pc1Its disk is too full for it.", "can't"],
    ["pc2Not connected.", "can't"],
    ["pc3Off here.", "can't"],
    ["pc4A development run: nothing to update from here.", "can't"],
  ]);
  expect(dialog()?.textContent).not.toContain(`Matter ${NEWER}.`);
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

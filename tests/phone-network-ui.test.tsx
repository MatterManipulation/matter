// @vitest-environment jsdom
// A phone's network, as its shell tells it: one line while it is offline,
// and every computer asked again the moment it is back.
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { AwayWindow } from "../src/renderer/AwayWindow.tsx";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { ConnectionsPage } from "../src/renderer/settings/connections/ConnectionsPage.tsx";
import { factsAtom, reachersAtom } from "../src/renderer/shell/computers.ts";
import { deviceAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { EMPTY_AREA } from "../src/renderer/window-area.ts";
import { reached } from "./computer-facts.ts";
import { cardNames, connectOf, lineOf } from "./connections-page.tsx";
import {
  answering,
  computerNamed,
  type PhoneComputer,
  pageStorage,
  scriptedPhone,
} from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** Settings → Connections at no computer: the phone's roster alone. */
const NO_COMPUTER = { computer: null, devices: undefined, away: null } as const;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);

let container: HTMLDivElement;
let root: Root;
const size = { width: window.innerWidth, height: window.innerHeight };
beforeEach(() => {
  localStorage.clear();
  // A phone upright: compact, its menu home.
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 360 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 780 });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: size.width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: size.height });
});

const times = (text: string, part: string) => text.split(part).length - 1;

test("offline, home says it in one line for every computer, with no line of each", async () => {
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  phone.network(false);
  saveArea(EMPTY_AREA);
  await act(async () =>
    root.render(<MatterApp device={phoneDevice(phone.bridge, pageStorage())} />),
  );
  await act(async () => {});
  const home = document.querySelectorAll(".nucleus-away");
  expect([...home].map((line) => line.textContent)).toEqual([
    "This phone is offline. Check that Wi-Fi or mobile data is on.",
  ]);
});

test("offline, a window of a computer and Settings → Connections say it once, and no computer's own line", async () => {
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  phone.network(false);
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        starting={[
          [
            factsAtom,
            reached({
              [STUDIO.id]: { kind: "unreachable" },
              [MINI.id]: { kind: "outdated" },
            }),
          ],
        ]}
      >
        <AwayWindow computer={STUDIO.id} />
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
  const text = container.textContent ?? "";
  expect(times(text, "This phone is offline.")).toBe(2);
  expect(text).not.toContain("isn't reachable");
  expect(text).not.toContain("Not reachable");
  expect(text).not.toContain("Needs an update");
  expect(cardNames()).toEqual(["studio", "mini"]);
  expect([lineOf("studio"), lineOf("mini")]).toEqual([undefined, undefined]);
  // Back online, each says its own.
  await act(async () => phone.network(true));
  expect(container.textContent).not.toContain("This phone is offline.");
  expect(container.textContent).toContain("studio isn't reachable.");
});

/** A computer asleep: each ticket asked is counted, and refused as unreachable. */
const asleep = (computer: typeof STUDIO, asked: string[]): PhoneComputer => ({
  computer,
  ticket: () => {
    asked.push(computer.id);
    return Promise.reject({ code: "COMPUTER_UNREACHABLE", computer: computer.id });
  },
});

/** Resolves once `atom` holds what `holds` says, as the registry tells it. */
const until = <A,>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  holds: (value: A) => boolean,
) =>
  new Promise<void>((done) => {
    let held = false;
    const stop = registry.subscribe(
      atom,
      (value) => {
        if (held || !holds(value)) return;
        held = true;
        done();
      },
      { immediate: true },
    );
    onTestFinished(stop);
  });

test("the network coming back asks every computer for a ticket at once, not after its wait", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  onTestFinished(() => void vi.restoreAllMocks());
  const asked: string[] = [];
  const phone = scriptedPhone([asleep(STUDIO, asked), asleep(MINI, asked)]);
  const registry = AtomRegistry.make({
    initialValues: [[deviceAtom, phoneDevice(phone.bridge, pageStorage())]],
  });
  onTestFinished(registry.mount(reachersAtom));
  await until(
    registry,
    factsAtom,
    (now) =>
      now[STUDIO.id]?.reach?.kind === "unreachable" && now[MINI.id]?.reach?.kind === "unreachable",
  );
  expect(asked.sort()).toEqual([STUDIO.id, MINI.id].sort());
  phone.network(false);
  phone.network(true);
  expect(asked.filter((id) => id === STUDIO.id)).toHaveLength(2);
  expect(asked.filter((id) => id === MINI.id)).toHaveLength(2);
  registry.dispose();
});

test("offline, a computer that no longer lets the phone in, or at whose address another answers, keeps its own line and the way to pair again", async () => {
  const CELLAR = computerNamed("cellar", 3);
  const phone = scriptedPhone([answering(STUDIO), answering(MINI), answering(CELLAR)]);
  phone.network(false);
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
              [CELLAR.id]: { kind: "another" },
            }),
          ],
        ]}
      >
        <AwayWindow computer={STUDIO.id} />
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
  const text = container.textContent ?? "";
  // The window of Studio and the page's one line for Mini.
  expect(text).toContain("studio no longer lets this phone in.");
  expect(times(text, "This phone is offline.")).toBe(1);
  expect(cardNames()).toEqual(["studio", "mini", "cellar"]);
  expect([lineOf("studio"), lineOf("mini"), lineOf("cellar")]).toEqual([
    "No longer lets this phone in. Pair it again with a new code from its Settings → Connections.",
    undefined,
    "Another computer answers there. Remove it here, then pair it again with a new code from it.",
  ]);
  // Pairing again is still offered: Connect, until it is.
  for (const name of ["studio", "cellar"])
    expect(connectOf(name)).toMatchObject({ disabled: false, textContent: "Connect" });
});

test("a network that comes and goes asks each computer once, and nothing more of its own while it flaps", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  onTestFinished(() => void vi.restoreAllMocks());
  const asked: string[] = [];
  const phone = scriptedPhone([asleep(STUDIO, asked), asleep(MINI, asked)]);
  const registry = AtomRegistry.make({
    initialValues: [[deviceAtom, phoneDevice(phone.bridge, pageStorage())]],
  });
  onTestFinished(registry.mount(reachersAtom));
  await until(
    registry,
    factsAtom,
    (state) =>
      state[STUDIO.id]?.reach?.kind === "unreachable" &&
      state[MINI.id]?.reach?.kind === "unreachable",
  );
  const tickets = () => asked.filter((id) => id === STUDIO.id).length;
  expect(tickets()).toBe(1);
  phone.network(false);
  phone.network(true);
  expect(tickets()).toBe(2);
  // Settled, and flapping again at once: no try of the network's.
  await until(registry, factsAtom, (state) => state[STUDIO.id]?.reach?.kind === "unreachable");
  await act(async () => {});
  phone.network(false);
  phone.network(true);
  expect(tickets()).toBe(2);
  registry.dispose();
});

test("on a phone, a window of a computer that no longer lets it in offers Pair again there, which opens the app's pairing screen", async () => {
  const phone = scriptedPhone([answering(STUDIO)]);
  const device = phoneDevice(phone.bridge, pageStorage());
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        starting={[[factsAtom, reached({ [STUDIO.id]: { kind: "unpaired" } })]]}
      >
        <AwayWindow computer={STUDIO.id} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  const pair = [...container.querySelectorAll("button")].find(
    (each) => each.textContent === "Pair again",
  );
  expect(pair).toBeDefined();
  await act(async () => pair?.click());
  expect(phone.asked.pairs).toBe(1);
});

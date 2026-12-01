// @vitest-environment jsdom
// A phone's stage: the backgrounds of the computers it reaches, one choice
// each, drawn with whichever copy is there, and its clock stopped while
// nothing of the stage shows.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import type { LoadQuark } from "../src/renderer/quark-runtime.tsx";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { EMPTY_AREA, opened, type WindowArea } from "../src/renderer/window-area.ts";
import { type Appearance, DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { BackgroundProps, BackgroundRef } from "../src/sdk/backgrounds.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { answering, computerNamed, DUSK, pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);
type Reached = typeof STUDIO;
const DAWN: BackgroundRef = { quark: "skies", name: "dawn" };

/** Skies as a computer has it: its own installation and address, of a source
 * of its own unless both are `source` at one revision. */
const skies = (on: Reached, more: Partial<QuarkDescriptor> = {}): QuarkDescriptor => ({
  manifest: {
    id: "skies",
    title: "Skies",
    version: "0.1.0",
    kit: "2026.11.30.05",
    renderer: "ui.js",
    icon: "icon.svg",
    description: "Two skies.",
    backgrounds: [
      { name: "dawn", title: "Dawn" },
      { name: "night", title: "Night" },
    ],
    operations: [],
  },
  installation: `skies-${on.name}`,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: `/${on.name}/skies` },
  rendererUrl: `/quarks/skies-${on.name}/ui.js`,
  ...more,
});
const shipped = { source: { kind: "matter" } } as const;

/** A computer the page holds, with its quarks. */
const at = (
  computer: Reached,
  quarks: readonly QuarkDescriptor[],
  state: Connection["state"] = { kind: "live" },
): Connection => {
  const matter = desktopBridge({
    computer: { id: computer.id, name: computer.name, icon: "desktop" },
    state: async () => ({
      quarks: [...quarks],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
  });
  return {
    computer: matter.computer,
    matter,
    agent: undefined,
    base: `/computers/${computer.id}`,
    state,
  };
};
const away = (connection: Connection): Connection => ({
  ...connection,
  state: { kind: "away" },
});

let container: HTMLDivElement;
let root: Root;
let registry: AtomRegistry.AtomRegistry;
function HoldRegistry() {
  registry = useContext(RegistryContext);
  return null;
}
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** Each computer's copy of Skies, whose dawn says whose code draws it. */
const skiesCode: LoadQuark = async (url) => {
  const whose = /skies-(\w+)/.exec(url)?.[1];
  return {
    default: defineUi({
      backgrounds: { dawn: () => <p>{`dawn by ${whose}`}</p>, night: () => null },
    }),
  };
};

/** Each computer's dawn, which throws while its computer is in `throws`, and whose was tried. */
const throwing = (throws: ReadonlySet<string>) => {
  const tried = new Set<string>();
  const code: LoadQuark = async (url) => {
    const whose = /skies-(\w+)/.exec(url)?.[1] ?? "";
    const Dawn = () => {
      tried.add(whose);
      if (throws.has(whose)) throw new Error(`${whose} can't`);
      return <p>{`dawn by ${whose}`}</p>;
    };
    return { default: defineUi({ backgrounds: { dawn: Dawn, night: () => null } }) };
  };
  return { code, tried };
};
/** The stage drawn again, as a turned phone draws it. */
const drawnAgain = () => act(async () => void window.dispatchEvent(new Event("resize")));

/** A phone reaching `roster`, holding `held`, in a look it kept. */
async function phone({
  roster,
  held,
  look = { backdrop: DAWN },
  area = opened(EMPTY_AREA, "conversation"),
  code = skiesCode,
}: {
  roster: readonly Reached[];
  held: readonly Connection[];
  look?: Partial<Appearance>;
  area?: WindowArea;
  code?: LoadQuark;
}) {
  const storage = pageStorage({
    "matter:look:v1": JSON.stringify({
      appearance: { ...DEFAULT_APPEARANCE, theme: DUSK.id, ...look },
      theme: DUSK,
    }),
  });
  const device = phoneDevice(scriptedPhone(roster.map((each) => answering(each))).bridge, storage);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(null, held)}
        starting={[[windowAreaAtom, area]]}
      >
        <HoldRegistry />
        <MatterWorkspace device={device} loadQuark={code} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}
const hold = async (held: readonly Connection[]) => {
  await act(async () => registry.set(connectionsAtom, connections(null, held)));
  await act(async () => {});
};
const stage = () => container.querySelector(".matter-backdrop")?.textContent;
const menu = () => container.querySelector<HTMLElement>('button[aria-label="Background"]');
/** Settings → Appearance: what its Background menu shows, and its error line. */
const backgroundRow = async () => {
  if (!menu())
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((each) => each.textContent === "Appearance")
        ?.click(),
    );
  return {
    chosen: menu()?.textContent,
    alert: [...container.querySelectorAll('[role="alert"]')].map((each) => each.textContent),
  };
};
const settings = opened(EMPTY_AREA, "settings");
const NOT_THERE = ["The background you chose isn't available."];

test("a phone draws the background of a computer it reaches, and Appearance offers each once however many have it", async () => {
  await phone({
    roster: [STUDIO, MINI],
    held: [at(STUDIO, [skies(STUDIO)]), at(MINI, [skies(MINI)])],
    area: settings,
  });
  expect(stage()).toBe("dawn by studio");
  expect(await backgroundRow()).toEqual({ chosen: "Dawn", alert: [] });
  await act(async () => menu()?.click());
  expect([...document.querySelectorAll('[role="option"]')].map((each) => each.textContent)).toEqual(
    ["None", "Dawn", "Night"],
  );
});

test("it is drawn from the first connected computer that has it, goes on from another as that one goes away, and stays up with every one away", async () => {
  const studio = at(STUDIO, [skies(STUDIO)]);
  const mini = at(MINI, [skies(MINI)]);
  await phone({ roster: [STUDIO, MINI], held: [studio, mini] });
  expect(stage()).toBe("dawn by studio");
  await hold([away(studio), mini]);
  expect(stage()).toBe("dawn by mini");
  await hold([away(studio), away(mini)]);
  expect(stage()).toBe("dawn by studio");
  // Removed from the phone, that computer's copy draws nothing more.
  await hold([away(mini)]);
  expect(stage()).toBe("dawn by mini");
});

test("two computers' copies of one source hand the stage on with what it drew still up", async () => {
  let drawn = 0;
  const counting: LoadQuark = async () => ({
    default: defineUi({
      backgrounds: {
        dawn: () => {
          useEffect(() => {
            drawn += 1;
          }, []);
          return <p>dawn</p>;
        },
        night: () => null,
      },
    }),
  });
  const studio = at(STUDIO, [skies(STUDIO, shipped)]);
  const mini = at(MINI, [skies(MINI, shipped)]);
  await phone({ roster: [STUDIO, MINI], held: [studio, mini], code: counting });
  expect(stage()).toBe("dawn");
  const node = container.querySelector(".matter-backdrop p");
  await hold([away(studio), mini]);
  expect(container.querySelector(".matter-backdrop p")).toBe(node);
  expect(drawn).toBe(1);
});

test("a computer removed takes its copy's code off the stage, though another's copy of the same source went on with it", async () => {
  const studio = at(STUDIO, [skies(STUDIO, shipped)]);
  const mini = at(MINI, [skies(MINI, shipped)]);
  await phone({ roster: [STUDIO, MINI], held: [studio, mini] });
  await hold([away(studio), mini]);
  expect(stage()).toBe("dawn by studio");
  // Removed, or unpaired there: the page no longer holds its connection.
  await hold([mini]);
  expect(stage()).toBe("dawn by mini");
});

test("a copy that goes on with another's work and throws leaves the stage to the next, whose own throw alone ends it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => void vi.restoreAllMocks());
  const throws = new Set<string>();
  const { code, tried } = throwing(throws);
  const studio = at(STUDIO, [skies(STUDIO, shipped)]);
  const mini = at(MINI, [skies(MINI, shipped)]);
  await phone({ roster: [STUDIO, MINI], held: [studio, mini], area: settings, code });
  await hold([away(studio), mini]);
  expect(stage()).toBe("dawn by studio");
  throws.add("studio");
  await drawnAgain();
  expect(stage()).toBe("dawn by mini");
  expect((await backgroundRow()).alert).toEqual([]);
  throws.add("mini");
  tried.clear();
  await drawnAgain();
  expect(stage()).toBeUndefined();
  expect((await backgroundRow()).alert).toEqual(NOT_THERE);
  // Each ended: neither is drawn again.
  expect([...tried]).toEqual(["mini"]);
  tried.clear();
  await drawnAgain();
  expect([...tried]).toEqual([]);
});

test("with no computer that has it connected the stage is plain and Appearance says nothing went wrong, until every computer is connected and none has it", async () => {
  await phone({ roster: [STUDIO, MINI], held: [], area: settings });
  expect(stage()).toBeUndefined();
  expect(await backgroundRow()).toEqual({ chosen: "Dawn", alert: [] });
  // One connected has none: the other may.
  const studio = at(STUDIO, []);
  await hold([studio]);
  expect(await backgroundRow()).toEqual({ chosen: "Dawn", alert: [] });
  await hold([studio, at(MINI, [])]);
  expect((await backgroundRow()).alert).toEqual(NOT_THERE);
  await hold([studio, at(MINI, [skies(MINI)])]);
  expect(stage()).toBe("dawn by mini");
  expect(await backgroundRow()).toEqual({ chosen: "Dawn", alert: [] });
});

test("a copy that throws gives the stage to the next computer's, each once, and only with none left is it not available", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => void vi.restoreAllMocks());
  const throws = new Set(["studio"]);
  const { code } = throwing(throws);
  const held = [at(STUDIO, [skies(STUDIO, shipped)]), at(MINI, [skies(MINI, shipped)])];
  await phone({ roster: [STUDIO, MINI], held, area: settings, code });
  expect(stage()).toBe("dawn by mini");
  expect((await backgroundRow()).alert).toEqual([]);
  throws.add("mini");
  await hold(held.map((each) => ({ ...each })));
  await drawnAgain();
  expect(stage()).toBeUndefined();
  expect((await backgroundRow()).alert).toEqual(NOT_THERE);
});

test("a copy still loading, or failed, leaves the stage to the next that can draw", () => {
  const Draw = () => null;
  const ui = { url: "", module: { default: defineUi({ backgrounds: { dawn: Draw } }) } };
  const ready = { phase: "ready", ui, run: "none" } as never;
  const quarks = [skies(STUDIO), skies(MINI)];
  const of = (runtimes: Parameters<typeof backgroundCatalogue>[1], awaited = false) =>
    backgroundCatalogue(quarks, runtimes, new Map(), () => {}, awaited).of(DAWN);
  expect(of({ "skies-mini": ready })).toMatchObject({
    kind: "drawn",
    copies: [{ choice: { quark: { installation: "skies-mini" } } }],
  });
  expect(of({})).toMatchObject({ kind: "loading" });
  const failed = { phase: "error", error: "no" } as never;
  expect(of({ "skies-studio": failed, "skies-mini": ready })).toMatchObject({ kind: "drawn" });
  expect(of({ "skies-studio": failed, "skies-mini": failed })).toMatchObject({
    kind: "unavailable",
  });
  // Every copy there failed: another computer's being away doesn't hide it.
  expect(of({ "skies-studio": failed, "skies-mini": failed }, true)).toMatchObject({
    kind: "unavailable",
  });
});

test("a background of a quark two computers have is one choice, named alone while no other quark offers any", () => {
  const theirs = {
    ...skies(MINI),
    installation: "deep",
    manifest: {
      ...skies(MINI).manifest,
      id: "deep",
      title: "Deep time",
      backgrounds: [{ name: "milky-way", title: "Milky Way" }],
    },
  };
  const labels = (quarks: readonly QuarkDescriptor[]) =>
    backgroundCatalogue(quarks, {}, new Map(), () => {}).choices.map(({ label }) => label);
  expect(labels([skies(STUDIO), skies(MINI)])).toEqual(["Dawn", "Night"]);
  expect(labels([skies(STUDIO), skies(MINI), theirs])).toEqual([
    "Dawn · Skies",
    "Night · Skies",
    "Milky Way · Deep time",
  ]);
});

/** A dawn that says each step of the clock it heard. */
const stepping = () => {
  const heard: number[] = [];
  const Dawn = ({ clock }: BackgroundProps) => {
    useEffect(() => clock.subscribe((step) => void heard.push(step)), [clock]);
    return <p>dawn</p>;
  };
  const code: LoadQuark = async () => ({
    default: defineUi({ backgrounds: { dawn: Dawn, night: () => null } }),
  });
  return { heard, code };
};
/** The page at a phone's size, its clock the test's. */
const inHand = () => {
  const [width, height] = [window.innerWidth, window.innerHeight];
  Object.assign(window, { innerWidth: 360, innerHeight: 780 });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
    Object.assign(window, { innerWidth: width, innerHeight: height });
  });
};
const SOLID = { ...DEFAULT_APPEARANCE.glass, density: 1 };
/** Matter's mark, which opens home on a phone and puts it away. */
const mark = () =>
  container.querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]');
const home = () => mark()?.getAttribute("aria-expanded");
const pressMark = () => act(async () => mark()?.click());
const seconds = (count: number) => act(async () => vi.advanceTimersByTime(count * 1000));

test("a window of solid glass over a phone's whole stage stops the background's clock, its timer too", async () => {
  inHand();
  const { heard, code } = stepping();
  const look = { backdrop: DAWN, glass: SOLID };
  await phone({ roster: [STUDIO], held: [at(STUDIO, [skies(STUDIO)])], look, code });
  expect(stage()).toBe("dawn");
  expect(home()).toBe("false");
  const timers = vi.getTimerCount();
  await seconds(2);
  expect(heard).toEqual([]);
  // The same page on thin glass steps, on one timer more.
  await act(async () => root.unmount());
  root = createRoot(container);
  await phone({ roster: [STUDIO], held: [at(STUDIO, [skies(STUDIO)])], code });
  expect(vi.getTimerCount()).toBe(timers + 1);
  await seconds(1);
  expect(heard).toHaveLength(8);
});

test("home of glass shows the background, which steps on; of solid glass it stops it", async () => {
  inHand();
  const { heard, code } = stepping();
  await phone({ roster: [STUDIO], held: [at(STUDIO, [skies(STUDIO)])], code });
  await pressMark();
  expect(home()).toBe("true");
  await seconds(1);
  expect(heard).toHaveLength(8);
  await act(async () => root.unmount());
  root = createRoot(container);
  heard.length = 0;
  const look = { backdrop: DAWN, glass: SOLID };
  await phone({ roster: [STUDIO], held: [at(STUDIO, [skies(STUDIO)])], look, code });
  await pressMark();
  expect(home()).toBe("true");
  await seconds(2);
  expect(heard).toEqual([]);
});

test("home that closed while the page was wide stops nothing as the page turns compact again", async () => {
  inHand();
  const { heard, code } = stepping();
  await phone({ roster: [STUDIO], held: [at(STUDIO, [skies(STUDIO)])], code });
  await pressMark();
  const turn = (innerWidth: number, innerHeight: number) =>
    act(async () => {
      Object.assign(window, { innerWidth, innerHeight });
      window.dispatchEvent(new Event("resize"));
    });
  await turn(1280, 800);
  await pressMark();
  expect(home()).toBe("false");
  await turn(360, 780);
  const before = heard.length;
  await seconds(1);
  expect(heard).toHaveLength(before + 8);
});

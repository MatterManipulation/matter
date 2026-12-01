// The head's one line of a window that reads everywhere says each added
// computer that is away as every place says it (`present`), updating
// included, and nothing for one on its way.
import { expect, test } from "vitest";
import {
  type Connection,
  connections,
  type KeptQuark,
  NO_CONNECTIONS,
  type PlacedQuark,
} from "../src/renderer/connections.ts";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import type { ComputerFacts, Pressed } from "../src/renderer/shell/computers.ts";
import { spansLine, unreachedOf, unreadOf } from "../src/renderer/spans-line.ts";
import { AT_COMMIT, computer, reached } from "./spans-fixture.tsx";

const board: PlacedQuark = {
  manifest: {
    id: "board",
    title: "Board",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "A board for tests.",
    window: { width: 600, height: 400 },
    operations: [],
  },
  installation: "board-mac",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: AT_COMMIT,
  computer: "mac",
};
const added = [
  { id: "studio", name: "studio", origin: "https://studio.example" },
  { id: "pi", name: "pi", origin: "https://pi.example" },
  { id: "nas", name: "nas", origin: "https://nas.example" },
];
const lineOf = (facts: Record<string, ComputerFacts>) =>
  spansLine(
    unreadOf(board, new Map(), {}, NO_CONNECTIONS, {
      records: added.map((computer) => ({ ...facts[computer.id], computer })),
      asking: { adds: "link", online: true, link: true },
      kept: [],
    }),
  )?.words;
/** A press of Update, asked. */
const pressed: Pressed = {
  from: "1.0.0",
  to: "1.2.0",
  stands: { kind: "asked" },
  mark: Symbol("studio"),
};

test("an added computer away is said as its row says it, updating included; one on its way is not", () => {
  expect(
    lineOf({
      studio: { reach: { kind: "unreachable" }, pressed },
      pi: { reach: { kind: "connecting" } },
      nas: { reach: { kind: "unreachable" } },
    }),
  ).toBe("Updating Matter on studio… nas isn't reachable.");
  expect(lineOf({ studio: { reach: { kind: "connected" }, pressed } })).toBeUndefined();
});

test("the window's own computer away is said by its away line alone, never again in this line", () => {
  // A window of the Studio's Board: the Studio is the window's own computer.
  const onStudio: PlacedQuark = { ...board, installation: "board-studio", computer: "studio" };
  const line = spansLine(
    unreadOf(onStudio, new Map(), {}, NO_CONNECTIONS, {
      records: added.map((computer) => ({
        computer,
        reach: { kind: computer.id === "pi" ? "connecting" : "unreachable" },
      })),
      asking: { adds: "link", online: true, link: true },
      kept: [],
    }),
  )?.words;
  expect(line).toBe("nas isn't reachable.");
});

/** Where each of the page's other computers stands in one test. */
interface Scene {
  /** The window's own computer: the Mac's Board by default. */
  readonly window?: "mac" | "studio";
  /** Held, and away now: its quarks as its Matter last said them. */
  readonly away?: readonly string[];
  /** Held and reached, its Board not ready there. */
  readonly starting?: readonly string[];
  /** Held and reached, its quarks not said yet in this run. */
  readonly unsaid?: readonly string[];
  /** Said in this run, with no Board. */
  readonly without?: readonly string[];
  /** Not held in this run at all: Matter opened while it sleeps. */
  readonly unheld?: readonly string[];
  /** On its way: its row says it is connecting. */
  readonly connecting?: readonly string[];
  /** Its Board as the device kept it from an earlier run. */
  readonly kept?: readonly string[];
  /** The Pi's Board at the window's source too. */
  readonly piAtSource?: true;
}

/**
 * One page, in the roster's order: the Mac (the page's own), the Studio
 * running Board at the window's source, the Pi at another version, the NAS
 * added and never reached, its quarks never kept.
 */
function page(scene: Scene = {}) {
  const has = (list: readonly string[] | undefined, id: string) => list?.includes(id) ?? false;
  const held = (each: ReturnType<typeof computer>): Connection => ({
    ...reached(each),
    state: has(scene.away, each.matter.computer.id) ? { kind: "away" } : { kind: "live" },
  });
  const mac = held(computer("mac", "mac", []));
  const others = ["studio", "pi"]
    .filter((id) => !has(scene.unheld, id))
    .map((id) => held(computer(id, id, [])));
  const all = connections(mac, others);
  const on = (id: string, source = AT_COMMIT): PlacedQuark => ({
    ...board,
    installation: `board-${id}`,
    computer: id,
    source,
  });
  const boards = {
    mac: on("mac"),
    studio: on("studio"),
    pi: scene.piAtSource ? on("pi") : on("pi", { ...AT_COMMIT, commit: "c".repeat(40) }),
  };
  const said = new Map<string, readonly PlacedQuark[]>(
    Object.entries(boards).flatMap(([id, quark]): [string, readonly PlacedQuark[]][] =>
      has(scene.unheld, id) || has(scene.unsaid, id)
        ? []
        : [[id, has(scene.without, id) ? [] : [quark]]],
    ),
  );
  const ready = {
    phase: "ready",
    run: 1,
    ui: { url: "", module: {}, port: {} },
  } as unknown as Runtime;
  const runtimes = Object.fromEntries(
    Object.values(boards).flatMap((each) =>
      has(scene.starting, each.computer) ? [] : [[each.installation, ready]],
    ),
  );
  const kept = (scene.kept ?? []).map(
    (id): KeptQuark => ({
      kept: true,
      computer: id,
      installation: `board-${id}`,
      revision: "r1",
      enabled: true,
      manifest: { id: "board", title: "Board" },
    }),
  );
  const unread = unreadOf(boards[scene.window ?? "mac"], said, runtimes, all, {
    records: added.map((each) => ({
      computer: each,
      reach: has(scene.connecting, each.id)
        ? { kind: "connecting" as const }
        : has(scene.away, each.id) || has(scene.unheld, each.id) || each.id === "nas"
          ? { kind: "unreachable" as const }
          : { kind: "connected" as const },
    })),
    asking: { adds: "link", online: true, link: true },
    kept,
  });
  return { line: spansLine(unread)?.words, unreached: unreachedOf(unread) };
}

test("each computer of another version that has a window to open is offered, one not ready or away is not", () => {
  const offered = (sources: { studio: PlacedQuark["source"]; pi: PlacedQuark["source"] }) => {
    const boards = (["studio", "pi"] as const).map(
      (id): PlacedQuark => ({
        ...board,
        rendererUrl: "/ui.js",
        installation: `board-${id}`,
        computer: id,
        source: sources[id],
      }),
    );
    const held = connections(
      reached(computer("mac", "mac", [])),
      boards.map((each) => reached(computer(each.computer, each.computer, []))),
    );
    const unread = unreadOf(
      board,
      new Map(boards.map((each) => [each.computer, [each]])),
      {},
      held,
      {
        records: added.map((each) => ({ computer: each, reach: { kind: "unreachable" as const } })),
        asking: { adds: "link", online: true, link: true },
        kept: [],
      },
    );
    return spansLine(unread)?.opens.map(({ computer: on }) => on);
  };
  const other = { ...AT_COMMIT, commit: "c".repeat(40) };
  expect(offered({ studio: AT_COMMIT, pi: other })).toEqual(["pi"]);
  expect(offered({ studio: other, pi: other })).toEqual(["studio", "pi"]);
});

const STUDIO_TOLD = { on: "studio/board-studio", name: "studio" };

test("what a window's quark is told isn't reached is what its line names at its source, the window's own when it is the one away", () => {
  // The Studio away: the line names it, and the list does, by its quark's `on`.
  expect(page({ away: ["studio"] })).toEqual({
    line: "studio isn't reachable. Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
  // All reached at its source: the line says only what isn't at it.
  expect(page()).toEqual({
    line: "Board on pi is another version. nas isn't reachable.",
    unreached: [],
  });
  // The Studio reached, its Board not ready there yet: named, and told.
  expect(page({ starting: ["studio"] })).toEqual({
    line: "Board isn't ready on studio. Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
  // The NAS is named but not told: the device knows nothing of its quarks.
  // A window of the Studio's, the Studio away: its away line says it, and its quark is told.
  expect(page({ window: "studio", away: ["studio"] })).toEqual({
    line: "Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
});

test("Matter opened while the Studio sleeps: the Board the device kept of it says it may hold the window's things", () => {
  expect(page({ unheld: ["studio"], kept: ["studio"] })).toEqual({
    line: "studio isn't reachable. Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
  // Nothing kept of it: the line names it, and nothing gives its quark's `on`.
  expect(page({ unheld: ["studio"] }).unreached).toEqual([]);
});

test("a computer on its way is told until its quarks say otherwise; the line says it only once it is away", () => {
  // Its row connecting, its connection not made yet.
  expect(page({ unheld: ["studio"], connecting: ["studio"], kept: ["studio"] })).toEqual({
    line: "Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
  // Connected, its quarks not said yet.
  expect(page({ unsaid: ["studio"], kept: ["studio"] })).toEqual({
    line: "Board on pi is another version. nas isn't reachable.",
    unreached: [STUDIO_TOLD],
  });
  // Its quarks said, with no Board: nothing of the window's there, away since too.
  expect(page({ without: ["studio"], kept: ["studio"] }).unreached).toEqual([]);
  expect(page({ away: ["studio"], without: ["studio"], kept: ["studio"] })).toEqual({
    line: "studio isn't reachable. Board on pi is another version. nas isn't reachable.",
    unreached: [],
  });
});

test("the computers not reached are in the roster's order, as useEverywhere's entries are", () => {
  // The Studio away, and the Pi, later in the roster, reached with its Board not ready.
  expect(page({ away: ["studio"], starting: ["pi"], piAtSource: true })).toEqual({
    line: "studio isn't reachable. Board isn't ready on pi. nas isn't reachable.",
    unreached: [STUDIO_TOLD, { on: "pi/board-pi", name: "pi" }],
  });
});

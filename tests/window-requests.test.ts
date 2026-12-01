import { expect, test } from "vitest";
import { closed, navigated, opened, raised, started } from "../src/renderer/window-area.ts";
import {
  PLACE_PARAMS_MOST,
  planOneAtATime,
  planOpen,
  planReusing,
} from "../src/renderer/window-requests.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { quarkWindow, reached } from "./window-fixture.ts";

/** A quark with a UI whose windows show `views`. */
const quark = (id: string, views: string[] = ["place"]): QuarkDescriptor => ({
  manifest: {
    id,
    title: id.toUpperCase(),
    version: "1.0.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    views: Object.fromEntries(views.map((view) => [view, { title: view, params: {} }])),
    description: id,
    operations: [],
  },
  installation: id,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: `/quarks/${id}` },
  rendererUrl: `app://matter/quarks/${id}/ui.js`,
});
const atlas = quark("atlas");
const notes = quark("notes");
const quarks = reached([atlas, notes]);
const north = { view: "place", params: { name: "north" } };
const open = (request: Omit<Parameters<typeof planOpen>[1], "action">, now = started([])) =>
  planOpen(now, { action: "open", ...request }, { layout: "tiles", quarks });

test("what an agent can't open is refused, saying why, and nothing changes", () => {
  const code = (plan: ReturnType<typeof planOpen>) => (plan.ok ? "planned" : plan.failure.code);
  expect(code(open({ quark: "weather" }))).toBe("UNKNOWN_QUARK");
  expect(code(open({ quark: "settings" }))).toBe("WINDOW_NOT_ALLOWED");
  expect(code(open({ quark: "atlas", placement: "top" }))).toBe("PLACEMENT_UNAVAILABLE");
  expect(code(open({ quark: "atlas", view: "map" }))).toBe("UNKNOWN_VIEW");
  // A window is named by one the quark has open, never by its id's shape.
  const notesOpen = started([quarkWindow("notes")]);
  expect(code(open({ quark: "atlas", window: "quark:notes" }, notesOpen))).toBe("UNKNOWN_WINDOW");
  expect(code(open({ quark: "atlas", window: "quark:atlas#7" }, notesOpen))).toBe("UNKNOWN_WINDOW");
  expect(code(open({ quark: "atlas", window: "settings" }, notesOpen))).toBe("WINDOW_NOT_ALLOWED");
});

test("a place holds only what the window area can save: JSON values, and at most PLACE_PARAMS_MOST of it", () => {
  const code = (plan: ReturnType<typeof planOpen>) => (plan.ok ? "planned" : plan.failure.code);
  expect(code(open({ quark: "atlas", view: "place", params: { at: new Date(0) } }))).toBe(
    "INVALID_PARAMS",
  );
  expect(code(open({ quark: "atlas", view: "place", params: { at: Number.NaN } }))).toBe(
    "INVALID_PARAMS",
  );
  const filling = (size: number) => ({
    text: "x".repeat(size - JSON.stringify({ text: "" }).length),
  });
  expect(JSON.stringify(filling(PLACE_PARAMS_MOST))).toHaveLength(PLACE_PARAMS_MOST);
  expect(code(open({ quark: "atlas", view: "place", params: filling(PLACE_PARAMS_MOST) }))).toBe(
    "planned",
  );
  expect(
    code(open({ quark: "atlas", view: "place", params: filling(PLACE_PARAMS_MOST + 1) })),
  ).toBe("INVALID_PARAMS");
});

test("a place already shown comes forward; another opens beside it; none brings the last back", () => {
  const atNorth = navigated(started([quarkWindow("atlas")]), "quark:atlas", north);
  expect(open({ quark: "atlas", ...north }, atNorth)).toMatchObject({
    ok: true,
    id: "quark:atlas",
    place: north,
  });
  expect(open({ quark: "atlas", view: "place", params: { name: "south" } }, atNorth)).toMatchObject(
    { ok: true, id: "quark:atlas#2", target: quarkWindow("atlas", 2) },
  );
  const two = opened(atNorth, quarkWindow("atlas", 2));
  const notesLast = opened(two, quarkWindow("notes"));
  expect(open({ quark: "atlas" }, notesLast)).toMatchObject({ ok: true, id: "quark:atlas#2" });
  expect(open({ quark: "atlas" })).toMatchObject({
    ok: true,
    target: quarkWindow("atlas"),
  });
});

test("a view with one window goes to the window that shows it, at any params; opens one only when none does", () => {
  const terminal = quark("terminal", ["terminals", "settings"]);
  terminal.manifest.views = {
    terminals: { title: "Terminals", params: {}, oneWindow: true },
    settings: { title: "Settings", params: {} },
  };
  const plan = (request: { view: string; params?: object }, now: Parameters<typeof planOpen>[0]) =>
    planOpen(
      now,
      { action: "open", quark: "terminal", ...request },
      { layout: "tiles", quarks: reached([terminal]) },
    );
  const one = { view: "terminals", params: { terminal: "t1" } };
  const two = { view: "terminals", params: { terminal: "t2" } };
  const settingsOpen = navigated(started([quarkWindow("terminal")]), "quark:terminal", {
    view: "settings",
    params: {},
  });
  // None of the view open (another view's window is no place for it): one opens.
  expect(plan(one, settingsOpen)).toMatchObject({ ok: true, id: "quark:terminal#2", place: one });
  // Open at another terminal: that window goes there, and no second opens.
  const atOne = navigated(
    opened(settingsOpen, quarkWindow("terminal", 2)),
    "quark:terminal#2",
    one,
  );
  expect(plan(two, atOne)).toMatchObject({ ok: true, id: "quark:terminal#2", place: two });
  // A view without it opens beside a window at other params, as before.
  const atDefault = navigated(atOne, "quark:terminal", { view: "settings", params: { tab: "a" } });
  expect(plan({ view: "settings", params: { tab: "b" } }, atDefault)).toMatchObject({
    ok: true,
    id: "quark:terminal#3",
  });
});

test("the quark itself is its window at its first view, wherever its other windows are", () => {
  const projects = quark("projects", ["projects", "agent"]);
  const plan = (now: Parameters<typeof planOpen>[0]) =>
    planOpen(
      now,
      { action: "open", quark: "projects" },
      { layout: "tiles", quarks: reached([projects]) },
    );
  // Only an agent's own window shows: the quark's own opens beside it.
  const agentOnly = navigated(started([quarkWindow("projects")]), "quark:projects", {
    view: "agent",
    params: { project: "p1" },
  });
  expect(plan(agentOnly)).toMatchObject({ ok: true, id: "quark:projects#2" });
  // One at its first view comes forward, whatever it shows there.
  const both = navigated(opened(agentOnly, quarkWindow("projects", 2)), "quark:projects#2", {
    view: "projects",
    params: { project: "p1" },
  });
  expect(plan(opened(both, quarkWindow("projects")))).toMatchObject({
    ok: true,
    id: "quark:projects#2",
  });
  // A new one opens at its first view, wherever a closed window of that number was.
  const reopened = plan(closed(agentOnly, "quark:projects", { shown: [] }));
  expect(reopened).toMatchObject({
    ok: true,
    id: "quark:projects",
    place: { view: "projects", params: {} },
  });
});

test("a place picked from the palette moves the quark's active window there, or the one used last, and opens one only where none shows", () => {
  const pick = (name: string, now: Parameters<typeof planReusing>[0]) =>
    planReusing(
      now,
      { action: "open", quark: "atlas", view: "place", params: { name } },
      { layout: "tiles", quarks },
    );
  const south = { view: "place", params: { name: "south" } };
  const two = navigated(
    navigated(
      started([quarkWindow("atlas"), quarkWindow("atlas", 2), quarkWindow("notes")]),
      "quark:atlas",
      north,
    ),
    "quark:atlas#2",
    south,
  );
  const east = { view: "place", params: { name: "east" } };
  // The active one is the quark's: it goes to the place, and nothing opens.
  expect(pick("east", raised(two, "quark:atlas"))).toEqual(
    expect.objectContaining({ ok: true, target: "quark:atlas", id: "quark:atlas", place: east }),
  );
  // Another quark's is active: the quark's window used last goes there.
  const notesActive = raised(raised(raised(two, "quark:atlas#2"), "quark:atlas"), "quark:notes");
  expect(pick("east", notesActive)).toMatchObject({ ok: true, target: "quark:atlas" });
  expect(pick("east", raised(raised(two, "quark:atlas"), "quark:atlas#2"))).toMatchObject({
    ok: true,
    target: "quark:atlas#2",
    place: east,
  });
  // One already there comes forward rather than another going there too.
  expect(pick("south", raised(two, "quark:atlas"))).toMatchObject({
    ok: true,
    target: "quark:atlas#2",
  });
  // None of its windows shows: one opens.
  const notesOnly = started([quarkWindow("notes")]);
  expect(pick("east", notesOnly)).toMatchObject({
    ok: true,
    target: quarkWindow("atlas"),
    place: east,
  });
});

test("one window at a time, a quark's tile brings the window it has forward, wherever it is; with none it opens one as ever", () => {
  const projects = quark("projects", ["projects", "agent"]);
  const tile = (now: Parameters<typeof planOneAtATime>[0]) =>
    planOneAtATime(
      now,
      { action: "open", quark: "projects" },
      { layout: "tiles", quarks: reached([projects]) },
    );
  // Its window shows an agent's place: pressed again, the tile goes back to it.
  const inAThread = navigated(started([quarkWindow("projects")]), "quark:projects", {
    view: "agent",
    params: { project: "p1" },
  });
  expect(tile(inAThread)).toEqual({
    ok: true,
    quark: expect.anything(),
    target: "quark:projects",
    id: "quark:projects",
  });
  // A place still opens where it is shown, as anywhere.
  expect(
    planOneAtATime(
      inAThread,
      { action: "open", quark: "projects", view: "projects", params: {} },
      { layout: "tiles", quarks: reached([projects]) },
    ),
  ).toMatchObject({ ok: true, id: "quark:projects#2" });
  // None open: one opens.
  expect(tile(started([]))).toMatchObject({ ok: true, id: "quark:projects" });
});

test("one window at a time, a tile whose quark runs on two computers brings forward its window on either, before choosing a computer to open on", () => {
  const STUDIO = "00000000-0000-4000-8000-0000000000aa";
  const projects = quark("projects", ["projects", "agent"]);
  const both = {
    quarks: [...reached([projects]).quarks, ...reached([projects], STUDIO).quarks],
    computers: new Set(
      [reached([]).computers, reached([], STUDIO).computers].flatMap((each) => [...each]),
    ),
  };
  // Its only window is Studio's, at an agent's place.
  const onStudio = navigated(started([quarkWindow("projects", 1, STUDIO)]), "quark:projects", {
    view: "agent",
    params: { project: "p1" },
  });
  expect(
    planOneAtATime(
      onStudio,
      { action: "open", quark: "projects" },
      { layout: "tiles", quarks: both },
    ),
  ).toMatchObject({ ok: true, target: "quark:projects", id: "quark:projects" });
});

import { expect, test } from "vitest";
import { backgroundChoices } from "../src/renderer/backgrounds.tsx";
import {
  appearanceAfter,
  appearanceEntries,
  matterEntries,
  quarkEntries,
} from "../src/renderer/palette/entries.ts";
import { scoreEntries } from "../src/renderer/palette/rank.ts";
import { SHOWN_NOW } from "../src/renderer/shell/settings.ts";
import type { ThemeRecord } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";

/** A quark that brings backgrounds, as its manifest names them. */
const bringing = (id: string, title: string, backgrounds: { name: string; title: string }[]) =>
  ({
    installation: `inst-${id}`,
    enabled: true,
    status: "ready",
    source: { kind: "marketplace" },
    manifest: { id, title, version: "1.0.0", backgrounds },
  }) as unknown as QuarkDescriptor;

const [tokyo, latte] = appearanceSnapshot().themes as readonly [ThemeRecord, ThemeRecord];
const brought: ThemeRecord = {
  ...latte,
  id: "skies/dusk",
  name: "Dusk",
  source: "quark",
  quark: { id: "skies", title: "Skies" },
};

test("each installed theme and background is an item that uses it, with the quark that brings it", () => {
  const backgrounds = backgroundChoices([
    bringing("skies", "Skies", [{ name: "starfield", title: "Starfield" }]),
  ]);
  const entries = appearanceEntries([tokyo, brought], backgrounds);
  expect(
    entries.map(({ id, section, title, kind, detail }) => [id, section, title, kind, detail]),
  ).toEqual([
    ["theme:tokyo-night", "items", "Tokyo Night", "Theme", undefined],
    ["theme:skies/dusk", "items", "Dusk", "Theme", "Skies"],
    ["background:skies/starfield", "items", "Starfield", "Background", "Skies"],
    ["background:none", "items", "No background", "Background", undefined],
  ]);
  expect(entries[1]?.actions).toEqual([
    { id: "use", title: "Use", target: { kind: "theme", theme: "skies/dusk" } },
  ]);
  expect(entries[2]?.actions[0]?.target).toEqual({
    kind: "background",
    background: { quark: "skies", name: "starfield" },
  });
  expect(entries[3]?.actions[0]?.target).toEqual({ kind: "background", background: null });
  // A theme is found by its mode too.
  expect(entries[0]?.keywords).toEqual(["Dark"]);
});

test("a theme or background of a quark Matter ships names no quark, so typing that quark's name finds its page", () => {
  const shipped = { ...bringing("appearance", "Appearance", [{ name: "space", title: "Space" }]) };
  const own = { ...shipped, source: { kind: "matter" } } as unknown as QuarkDescriptor;
  const theirs: ThemeRecord = { ...brought, quark: { id: "appearance", title: "Appearance" } };
  const entries = appearanceEntries([theirs], backgroundChoices([own]), new Set(["appearance"]));
  expect(entries.map((entry) => entry.detail)).toEqual([undefined, undefined, undefined]);
  const found = scoreEntries(
    [...matterEntries([], false, true, SHOWN_NOW), ...entries],
    "appearance",
    {
      uses: new Map(),
      now: 0,
    },
  ).map(({ entry }) => entry.id);
  // Its page first, with the settings on it; no theme or background.
  expect(found[0]).toBe("settings:appearance");
  expect(found.filter((id) => /^(theme|background):/.test(id))).toEqual([]);
});

test("a background names its quark beside another's, unless that quark comes with Matter", () => {
  const own = {
    ...bringing("appearance", "Appearance", [{ name: "space", title: "Space" }]),
    source: { kind: "matter" },
  } as unknown as QuarkDescriptor;
  const theirs = bringing("deep-time", "Deep time", [{ name: "milky-way", title: "Milky Way" }]);
  expect(backgroundChoices([own, theirs]).map(({ label }) => label)).toEqual([
    "Space",
    "Milky Way · Deep time",
  ]);
  expect(backgroundChoices([theirs]).map(({ label }) => label)).toEqual(["Milky Way"]);
});

test("each of Matter's settings is found by its words, and opens its row in Settings", () => {
  const entries = matterEntries([], false, true, SHOWN_NOW);
  const found = (query: string) =>
    scoreEntries(entries, query, { uses: new Map(), now: 0 }).map(({ entry }) => entry.id);
  // By its name, and by a word it never shows: a synonym, or one of its choices.
  expect(found("galaxy")).toEqual(["setting:markSize"]);
  expect(found("24-hour")).toEqual(["setting:timeFormat"]);
  expect(found("chime")).toEqual(["setting:sound"]);
  // Never by its help, which its row doesn't show: "Galaxy size" says
  // "Matter's mark". t-e-r-m runs through "Time format" but is no word of it;
  // "About", "Connect another agent" and "On this computer" are found by their word "terminal".
  expect(found("matter")).not.toContain("setting:markSize");
  expect(found("term")).toEqual(["settings:about", "setting:connect", "setting:commands"]);
  const time = entries.find((entry) => entry.id === "setting:timeFormat");
  expect([time?.kind, time?.detail]).toEqual(["Setting", "General"]);
  expect(time?.actions[0]?.target).toEqual({
    kind: "settings",
    target: { page: "general", setting: "timeFormat" },
    on: SHOWN_NOW,
  });
});

test("a setting named as its page is found once, as that page", () => {
  const found = scoreEntries(matterEntries([], false, true, SHOWN_NOW), "schedules", {
    uses: new Map(),
    now: 0,
  }).map(({ entry }) => entry.title);
  expect(found.filter((title) => title === "Schedules")).toEqual(["Schedules"]);
});

test("with no background installed there is no No background to choose", () => {
  const entries = appearanceEntries([tokyo], []);
  expect(entries.some((entry) => entry.kind === "Background")).toBe(false);
});

test("a theme's or background's entry changes that one choice of the person's appearance, and nothing else", () => {
  const { appearance } = appearanceSnapshot();
  const chosen = { ...appearance, backdrop: { quark: "skies", name: "starfield" }, font: "mono" };
  // Dusk is of the same mode as the theme chosen: nothing else changes.
  const skies = [tokyo, { ...tokyo, id: "skies/dusk", name: "Dusk" }] as const;
  expect(appearanceAfter(chosen, { kind: "theme", theme: "skies/dusk" }, skies)).toEqual({
    ...chosen,
    theme: "skies/dusk",
  });
  expect(appearanceAfter(chosen, { kind: "background", background: null }, skies)).toEqual({
    ...chosen,
    backdrop: null,
  });
  expect(
    appearanceAfter(
      chosen,
      { kind: "background", background: { quark: "skies", name: "aurora" } },
      skies,
    ),
  ).toEqual({ ...chosen, backdrop: { quark: "skies", name: "aurora" } });
});

test("compact offers no arrangement: one window is drawn whatever the arrangement", () => {
  const layouts = (compact: boolean) =>
    matterEntries([], compact, true, SHOWN_NOW).filter((entry) =>
      entry.id.startsWith("matter:layout:"),
    ).length;
  expect(layouts(false)).toBe(5);
  expect(layouts(true)).toBe(0);
});

test("where nothing hovers and the pointer is coarse, the palette offers no setting only about keys", () => {
  const titles = (keyless: boolean) =>
    matterEntries([], false, true, SHOWN_NOW, keyless).map((entry) => entry.title);
  expect(titles(false)).toEqual(expect.arrayContaining(["Shortcuts", "Matter's menu"]));
  expect(titles(true)).not.toContain("Shortcuts");
  expect(titles(true)).not.toContain("Matter's menu");
});

/** Computers' quarks, each with a window, at the version each has. */
const on = (id: string, name: string, quarks: readonly Partial<QuarkDescriptor>[]) => ({
  computer: { id, name, icon: "laptop" as const },
  quarks: quarks as QuarkDescriptor[],
});
const copy = (id: string, more: Partial<QuarkDescriptor> = {}): QuarkDescriptor =>
  ({
    installation: `inst-${id}`,
    enabled: true,
    status: "ready",
    source: { kind: "folder", path: `/quarks/${id}` },
    manifest: { id, title: id, version: "1.0.0", window: { width: 1, height: 1 } },
    ...more,
  }) as unknown as QuarkDescriptor;
/** Each row as it reads, with where its first action goes. */
const read = (entries: ReturnType<typeof quarkEntries>) =>
  entries.map(({ title, detail, computerIcon, actions: [{ target }] }) => [
    title,
    detail,
    computerIcon,
    target.kind === "quark" || target.kind === "settings" ? [target.kind, target] : target.kind,
  ]);

test("each computer's copy of a quark is a row that opens it there, whatever its version, its computer named where several have it and where the person isn't at it", () => {
  const entries = quarkEntries(
    [
      on("mac", "Mac", [copy("chess"), copy("notes")]),
      on("studio", "Studio", [
        copy("chess", { source: { kind: "folder", path: "/elsewhere" } as never }),
        copy("music"),
        copy("headless", { manifest: { id: "headless", title: "headless" } as never }),
      ]),
    ],
    (computer) => computer !== "mac",
  );
  expect(read(entries)).toEqual([
    ["chess", "Mac", "laptop", ["quark", { kind: "quark", quark: "chess", computer: "mac" }]],
    ["notes", undefined, undefined, ["quark", { kind: "quark", quark: "notes", computer: "mac" }]],
    ["chess", "Studio", "laptop", ["quark", { kind: "quark", quark: "chess", computer: "studio" }]],
    ["music", "Studio", "laptop", ["quark", { kind: "quark", quark: "music", computer: "studio" }]],
  ]);
  // Every row is one of its own, and the computer's name finds its copy.
  expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
  const found = scoreEntries(entries, "chess studio", { uses: new Map(), now: 0 });
  expect(found.map(({ entry }) => entry.detail)).toEqual(["Studio"]);
});

test("a copy that is off on its computer opens its settings there", () => {
  const [entry] = quarkEntries(
    [on("studio", "Studio", [copy("chess", { enabled: false })])],
    () => false,
  );
  expect(entry?.unavailable).toBe("Off");
  expect(entry?.actions.map(({ target }) => target)).toEqual([
    { kind: "settings", target: { quark: "chess" }, on: { computer: "studio" } },
  ]);
});

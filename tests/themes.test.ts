import { readFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, test } from "vitest";
import { keptCatalogue } from "../src/renderer/appearance.ts";
import {
  GLASS_DENSITY_MIN,
  parsePalette,
  type ThemeCatalogue,
  themeVariables,
} from "../src/sdk/appearance.ts";
import { contrast, hueOf, mix, ratio } from "../src/sdk/color.ts";
import { loadThemes } from "../src/server/themes.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** Matter's own theme and the fixtures', each folder of a `colors.toml`. */
const THEME_FOLDERS = ["src/themes", "tests/fixtures/themes"];

test("Matter's theme and the fixtures' parse and derive readable roles", async () => {
  const files = (
    await Promise.all(
      THEME_FOLDERS.map(async (folder) =>
        (await readdir(folder)).map((id) => ({ id, file: join(folder, id, "colors.toml") })),
      ),
    )
  ).flat();
  for (const { id, file } of files) {
    const palette = parsePalette(readFileSync(file, "utf8"));
    const roles = themeVariables(palette);
    const window = roles["--matter-window"];
    const raised = roles["--matter-raised"];
    const text = roles["--matter-text"];
    // A floor never exceeds what the theme's own text reaches.
    const floor = (value: number, background: string) =>
      Math.min(value, contrast(text, background));
    expect(roles["--matter-backdrop"], id).toBe(palette.darker_background);
    expect(window, id).toBe(palette.background);
    expect(contrast(roles["--matter-text-secondary"], raised), id).toBeGreaterThanOrEqual(
      floor(60, raised),
    );
    expect(contrast(roles["--matter-text-faint"], raised), id).toBeGreaterThanOrEqual(
      floor(45, raised),
    );
    expect(contrast(roles["--matter-accent"], window), id).toBeGreaterThanOrEqual(
      floor(45, window),
    );
    expect(contrast(roles["--matter-on-accent"], roles["--matter-accent"]), id).toBeGreaterThan(45);
    for (const status of ["ok", "warn", "danger", "info"] as const)
      expect(
        contrast(roles[`--matter-${status}`], window),
        `${id} ${status}`,
      ).toBeGreaterThanOrEqual(floor(45, window));
  }
});

/** Every theme Matter ships: its own, and the Appearance quark's it comes with. */
const SHIPPED = ["src/themes", "quarks/appearance/themes"];
/** The roles text is written in. */
const TEXT_ROLES = [
  "--matter-text",
  "--matter-text-strong",
  "--matter-text-secondary",
  "--matter-text-faint",
  "--matter-accent",
  "--matter-ok",
  "--matter-warn",
  "--matter-danger",
  "--matter-info",
  "--matter-hue-1",
  "--matter-hue-2",
  "--matter-hue-3",
  "--matter-hue-4",
  "--matter-hue-5",
  "--matter-hue-6",
] as const;

test("every shipped light theme keeps warning, danger and success colourful and in their status hue", async () => {
  for (const folder of SHIPPED)
    for (const id of await readdir(folder)) {
      const palette = parsePalette(readFileSync(join(folder, id, "colors.toml"), "utf8"));
      if (palette.mode !== "light") continue;
      const roles = themeVariables(palette);
      for (const [status, from, to] of [
        ["warn", 45, 100],
        ["danger", 345, 45],
        ["ok", 100, 170],
      ] as const) {
        const color = roles[`--matter-${status}`];
        const { hue, chroma } = hueOf(color);
        expect(chroma, `${id} ${status} chroma`).toBeGreaterThanOrEqual(0.04);
        expect(
          from <= to ? hue >= from && hue <= to : hue >= from || hue <= to,
          `${id} ${status} hue ${hue}`,
        ).toBe(true);
        expect(ratio(color, palette.background), `${id} ${status} contrast`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
});

test("every text role of every shipped theme is readable as drawn: solid, raised, and through the thinnest glass over the sky, raised there too", async () => {
  const themes = (
    await Promise.all(
      SHIPPED.map(async (folder) =>
        (await readdir(folder)).map((id) => ({ id, file: join(folder, id, "colors.toml") })),
      ),
    )
  ).flat();
  expect(themes.length).toBeGreaterThan(20);
  for (const { id, file } of themes) {
    const roles = themeVariables(parsePalette(readFileSync(file, "utf8")));
    const text = roles["--matter-text"];
    // The window colour at the lowest density over the backdrop's sky.
    const glass = mix(roles["--matter-window"], roles["--matter-backdrop"], GLASS_DENSITY_MIN);
    const surfaces = {
      window: roles["--matter-window"],
      raised: roles["--matter-raised"],
      glass,
      // A sidebar's tint (raised's) over that glass.
      "raised glass": mix(text, glass, 0.06),
    };
    for (const [name, under] of Object.entries(surfaces))
      for (const role of TEXT_ROLES)
        expect(ratio(roles[role], under), `${id} ${role} on ${name}`).toBeGreaterThanOrEqual(
          Math.min(4.5, ratio(text, under)),
        );
    // The quietest text is never louder than the next.
    expect(contrast(roles["--matter-text-faint"], surfaces.raised), id).toBeLessThanOrEqual(
      contrast(roles["--matter-text-secondary"], surfaces.raised),
    );
    // Each status is a color of its own.
    const statuses = (["ok", "warn", "danger", "info"] as const).map((s) => roles[`--matter-${s}`]);
    expect(new Set(statuses).size, `${id} statuses`).toBe(4);
  }
});

test("every shipped theme tints a diff's added and removed lines in its own green and red, calm on any panel, with text on them readable", async () => {
  const themes = (
    await Promise.all(
      SHIPPED.map(async (folder) =>
        (await readdir(folder)).map((id) => ({ id, file: join(folder, id, "colors.toml") })),
      ),
    )
  ).flat();
  expect(themes.length).toBeGreaterThan(20);
  const inWindow = (hue: number, [from, to]: readonly [number, number]) =>
    from <= to ? hue >= from && hue <= to : hue >= from || hue <= to;
  for (const { id, file } of themes) {
    const roles = themeVariables(parsePalette(readFileSync(file, "utf8")));
    const text = roles["--matter-text"];
    for (const [role, hues] of [
      ["--matter-added", [100, 170]],
      ["--matter-removed", [345, 45]],
    ] as const) {
      const tint = roles[role];
      // A colour and its share over the panel: #rrggbbaa.
      expect(tint, `${id} ${role}`).toMatch(/^#[0-9a-f]{8}$/);
      const color = tint.slice(0, 7);
      const share = Number.parseInt(tint.slice(7), 16) / 255;
      expect(inWindow(hueOf(color).hue, hues), `${id} ${role} hue`).toBe(true);
      for (const panel of ["--matter-sunken", "--matter-window", "--matter-raised"] as const) {
        const line = mix(color, roles[panel], share);
        // It reads as a colour, where a grey token's tint was a grey.
        expect(hueOf(line).chroma, `${id} ${role} on ${panel}`).toBeGreaterThan(0.012);
        expect(ratio(text, line), `${id} text on ${role} over ${panel}`).toBeGreaterThanOrEqual(
          Math.min(4.5, ratio(text, roles[panel])),
        );
      }
    }
  }
});

test("a status slot holding another hue, or none, takes Matter's own color for that status", async () => {
  // This theme's "red" slot holds a green; White's slots are all greys.
  const hackerman = themeVariables(
    parsePalette(readFileSync("tests/fixtures/themes/hackerman/colors.toml", "utf8")),
  );
  const white = themeVariables(
    parsePalette(readFileSync("quarks/appearance/themes/white/colors.toml", "utf8")),
  );
  const hue = (color: string) => hueOf(color).hue;
  for (const roles of [hackerman, white]) {
    const danger = hue(roles["--matter-danger"]);
    expect(danger >= 345 || danger <= 45).toBe(true);
    expect(roles["--matter-danger"]).not.toBe(roles["--matter-text-secondary"]);
  }
  expect(hue(white["--matter-warn"])).toBeGreaterThanOrEqual(45);
  expect(hue(white["--matter-warn"])).toBeLessThanOrEqual(100);
  expect(hue(white["--matter-info"])).toBeGreaterThanOrEqual(175);
  expect(hue(white["--matter-info"])).toBeLessThanOrEqual(290);
});

test("Matter's own themes and each quark's are read, and one that can't be is reported, not used", async () => {
  const root = await tempFolder("themes");
  const builtIn = join(root, "built-in");
  const quark = join(root, "quark");
  const palette = await readFile("tests/fixtures/themes/nord/colors.toml", "utf8");
  await mkdir(join(builtIn, "nord"), { recursive: true });
  await writeFile(join(builtIn, "nord", "colors.toml"), palette);
  await mkdir(join(builtIn, "broken"), { recursive: true });
  await writeFile(join(builtIn, "broken", "colors.toml"), 'mode = "dark"\naccent = red\n');
  await mkdir(join(quark, "nord"), { recursive: true });
  await writeFile(
    join(quark, "nord", "colors.toml"),
    palette.replace(/^accent = ".*"$/m, 'accent = "#123456"'),
  );
  const dawn = { id: "dawn", title: "Dawn", directory: quark, names: ["nord", "gone"] };
  const read = Option.getOrUndefined(await Effect.runPromise(loadThemes(builtIn, [dawn])));
  expect(read?.themes.map(({ id, source, palette }) => [id, source, palette.accent])).toEqual([
    ["nord", "built-in", expect.not.stringMatching("#123456")],
    ["dawn/nord", "quark", "#123456"],
  ]);
  expect(read?.notices).toEqual([expect.stringMatching(/broken/i), expect.stringMatching(/gone/i)]);
  // Folders with no theme that can be read give no list at all, never an empty one.
  await rm(join(builtIn, "nord"), { recursive: true });
  expect(Option.isNone(await Effect.runPromise(loadThemes(builtIn)))).toBe(true);
});

test("the catalogue main sends again keeps every theme that reads the same, so none is painted anew", () => {
  const { themes, notices } = appearanceSnapshot();
  const shown: ThemeCatalogue = { themes, notices };
  // What main sends after a quark change: the same values, in new objects.
  const again = (): ThemeCatalogue => structuredClone(shown);
  expect(keptCatalogue(shown, again())).toBe(shown);

  // Another theme changed: the one painted is still the same object.
  const [night, ...others] = again().themes;
  const recoloured: ThemeCatalogue = {
    themes: [
      night,
      ...others.map((theme) => ({ ...theme, palette: { ...theme.palette, accent: "#123456" } })),
    ],
    notices: [],
  };
  const kept = keptCatalogue(shown, recoloured);
  expect(kept.themes[0]).toBe(shown.themes[0]);
  expect(kept.themes[1]?.palette.accent).toBe("#123456");

  // A notice alone leaves every theme as it was.
  const noticed = keptCatalogue(shown, { ...again(), notices: ["A theme can't be read."] });
  expect(noticed.notices).toEqual(["A theme can't be read."]);
  expect(noticed.themes).toBe(shown.themes);
});

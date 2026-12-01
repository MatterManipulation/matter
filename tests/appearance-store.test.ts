import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Appearance } from "../src/home/appearance.ts";
import { homeServices } from "../src/home/services.ts";
import { DEFAULT_APPEARANCE, type Appearance as Look } from "../src/sdk/appearance.ts";
import { appearanceSnapshot, loadThemes } from "../src/server/themes.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const FILE = "appearance.json";
const tempHome = Effect.promise(() => tempFolder("appearance"));
/** The look as a Matter starting on `home` now reads it. */
const saved = (home: string) =>
  Appearance.use((appearance) => appearance.current).pipe(
    Effect.provide(onHome(home, Appearance.layer)),
  );
const save = (home: string, look: Look) =>
  Appearance.use((appearance) => appearance.save(look)).pipe(
    Effect.provide(onHome(home, Appearance.layer)),
  );
/** What the window paints its first frame from, on Matter's own themes. */
const snapshot = (home: string) =>
  Effect.gen(function* () {
    const themes = yield* loadThemes(resolve("src/themes"));
    if (Option.isNone(themes))
      return yield* Effect.die(new Error("Matter's own themes weren't read"));
    return appearanceSnapshot(yield* saved(home), themes.value);
  });
const write = (home: string, text: string) =>
  Effect.promise(() => writeFile(join(home, FILE), text));

it.effect("a home with no saved appearance uses the defaults", () =>
  Effect.gen(function* () {
    expect(yield* snapshot(yield* tempHome)).toMatchObject({
      appearance: DEFAULT_APPEARANCE,
      notices: [],
    });
  }),
);

it.effect(
  "an appearance that can't be read paints the defaults and says so, the file left as it is until a new choice is saved",
  () =>
    Effect.gen(function* () {
      const home = yield* tempHome;
      yield* write(home, "{not json");
      const read = yield* saved(home);
      expect(read.appearance).toEqual(DEFAULT_APPEARANCE);
      expect(read.unread?.code).toBe("HOME_FILE_UNREADABLE");
      expect((yield* snapshot(home)).notices).toEqual([
        expect.stringContaining("can't read your appearance"),
      ]);
      expect(yield* Effect.promise(() => readFile(join(home, FILE), "utf8"))).toBe("{not json");
      // Matter starts all the same: every owner of the home's files opens.
      yield* Effect.provide(Effect.void, onHome(home, homeServices));
      yield* save(home, { ...DEFAULT_APPEARANCE, density: "compact" });
      expect(yield* saved(home)).toEqual({
        appearance: { ...DEFAULT_APPEARANCE, density: "compact" },
      });
    }),
);

it.effect("a missing theme is kept through other changes and reported until it returns", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    yield* save(home, { ...DEFAULT_APPEARANCE, theme: "gone", density: "compact" });
    const shown = yield* snapshot(home);
    expect(shown.appearance).toEqual({ ...DEFAULT_APPEARANCE, theme: "gone", density: "compact" });
    expect(shown.notices).toEqual([expect.stringContaining("Your theme isn't available")]);
  }),
);

it.effect("a font that is no longer in the catalogue is kept and reported", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    yield* save(home, { ...DEFAULT_APPEARANCE, font: "gone" });
    const shown = yield* snapshot(home);
    expect(shown.appearance.font).toBe("gone");
    expect(shown.notices).toEqual([expect.stringContaining("Your font isn't available")]);
  }),
);

it.effect("an appearance saved in another shape isn't read as one", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const { mark: _mark, ...other } = DEFAULT_APPEARANCE;
    yield* write(home, JSON.stringify({ ...other, theme: "nord" }));
    expect(yield* saved(home)).toMatchObject({
      appearance: DEFAULT_APPEARANCE,
      unread: { code: "HOME_FILE_UNREADABLE" },
    });
  }),
);

it.effect("a mark saved as a named size is refused as unreadable, while a width round-trips", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const chosen = { ...DEFAULT_APPEARANCE, theme: "nord", density: "compact" as const };
    for (const size of ["small", "medium", "large"] as const) {
      yield* write(home, JSON.stringify({ ...chosen, mark: { size } }));
      expect(yield* saved(home)).toMatchObject({
        appearance: DEFAULT_APPEARANCE,
        unread: { code: "HOME_FILE_UNREADABLE" },
      });
    }
    yield* save(home, { ...chosen, mark: { size: 52 } });
    const written = yield* Effect.promise(() => readFile(join(home, FILE), "utf8"));
    expect(JSON.parse(written).mark).toEqual({ size: 52 });
    expect(yield* saved(home)).toEqual({ appearance: { ...chosen, mark: { size: 52 } } });
  }),
);

it.effect(
  "a background is kept as the quark and name chosen, and one saved as a bare string isn't read",
  () =>
    Effect.gen(function* () {
      const home = yield* tempHome;
      const backdrop = { quark: "skies", name: "dawn" };
      yield* save(home, { ...DEFAULT_APPEARANCE, backdrop });
      expect((yield* saved(home)).appearance.backdrop).toEqual(backdrop);
      yield* write(home, JSON.stringify({ ...DEFAULT_APPEARANCE, backdrop: "sky" }));
      expect((yield* saved(home)).unread?.code).toBe("HOME_FILE_UNREADABLE");
    }),
);

it.effect("glass settings are kept as saved, and refused out of range", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const glass = { blur: 3, brightness: 1.5, saturation: 1.1, density: 0.42 };
    yield* save(home, { ...DEFAULT_APPEARANCE, glass });
    expect((yield* saved(home)).appearance.glass).toEqual(glass);
    const refused = yield* Effect.flip(
      save(home, { ...DEFAULT_APPEARANCE, glass: { ...glass, blur: 40 } }),
    );
    expect(refused.code).toBe("HOME_RECORD_INVALID");
    expect((yield* saved(home)).appearance.glass).toEqual(glass);
  }),
);

it.effect("zoom is kept beside density, omitted at actual size, and refused out of range", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const setZoom = (level: number) =>
      Appearance.use((appearance) => appearance.setZoom(level)).pipe(
        Effect.provide(onHome(home, Appearance.layer)),
      );
    yield* setZoom(0.5);
    expect((yield* saved(home)).appearance.zoom).toBe(0.5);
    const raw = JSON.parse(yield* Effect.promise(() => readFile(join(home, FILE), "utf8")));
    expect(raw.zoom).toBe(0.5);
    const refused = yield* Effect.flip(setZoom(99));
    expect(refused.code).toBe("HOME_RECORD_INVALID");
    expect((yield* saved(home)).appearance.zoom).toBe(0.5);
    yield* setZoom(0);
    expect((yield* saved(home)).appearance.zoom).toBeUndefined();
    const reset = JSON.parse(yield* Effect.promise(() => readFile(join(home, FILE), "utf8")));
    expect("zoom" in reset).toBe(false);
    // An unreadable zoom in the file leaves the file untouched and reports unreadable.
    const bad = JSON.stringify({ ...DEFAULT_APPEARANCE, zoom: 99 });
    yield* write(home, bad);
    expect(yield* saved(home)).toMatchObject({
      appearance: DEFAULT_APPEARANCE,
      unread: { code: "HOME_FILE_UNREADABLE" },
    });
    expect(yield* Effect.promise(() => readFile(join(home, FILE), "utf8"))).toBe(bad);
  }),
);

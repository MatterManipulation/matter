import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { Appearance } from "../src/home/appearance.ts";
import { startHome } from "../src/home/home-format.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import { FIRST_OPEN } from "../src/sdk/onboarding.ts";
import { type Handled, registerDoorHandlers } from "../src/server/door-handlers.ts";
import { owners } from "./main-owners.ts";
import { tempFolder } from "./temp-folder.ts";
import { heardOn, testSides } from "./test-connection.ts";

const look = { ...DEFAULT_APPEARANCE, density: "compact" } as const;
const cases = [
  ["appearance", look, expect.objectContaining({ appearance: look })],
  ["onboarding", { ...FIRST_OPEN, greeted: true }, { ...FIRST_OPEN, greeted: true }],
  ["person", { name: "  Ada  " }, { name: "Ada" }],
  ["viewPreferences", { timeFormat: "24h" }, { ok: true, preferences: { timeFormat: "24h" } }],
  ["agentPreferences", { resume: false }, { ok: true, preferences: { resume: false } }],
] as const;

const pages = Effect.gen(function* () {
  const connections = yield* Connections;
  const first = testSides();
  const second = testSides();
  const page = yield* connections.open("window", first.sides);
  yield* connections.open({ device: "a-device" }, second.sides);
  const door = makeDoor<Handled>(() => {});
  yield* registerDoorHandlers(door);
  return {
    ask: (path: string, ...args: unknown[]) => door.dispatch(page, path, args),
    heard: (path: string) => [heardOn(first.heard, path), heardOn(second.heard, path)],
  };
});

for (const [store, input, kept] of cases) {
  it.effect(`${store} saves its whole value and tells both connections once`, () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("settings-pushes"));
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const { ask, heard } = yield* pages;
        expect(yield* ask(`matter.${store}.save`, input)).toMatchObject({ ok: true });
        expect(heard(`matter.${store}.onChange`)).toEqual([[[kept]], [[kept]]]);
      }).pipe(Effect.provide(layer));
    }),
  );
}

it.effect("an appearance save in main is on disk when both connections hear it", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("settings-pushes"));
    const { layer } = yield* Effect.promise(() => owners(home));
    yield* Effect.gen(function* () {
      const connections = yield* Connections;
      const savedOnDisk: unknown[] = [];
      for (const kind of ["window", { device: "a-device" }] as const) {
        yield* connections.open(kind, {
          ...testSides().sides,
          send: (path) => {
            if (path === "matter.appearance.onChange")
              savedOnDisk.push(JSON.parse(readFileSync(join(home, "appearance.json"), "utf8")));
            return true;
          },
        });
      }
      yield* Appearance.use((appearance) => appearance.save(look));
      expect(savedOnDisk).toEqual([look, look]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect(
  "a refused preference save tells neither connection and Restore defaults tells both",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("settings-pushes"));
      yield* Effect.promise(async () => {
        startHome(home);
        await writeFile(join(home, "view-preferences.json"), "bad JSON");
      });
      const { layer } = yield* Effect.promise(() => owners(home));
      yield* Effect.gen(function* () {
        const { ask, heard } = yield* pages;
        const path = "matter.viewPreferences.onChange";
        expect(yield* ask("matter.viewPreferences.save", { notify: "off" })).toMatchObject({
          ok: false,
          failure: { code: "PREFERENCES_UNREADABLE" },
        });
        expect(heard(path)).toEqual([[], []]);
        expect(yield* ask("matter.viewPreferences.restoreDefaults")).toEqual({
          ok: true,
          value: { ok: true, preferences: {} },
        });
        const kept = [{ ok: true, preferences: {} }];
        expect(heard(path)).toEqual([[kept], [kept]]);
        // The computer's half read all along, and heard nothing of it.
        expect(heard("matter.agentPreferences.onChange")).toEqual([[], []]);
      }).pipe(Effect.provide(layer));
    }),
);

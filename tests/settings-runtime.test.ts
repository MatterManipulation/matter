import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { quarkSettings } from "../src/quark-host/quark-settings.ts";
import { quarkState } from "../src/quark-host/quark-state.ts";
import { State } from "../src/sdk/backend/services.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import type { AnyMethodRef, AnyStateRef } from "../src/sdk/service.ts";
import { settingsService } from "../src/sdk/settings.ts";
import { runQuark } from "../src/testing/index.ts";
import definition from "./fixtures/settings-probe/src/index.ts";
import { Probe, settings, unlisted } from "./fixtures/settings-probe/src/service.ts";
import { loadInstalledQuarks } from "./home.ts";

const hook = settingsService(settings) as unknown as {
  compact: AnyStateRef;
  color: AnyStateRef;
  set: AnyMethodRef;
  reset: AnyMethodRef;
};
const folder = "tests/fixtures/settings-probe";
const saved = (dataDir: string) =>
  Effect.promise(
    async () => JSON.parse(await readFile(join(dataDir, "settings.json"), "utf8")).data,
  );
it.effect("settings defaults, durable writes and resets reach backend reads and streams", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    const [installed] = yield* Effect.promise(() =>
      loadInstalledQuarks(dirname(dirname(quark.dataDir))),
    );
    expect(installed?.manifest.settingRows).toEqual([
      {
        key: "instructions",
        kind: "text",
        title: "My instructions",
        help: "",
        default: "",
        multiline: true,
        maxLength: 240,
      },
      { key: "compact", kind: "toggle", title: "Compact", help: "Compact rows", default: false },
      {
        key: "color",
        kind: "select",
        title: "Color",
        help: "Row color",
        default: "blue",
        options: [
          { value: "blue", label: "Blue" },
          { value: "red", label: "Red" },
        ],
      },
    ]);
    expect(
      installed?.manifest.services?.["settings-probe.settings"]?.set?.input.properties,
    ).toHaveProperty("key");
    expect(installed?.manifest.commands).toEqual([
      {
        key: "check",
        title: "Check",
        keys: ["Mod+K"],
        action: { run: { service: "settings-probe.probe", member: "missing" } },
      },
      { key: "focus", title: "Focus", keys: ["Mod+F"] },
      { key: "open", title: "Open", keys: [], action: { open: "main", params: {} } },
    ]);
    expect(yield* quark.read(hook.compact)).toBe(false);
    expect(yield* quark.read(hook.color)).toBe("blue");
    expect(yield* saved(quark.dataDir)).toEqual({});
    yield* quark.call(hook.set, { key: "compact", value: true });
    expect(yield* quark.call(Probe.get)).toBe(true);
    expect(yield* saved(quark.dataDir)).toEqual({ compact: true });
    yield* quark.call(hook.set, { key: "color", value: "red" });
    yield* quark.restart;
    expect(yield* quark.read(hook.color)).toBe("red");
    yield* quark.call(hook.reset, { key: "compact" });
    expect(yield* quark.call(Probe.get)).toBe(false);
    expect(yield* saved(quark.dataDir)).toEqual({ color: "red" });
  }),
);
it.effect("a setting rejects another key's value and an unlisted ref", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    expect((yield* Effect.flip(quark.call(hook.set, { key: "compact", value: "red" }))).code).toBe(
      "INVALID_INPUT",
    );
    expect((yield* Effect.flip(quark.call(Probe.missing))).code).toBe("NOT_LISTED");
    expect(yield* saved(quark.dataDir)).toEqual({});
  }),
);
it.effect("a stored obsolete value reads its default without rewriting it", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder,
      data: { "settings.json": '{"version":1,"data":{"compact":"old","color":"red"}}' },
    });
    expect(yield* quark.read(hook.compact)).toBe(false);
    expect(yield* saved(quark.dataDir)).toEqual({ compact: "old", color: "red" });
  }),
);

it.effect("Settings.changes emits defaults and committed values and refuses an unlisted ref", () =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-settings-"))),
      (root) => removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const { settings: backend, implementation } = yield* quarkSettings(definition).pipe(
      Effect.provideService(State, quarkState(root)),
    );
    const ready = yield* Deferred.make<void>();
    const changes = yield* backend.changes(settings.compact).pipe(
      Stream.tap(() => Deferred.succeed(ready, undefined)),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkScoped,
    );
    yield* Deferred.await(ready);
    const set = implementation?.handlers.set as unknown as (input: {
      key: string;
      value: unknown;
    }) => Effect.Effect<void>;
    yield* set({ key: "compact", value: true });
    expect(yield* Fiber.join(changes)).toEqual([false, true]);
    expect(
      (yield* Effect.flip(backend.changes(unlisted().absent).pipe(Stream.runCollect))).code,
    ).toBe("NOT_LISTED");
  }),
);

it.effect("a value set back to its default is no longer kept, as Reset leaves it", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder });
    yield* quark.call(hook.set, { key: "color", value: "red" });
    expect(yield* saved(quark.dataDir)).toEqual({ color: "red" });
    yield* quark.call(hook.set, { key: "color", value: "blue" });
    expect(yield* saved(quark.dataDir)).toEqual({});
    expect(yield* quark.read(hook.color)).toBe("blue");
  }),
);

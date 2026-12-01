import { execFile } from "node:child_process";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Appearance } from "../src/home/appearance.ts";
import { STRICT } from "../src/home/file.ts";
import { Onboarding } from "../src/home/onboarding.ts";
import { homeServices } from "../src/home/services.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import { removeTree } from "../src/sdk/files.ts";
import { FIRST_OPEN, ONBOARDED } from "../src/sdk/onboarding.ts";
import { onboardingSchema } from "../src/sdk/onboarding-schema.ts";
import { onHome } from "./home.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const home = () => Effect.promise(() => tempFolder("onboarding"));
const loadOnboarding = (path: string) =>
  Onboarding.use((s) => s.current).pipe(Effect.provide(onHome(path, Onboarding.layer)));
const saveOnboarding = (path: string, raw: unknown) =>
  Schema.decodeUnknownEffect(onboardingSchema)(raw, STRICT).pipe(
    Effect.flatMap((next) => Onboarding.use((s) => s.save(next))),
    Effect.provide(onHome(path, Onboarding.layer)),
  );
const saveAppearance = (path: string, look: typeof DEFAULT_APPEARANCE) =>
  Appearance.use((s) => s.save(look)).pipe(Effect.provide(onHome(path, Appearance.layer)));

it.effect("a home with nothing saved is a first open, from the intro", () =>
  Effect.gen(function* () {
    const path = yield* home();
    expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
  }),
);

it.effect(
  "a first open is kept once decided: an appearance saved before its first step doesn't end it",
  () =>
    Effect.gen(function* () {
      const path = yield* home();
      expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
      yield* saveAppearance(path, DEFAULT_APPEARANCE);
      expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
    }),
);

it.effect("a first open resumes where it was left", () =>
  Effect.gen(function* () {
    const path = yield* home();
    // An appearance saved part-way, as Settings → Appearance does: it is still a first open.
    yield* saveAppearance(path, DEFAULT_APPEARANCE);
    const left = { step: "agent", greeted: false } as const;
    yield* saveOnboarding(path, left);
    expect(yield* loadOnboarding(path)).toEqual(left);
    expect(
      JSON.parse(yield* Effect.promise(() => readFile(join(path, "onboarding.json"), "utf8"))),
    ).toEqual(left);
  }),
);

it.effect.each<readonly [string, string]>([
  ["doesn't parse", "{not json"],
  ["is in another shape", JSON.stringify({ step: "done" })],
  ["names a step Matter doesn't have", JSON.stringify({ ...FIRST_OPEN, step: "elsewhere" })],
])(
  "a record that %s is a first open, left as it is until a step is saved, and Matter starts",
  ([_how, text]: readonly [string, string]) =>
    Effect.gen(function* () {
      const path = yield* home();
      const file = join(path, "onboarding.json");
      yield* Effect.promise(() => writeFile(file, text));
      expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
      expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(text);
      // Every owner of the home's files opens, as main's layer opens them.
      yield* Effect.provide(Effect.void, onHome(path, homeServices));
      const next = { ...FIRST_OPEN, step: "agent" as const };
      yield* saveOnboarding(path, next);
      expect(yield* loadOnboarding(path)).toEqual(next);
    }),
);

it.effect("a folder where the record goes is a first open too", () =>
  Effect.gen(function* () {
    const path = yield* home();
    yield* Effect.promise(() => mkdir(join(path, "onboarding.json")));
    expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
  }),
);

it.effect("only a whole record is saved", () =>
  Effect.gen(function* () {
    const path = yield* home();
    expect(yield* Effect.flip(saveOnboarding(path, { step: "agent" }))).toBeDefined();
    expect(
      yield* Effect.flip(saveOnboarding(path, { ...FIRST_OPEN, step: "elsewhere" })),
    ).toBeDefined();
    expect(yield* loadOnboarding(path)).toEqual(FIRST_OPEN);
  }),
);

it.effect("matter-quark home makes a home of its own, which Matter opens past its first open", () =>
  Effect.gen(function* () {
    const { stdout } = yield* Effect.promise(() =>
      promisify(execFile)(process.execPath, [KIT_COMMAND, "home"]),
    );
    const path = stdout.trim();
    yield* Effect.addFinalizer(() => removeTree(path).pipe(Effect.orDie));
    expect(yield* loadOnboarding(path)).toEqual(ONBOARDED);
    if (process.platform !== "win32")
      expect((yield* Effect.promise(() => stat(path))).mode & 0o777).toBe(0o700);
  }),
);

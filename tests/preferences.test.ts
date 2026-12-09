import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { afterEach, test, vi } from "vitest";
import { STRICT } from "../src/home/file.ts";
import { claimHome, startHome } from "../src/home/home-format.ts";
import { AgentPreferences, ViewPreferences } from "../src/home/preferences.ts";
import { clockField, clockOf, clockText } from "../src/sdk/clock.ts";
import {
  FAVOURITES_LIMIT,
  favouritesToggled,
  NOTIFY_CHOICES,
  notifyOf,
  notifyParts,
  preference,
  rememberAgentChoice,
  toolCallsShown,
  withPreference,
} from "../src/sdk/preferences.ts";
import { agentPreferencesSchema, viewPreferencesSchema } from "../src/sdk/preferences-schema.ts";
import { holdRename, renames } from "./held-rename.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

vi.mock("node:fs/promises", async (original) =>
  (await import("./held-rename.ts")).renaming(await original()),
);
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

/** Each half of the preferences: its store, its file's schema and its file. */
const VIEW = {
  store: ViewPreferences,
  schema: viewPreferencesSchema,
  file: "view-preferences.json",
};
const AGENTS = {
  store: AgentPreferences,
  schema: agentPreferencesSchema,
  file: "agent-preferences.json",
};
type Half = typeof VIEW | typeof AGENTS;
/** A half's store, as the type of either reads it. */
const storeOf = (half: Half) => half.store as typeof ViewPreferences;
const schemaOf = (half: Half) => half.schema as unknown as typeof viewPreferencesSchema;

const loadPreferences = (home: string, half: Half = VIEW) =>
  storeOf(half)
    .use((s) => s.snapshot)
    .pipe(
      Effect.flatMap((now) =>
        now.ok
          ? Effect.succeed(now.preferences as Record<string, unknown>)
          : Effect.fail(now.problem),
      ),
      Effect.provide(onHome(home, storeOf(half).layer)),
    );
const savePreferences = (home: string, raw: unknown, half: Half = VIEW) =>
  Schema.decodeUnknownEffect(schemaOf(half))(raw, STRICT).pipe(
    Effect.flatMap((chosen) =>
      storeOf(half).use((s) => s.save(chosen).pipe(Effect.andThen(s.snapshot))),
    ),
    Effect.map((now) => (now.ok ? (now.preferences as Record<string, unknown>) : {})),
    Effect.provide(onHome(home, storeOf(half).layer)),
  );
const openPreferences = (home: string) =>
  Layer.build(onHome(home, ViewPreferences.layer)).pipe(
    Effect.flatMap((context) => Effect.provide(ViewPreferences, context)),
  );
const fileOf = (home: string, half: Half = VIEW) =>
  Effect.promise(() => readFile(join(home, half.file), "utf8"));

it.effect("a home where nothing was changed has every default", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const view = yield* loadPreferences(home);
    const agents = yield* loadPreferences(home, AGENTS);
    expect([view, agents]).toEqual([{}, {}]);
    expect(preference(view, "notify")).toBe("notification");
    expect(preference(view, "timeFormat")).toBe("system");
    expect(preference(agents, "resume")).toBe("always");
  }),
);

it.effect("only what differs from the defaults is written, and read back", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const saved = yield* savePreferences(home, { notify: "both", timeFormat: "system" });
    expect(saved).toEqual({ notify: "both" });
    expect(JSON.parse(yield* fileOf(home))).toEqual(saved);
    expect(yield* loadPreferences(home)).toEqual(saved);
  }),
);

it.effect("the view's half and the computer's are two files, each saved without the other", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    yield* savePreferences(home, { send: "mod-enter" });
    yield* savePreferences(home, { resume: false }, AGENTS);
    expect(JSON.parse(yield* fileOf(home))).toEqual({ send: "mod-enter" });
    expect(JSON.parse(yield* fileOf(home, AGENTS))).toEqual({ resume: false });
    // Neither half takes the other's keys.
    expect(yield* Effect.flip(savePreferences(home, { resume: false }))).toBeDefined();
    expect(yield* Effect.flip(savePreferences(home, { send: "enter" }, AGENTS))).toBeDefined();
    expect(yield* loadPreferences(home)).toEqual({ send: "mod-enter" });
  }),
);

it.effect(
  "a home that still holds an older Matter's one preferences.json opens, both halves at their defaults, and the file stays as it was",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      const old = '{\n  "notify": "both",\n  "resume": false\n}\n';
      yield* Effect.promise(async () => {
        startHome(home);
        await writeFile(join(home, "preferences.json"), old);
      });
      expect(claimHome(home)).toBeUndefined();
      expect(yield* loadPreferences(home)).toEqual({});
      expect(yield* loadPreferences(home, AGENTS)).toEqual({});
      yield* savePreferences(home, { send: "mod-enter" });
      yield* savePreferences(home, { resume: true }, AGENTS);
      expect(yield* Effect.promise(() => readFile(join(home, "preferences.json"), "utf8"))).toBe(
        old,
      );
    }),
);

it.effect(
  "starred models are kept in the preferences, read back after a restart, and none starred writes nothing",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      const opus = { engine: "claude", model: "opus", name: "Opus 5.5" } as const;
      const gpt = { engine: "codex", model: "gpt-6", name: "GPT-6" } as const;
      const starred = favouritesToggled(favouritesToggled([], opus), gpt);
      yield* savePreferences(home, withPreference({}, "favourites", starred), AGENTS);
      expect(preference(yield* loadPreferences(home, AGENTS), "favourites")).toEqual([opus, gpt]);
      // Unstarred, by its engine and model alike.
      const left = favouritesToggled(starred, { ...opus, name: "Opus" });
      expect(left).toEqual([gpt]);
      yield* savePreferences(
        home,
        withPreference({}, "favourites", favouritesToggled(left, gpt)),
        AGENTS,
      );
      expect(JSON.parse(yield* fileOf(home, AGENTS))).toEqual({});
    }),
);

test("past the limit of starred models, a star adds none", () => {
  const full = Array.from({ length: FAVOURITES_LIMIT }, (_, at) => ({
    engine: "claude" as const,
    model: `m${at}`,
    name: `M${at}`,
  }));
  expect(favouritesToggled(full, { engine: "codex", model: "x", name: "X" })).toBe(full);
});

it.effect("a preference the person saves is the one Matter goes by from then on", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const store = yield* openPreferences(home);
    yield* store.save({ notify: "off" });
    expect(yield* store.value("notify")).toBe("off");
  }),
);

it.live("a preference saved as Matter closes is kept, after the one asked before it", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const scope = yield* Scope.make();
    const store = yield* Layer.buildWithScope(onHome(home, ViewPreferences.layer), scope).pipe(
      Effect.flatMap((context) => Effect.provide(ViewPreferences, context)),
    );
    const rename = holdRename((to) => to === join(home, VIEW.file));
    yield* Effect.forkScoped(store.save({ notify: "off" }));
    yield* Effect.promise(() => rename.entered);
    // The second waits for the first's turn: it is not yet a write to the file.
    yield* Effect.forkScoped(store.save({ notify: "both" }));
    yield* Effect.yieldNow;
    const closing = yield* Effect.forkScoped(Scope.close(scope, Exit.void));
    yield* Effect.yieldNow;
    expect(closing.pollUnsafe()).toBeUndefined();
    rename.release();
    yield* Fiber.join(closing);
    expect(JSON.parse(yield* fileOf(home))).toEqual({ notify: "both" });
  }),
);

it.effect(
  "a preferences file is written in one order, whatever order a change names them in, and leaves out a key at undefined",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      yield* savePreferences(home, { send: "mod-enter", timeFormat: undefined, notify: "both" });
      expect(yield* fileOf(home)).toBe('{\n  "notify": "both",\n  "send": "mod-enter"\n}\n');
    }),
);

it.effect(
  "a preferences file with a key Matter doesn't know, such as a newer Matter's, can't be read",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      yield* Effect.promise(() => writeFile(join(home, VIEW.file), '{ "volume": 3 }'));
      expect(yield* Effect.flip(loadPreferences(home))).toMatchObject({
        code: "HOME_FILE_UNREADABLE",
      });
    }),
);

test("setting a preference back to its default leaves it out", () => {
  const changed = withPreference({}, "timeFormat", "24h");
  expect(changed).toEqual({ timeFormat: "24h" });
  expect(withPreference(changed, "timeFormat", "system")).toEqual({});
});

it.effect("a value Matter doesn't know isn't kept", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    expect(yield* Effect.flip(savePreferences(home, { notify: "loud" }))).toBeDefined();
    expect(yield* Effect.flip(savePreferences(home, { volume: 3 }))).toBeDefined();
    yield* Effect.promise(() =>
      expect(readFile(join(home, VIEW.file))).rejects.toMatchObject({ code: "ENOENT" }),
    );
  }),
);

it.effect(
  "unreadable preferences show as a failure, and nothing saves over them until the person takes the defaults",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      yield* Effect.promise(() => writeFile(join(home, VIEW.file), "{ nope"));
      const store = yield* openPreferences(home);
      expect(yield* store.snapshot).toMatchObject({
        ok: false,
        problem: { code: "HOME_FILE_UNREADABLE" },
      });
      expect(yield* Effect.flip(store.save({ notify: "off" }))).toMatchObject({
        code: "PREFERENCES_UNREADABLE",
      });
      expect(yield* fileOf(home)).toBe("{ nope");
      // Matter acts as before anyone chose.
      expect(yield* store.value("notify")).toBe("notification");

      expect(yield* store.restoreDefaults).toEqual({ ok: true, preferences: {} });
      expect(yield* loadPreferences(home)).toEqual({});
      yield* store.save({ notify: "off" });
      // Once it reads, the defaults never go over what the person chose.
      expect(yield* Effect.flip(store.restoreDefaults)).toMatchObject({
        code: "PREFERENCES_READABLE",
      });
      expect(yield* store.snapshot).toEqual({ ok: true, preferences: { notify: "off" } });
      expect(yield* loadPreferences(home)).toEqual({ notify: "off" });
    }),
);

// Windows keeps no such mode, and root reads past it.
const modesBlockReads = process.platform !== "win32" && process.getuid?.() !== 0;
it.effect.runIf(modesBlockReads)(
  "a preferences file Matter may not read is gone once the person restores the defaults, and Matter starting again reads them",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      const path = join(home, VIEW.file);
      yield* Effect.promise(() => writeFile(path, '{ "notify": "both" }'));
      yield* Effect.promise(() => chmod(path, 0o000));
      const store = yield* openPreferences(home);
      expect(yield* store.snapshot).toMatchObject({ ok: false });
      yield* store.restoreDefaults;
      expect(yield* loadPreferences(home)).toEqual({});
    }),
);

it.effect(
  "a preferences file that is a folder stays, and restoring the defaults says it couldn't",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("preferences"));
      yield* Effect.promise(() => mkdir(join(home, VIEW.file)));
      const store = yield* openPreferences(home);
      expect(yield* Effect.flip(store.restoreDefaults)).toMatchObject({
        code: "PREFERENCES_NOT_RESTORED",
      });
      expect(yield* store.snapshot).toMatchObject({ ok: false });
    }),
);

test.each([
  ["system", "en-US", "9:05 PM"],
  ["system", "en-GB", "21:05"],
  ["12h", "en-GB", "9:05 pm"],
  ["24h", "en-US", "21:05"],
] as const)("a clock time in %s format, in %s, reads %s", (format, locale, text) => {
  expect(clockText(new Date(2026, 10, 9, 21, 5, 7), { format, locale })).toBe(text);
});

test("a clock time with seconds keeps the chosen format", () => {
  expect(clockText(new Date(2026, 10, 9, 21, 5, 7), { format: "24h", locale: "en-US" }, true)).toBe(
    "21:05:07",
  );
});

test.each([
  ["16:30", "16:30"],
  ["4:30 pm", "16:30"],
  ["4:30 P.M.", "16:30"],
  ["4pm", "16:00"],
  ["12 am", "00:00"],
  ["12:15 PM", "12:15"],
  ["0930", "09:30"],
  ["9.05", "09:05"],
] as const)("a time typed as %s reads as %s", (typed, time) => {
  expect(clockOf(typed)).toBe(time);
});

test.each(["25:00", "13 pm", "0 am", "9:75", "noon", ""])("%s isn't a time of day", (typed) => {
  expect(clockOf(typed)).toBeUndefined();
});

test("a time of day shows in the chosen format, and reads back as itself", () => {
  expect(clockField("16:30", { format: "24h" })).toBe("16:30");
  expect(clockField("16:30", { format: "12h" })).toBe("4:30 PM");
  expect(clockField("00:05", { format: "12h" })).toBe("12:05 AM");
  expect(clockField("16:30", { format: "system", locale: "en-GB" })).toBe("16:30");
  expect(clockField("16:30", { format: "system", locale: "en-US" })).toBe("4:30 PM");
  for (const format of ["12h", "24h"] as const)
    expect(clockOf(clockField("07:45", { format }))).toBe("07:45");
});

it.effect("a fallback accepted on the wire survives writing and reading preferences", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const wire = Schema.decodeUnknownSync(agentPreferencesSchema)(
      { fallback: { engine: "claude", model: "😀".repeat(256) } },
      STRICT,
    );
    expect(yield* savePreferences(home, wire, AGENTS)).toEqual(wire);
    expect(JSON.parse(yield* fileOf(home, AGENTS))).toEqual(wire);
    expect(yield* loadPreferences(home, AGENTS)).toEqual(wire);
  }),
);

it.effect("quick answers round trips and the home format's own file reads unchanged", () =>
  Effect.gen(function* () {
    const previous = JSON.parse(
      yield* Effect.promise(() =>
        readFile(
          new URL("./fixtures/home-format-7/agent-preferences.json", import.meta.url),
          "utf8",
        ),
      ),
    );
    expect(Schema.decodeUnknownSync(agentPreferencesSchema, STRICT)(previous)).toEqual(previous);
    const home = yield* Effect.promise(() => tempFolder("preferences"));
    const quickAnswers = {
      engine: "codex" as const,
      model: "gpt-6-luna",
      fallback: { engine: "claude" as const, model: "haiku" },
    };
    yield* savePreferences(home, { ...previous, quickAnswers }, AGENTS);
    expect((yield* loadPreferences(home, AGENTS)).quickAnswers).toEqual(quickAnswers);
    expect(withPreference({ quickAnswers }, "quickAnswers", undefined)).toEqual({});
  }),
);

test("Notifications and Sound read the one notify choice; a card for another conversation follows Notifications", () => {
  expect(NOTIFY_CHOICES.map((choice) => notifyParts(choice))).toEqual([
    { notification: false, sound: false },
    { notification: true, sound: false },
    { notification: false, sound: true },
    { notification: true, sound: true },
  ]);
  for (const choice of NOTIFY_CHOICES) expect(notifyOf(notifyParts(choice))).toBe(choice);
});

test("agents' work follows About you where the person hasn't chosen, and their choice always wins", () => {
  expect(toolCallsShown({}, { codes: false })).toBe("zen");
  expect(toolCallsShown({}, { codes: true })).toBe("showAll");
  expect(toolCallsShown({}, {})).toBe("showAll");
  expect(toolCallsShown({ toolCalls: "showAll" }, { codes: false })).toBe("showAll");
  expect(toolCallsShown({ toolCalls: "hideAll" }, { codes: true })).toBe("hideAll");
  // A choice of Show all is kept: for someone who doesn't write code it isn't what they'd get.
  expect(withPreference({}, "toolCalls", "showAll")).toEqual({ toolCalls: "showAll" });
});

it.effect("the last model and effort are per engine and survive reopening the preferences", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("agent-choices"));
    let chosen = rememberAgentChoice({}, "opencode", "model", "opencode/free");
    chosen = rememberAgentChoice(chosen, "opencode", "effort", "low");
    chosen = rememberAgentChoice(chosen, "codex", "model", "gpt");
    yield* savePreferences(home, chosen, AGENTS);
    expect(preference(yield* loadPreferences(home, AGENTS), "agentChoices")).toEqual([
      { engine: "opencode", choices: { model: "opencode/free", effort: "low" } },
      { engine: "codex", choices: { model: "gpt" } },
    ]);
    chosen = rememberAgentChoice(chosen, "opencode", "model", "opencode/other");
    expect(
      preference(chosen, "agentChoices").find((entry) => entry.engine === "opencode")?.choices,
    ).toEqual({ model: "opencode/other" });
  }),
);

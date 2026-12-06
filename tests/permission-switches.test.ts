import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { HomeFiles } from "../src/home/home-files.ts";
import { Permissions } from "../src/home/permissions.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import type { Permissions as Switches } from "../src/sdk/contracts.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const FILE = "permissions.json";
const tempHome = Effect.promise(() => tempFolder("switches"));
const onDisk = (home: string) =>
  Effect.promise(async () => JSON.parse(await readFile(join(home, FILE), "utf8")) as Switches);
/** The switches as a Matter starting on `home` now reads them. */
const reopened = (home: string) =>
  Permissions.use((switches) => switches.current).pipe(
    Effect.provide(onHome(home, Permissions.layer)),
  );
/** A home of the test's own, with its switches open and what they told. */
const withSwitches = <A, E>(
  body: (
    home: string,
    switches: Permissions["Service"],
    heard: Switches[],
  ) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    return yield* Effect.gen(function* () {
      const switches = yield* Permissions;
      const heard: Switches[] = [];
      yield* switches.heard((grants) => heard.push(grants));
      return yield* body(home, switches, heard);
    }).pipe(Effect.provide(onHome(home, Permissions.layer)));
  });
/** From here on the file can't be saved: a folder stands where it goes. */
const unsavable = (home: string) =>
  Effect.promise(async () => {
    await rm(join(home, FILE), { force: true });
    await mkdir(join(home, FILE, "held"), { recursive: true });
  });

it.effect(
  "switches changed at once end on disk as the last change left them, and Matter's own outlive any quark",
  () =>
    withSwitches((home, switches, heard) =>
      Effect.gen(function* () {
        yield* Effect.all(
          [
            switches.set("board", "tunnels", true),
            switches.setSeeWindows(false),
            switches.set("board", "tunnels", false),
            switches.set("aws", "assume", true),
          ],
          { concurrency: "unbounded" },
        );
        const last = {
          installations: { board: { tunnels: false }, aws: { assume: true } },
          seeWindows: false,
        };
        expect(yield* onDisk(home)).toEqual(last);
        // Told as each came to hold: the windows' switch at once, turning
        // board's switch off at once, and the action that stayed on once saved.
        expect(heard).toEqual([
          { installations: {}, seeWindows: false },
          { installations: { board: { tunnels: false } }, seeWindows: false },
          last,
        ]);
        yield* switches.collect(() => false);
        expect(yield* onDisk(home)).toEqual({ installations: {}, seeWindows: false });
        expect(yield* reopened(home)).toEqual(yield* onDisk(home));
      }),
    ),
);

it.effect("a switch turned off just before quitting is off on disk once the home is closed", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(onHome(home, Permissions.layer), scope);
    const switches = yield* Effect.provide(Permissions, context);
    yield* switches.set("board", "tunnels", true);
    // Quitting doesn't wait for the change itself, only for what it writes.
    yield* Effect.forkScoped(switches.set("board", "tunnels", false));
    yield* Effect.yieldNow;
    yield* Scope.close(scope, Exit.void);
    expect(yield* reopened(home)).toEqual({
      installations: { board: { tunnels: false } },
      seeWindows: true,
    });
  }),
);

it.effect("a switch turned on holds only once it is saved: a save that fails leaves it off", () =>
  withSwitches((home, switches, heard) =>
    Effect.gen(function* () {
      yield* unsavable(home);
      const failure = yield* Effect.flip(switches.set("aws", "assume", true));
      expect(failure.code).toBe("HOME_FILE_WRITE_FAILED");
      expect((yield* switches.current).installations).toEqual({});
      expect(heard).toEqual([]);
    }),
  ),
);

it.effect(
  "a switch turned off holds at once and is told before its save: a save that fails leaves it off",
  () =>
    withSwitches((home, switches, heard) =>
      Effect.gen(function* () {
        yield* switches.set("aws", "assume", true);
        yield* unsavable(home);
        const failure = yield* Effect.flip(switches.set("aws", "assume", false));
        expect(failure.code).toBe("HOME_FILE_WRITE_FAILED");
        expect((yield* switches.current).installations).toEqual({ aws: { assume: false } });
        expect(heard.at(-1)?.installations).toEqual({ aws: { assume: false } });
      }),
    ),
);

it.effect("a switch turned off holds while a switch turned on before it is still being saved", () =>
  withSwitches((_home, switches, heard) =>
    Effect.gen(function* () {
      yield* switches.set("aws", "assume", true);
      const on = yield* Effect.forkScoped(switches.set("board", "tunnels", true));
      const off = yield* Effect.forkScoped(switches.set("aws", "assume", false));
      yield* Effect.yieldNow;
      // Neither is saved yet: what was turned off is off, and was told.
      expect((yield* switches.current).installations).toEqual({ aws: { assume: false } });
      expect(heard.at(-1)?.installations).toEqual({ aws: { assume: false } });
      yield* Fiber.joinAll([on, off]);
      expect((yield* switches.current).installations).toEqual({
        aws: { assume: false },
        board: { tunnels: true },
      });
    }),
  ),
);

/** The switches over files whose first save waits to be let go, with every
 * value saved and everything told. */
const withHeldSave = <A, E>(
  body: (held: {
    switches: Permissions["Service"];
    heard: Switches[];
    saved: Switches[];
    saving: Effect.Effect<void>;
    letGo: Effect.Effect<boolean>;
  }) => Effect.Effect<A, E, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const saved: Switches[] = [];
    const unused = () => Effect.die("Permissions names its file by its place in the home");
    const files = Layer.succeed(HomeFiles, {
      read: () => Effect.succeed(undefined),
      write: (_path, _format, value) =>
        Effect.suspend(() => {
          saved.push(value as Switches);
          return saved.length === 1
            ? Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(gate))
            : Effect.void;
        }),
      readFile: unused,
      writeFile: unused,
      changeFile: unused,
      writtenFile: unused,
    });
    return yield* Effect.gen(function* () {
      const switches = yield* Permissions;
      const heard: Switches[] = [];
      yield* switches.heard((grants) => heard.push(grants));
      return yield* body({
        switches,
        heard,
        saved,
        saving: Deferred.await(entered),
        letGo: Deferred.succeed(gate, undefined),
      });
    }).pipe(Effect.provide(Permissions.layer.pipe(Layer.provide(files))));
  });

it.effect(
  "an action turned off while its turning on is still being saved is never on, for anyone, when that save lands",
  () =>
    withHeldSave(({ switches, heard, saved, saving, letGo }) =>
      Effect.gen(function* () {
        const on = yield* Effect.forkScoped(switches.set("aws", "assume", true));
        yield* saving;
        const off = yield* Effect.forkScoped(switches.set("aws", "assume", false));
        yield* Effect.yieldNow;
        yield* letGo;
        yield* Fiber.joinAll([on, off]);
        expect(heard).toEqual([{ installations: { aws: { assume: false } }, seeWindows: true }]);
        expect((yield* switches.current).installations).toEqual({ aws: { assume: false } });
        // Both were saved, in the order asked: the file ends off.
        expect(saved.map((each) => each.installations)).toEqual([
          { aws: { assume: true } },
          { aws: { assume: false } },
        ]);
      }),
    ),
);

it.effect("a removed quark's action still being saved as its switches are collected goes too", () =>
  withHeldSave(({ switches, saved, saving, letGo }) =>
    Effect.gen(function* () {
      const on = yield* Effect.forkScoped(switches.set("old", "act", true));
      yield* saving;
      const collecting = yield* Effect.forkScoped(switches.collect(() => false));
      yield* Effect.yieldNow;
      yield* letGo;
      yield* Fiber.joinAll([on, collecting]);
      expect((yield* switches.current).installations).toEqual({});
      expect(saved.at(-1)?.installations).toEqual({});
    }),
  ),
);

it.effect(
  "replacing an installation leaves none of its allowed actions on disk, whatever the file held",
  () =>
    withSwitches((home, switches) =>
      Effect.gen(function* () {
        yield* switches.set("aws", "assume", true);
        // The file says more than the switches hold, as after a write that failed.
        yield* Effect.promise(() =>
          writeFile(
            join(home, FILE),
            JSON.stringify({
              installations: { board: { tunnels: true }, aws: { assume: true } },
              seeWindows: true,
            }),
          ),
        );
        yield* Effect.scoped(switches.replacing("board", []));
        expect((yield* reopened(home)).installations).toEqual({ aws: { assume: true } });
        yield* Effect.scoped(switches.replacing("aws", []));
        expect((yield* reopened(home)).installations).toEqual({});
      }),
    ),
);

it.effect(
  "a replacement keeps the decisions it is told to keep, and only those that were on go",
  () =>
    withSwitches((home, switches) =>
      Effect.gen(function* () {
        yield* switches.set("board", "move", true);
        yield* switches.set("board", "rename", false);
        yield* switches.set("board", "share", true);
        yield* Effect.scoped(switches.replacing("board", ["move", "rename"]));
        expect((yield* reopened(home)).installations).toEqual({
          board: { move: true, rename: false },
        });
      }),
    ),
);

it.effect(
  "a quark being replaced keeps every allowed action off until its new package is recorded",
  () =>
    withSwitches((_home, switches) =>
      Effect.gen(function* () {
        yield* switches.set("aws", "assume", true);
        yield* Effect.gen(function* () {
          yield* switches.replacing("aws", []);
          expect((yield* switches.current).installations).toEqual({});
          // Turned on while the old code still runs, it would carry over to the new code.
          const refused = yield* Effect.flip(switches.set("aws", "assume", true));
          expect(refused.code).toBe("QUARK_REPLACING");
          yield* switches.set("aws", "assume", false);
        }).pipe(Effect.scoped);
        yield* switches.set("aws", "assume", true);
        expect((yield* switches.current).installations).toEqual({ aws: { assume: true } });
      }),
    ),
);

it.effect(
  "letting agents see Matter's windows is on until turned off, and stays off once it is",
  () =>
    withSwitches((home, switches) =>
      Effect.gen(function* () {
        expect((yield* switches.current).seeWindows).toBe(true);
        yield* switches.setSeeWindows(false);
        expect((yield* switches.current).seeWindows).toBe(false);
        expect((yield* reopened(home)).seeWindows).toBe(false);
        yield* switches.setSeeWindows(true);
        expect((yield* reopened(home)).seeWindows).toBe(true);
      }),
    ),
);

it.effect(
  "letting agents change Matter's look is on until turned off, and the file names it only while it is off",
  () =>
    withSwitches((home, switches) =>
      Effect.gen(function* () {
        expect((yield* switches.current).changeLook).toBeUndefined();
        yield* switches.setChangeLook(false);
        expect((yield* switches.current).changeLook).toBe(false);
        expect((yield* reopened(home)).changeLook).toBe(false);
        yield* switches.setChangeLook(true);
        expect((yield* switches.current).changeLook).toBeUndefined();
        // A file where it is on is one a Matter from before it reads.
        const file = JSON.parse(yield* Effect.promise(() => readFile(join(home, FILE), "utf8")));
        expect(file).toEqual({ installations: {}, seeWindows: true });
      }),
    ),
);

it.effect(
  "an unreadable permissions file doesn't stop Matter: every action is off, a change the person asks is refused, and the file is left as it is",
  () =>
    Effect.gen(function* () {
      const home = yield* tempHome;
      const text = '{"quarks":{"aws":{"assume":true}},"seeWindows":fal';
      yield* Effect.promise(() => writeFile(join(home, FILE), text));
      yield* Effect.gen(function* () {
        const switches = yield* Permissions;
        // Nobody knows what the person chose: every action is off, Matter's
        // own "Let agents see Matter's windows" included, which starts on.
        expect(yield* switches.current).toEqual({
          installations: {},
          seeWindows: false,
          changeLook: false,
          unreadable: true,
        });
        expect(yield* Effect.flip(switches.set("aws", "assume", true))).toMatchObject({
          code: "PERMISSIONS_UNREADABLE",
        });
        // Off holds all the same; it isn't saved over the file either.
        expect(yield* Effect.flip(switches.setSeeWindows(false))).toMatchObject({
          code: "PERMISSIONS_UNREADABLE",
        });
        expect((yield* switches.current).seeWindows).toBe(false);
        // Matter's own upkeep writes nothing and fails nothing.
        yield* switches.collect(() => false);
        yield* switches.keepDeclared([]);
      }).pipe(Effect.provide(onHome(home, Permissions.layer)));
      expect(yield* Effect.promise(() => readFile(join(home, FILE), "utf8"))).toBe(text);
    }),
);

it.effect("Keep off survives collection of removed quarks, an update and a restart", () =>
  Effect.gen(function* () {
    const home = yield* tempHome;
    const declared = (installation: string, revision: string, ids: readonly string[]) =>
      ({
        installation,
        revision,
        manifest: {
          id: "board",
          title: "Board",
          version: "1.0.0",
          kit: "2026.11.30.05",
          description: "Board",
          icon: "matter/icon.svg",
          operations: [],
          permissions: ids.map((id) => ({ id, title: id })),
        },
      }) as unknown as InstalledQuark;

    yield* Effect.gen(function* () {
      const switches = yield* Permissions;
      yield* switches.set("board", "act", true);
      yield* switches.set("board", "act", false);
      yield* switches.set("board", "other", true);
      yield* switches.set("board", "dropped", false);
      yield* switches.set("removed", "go", true);
      expect(yield* onDisk(home)).toEqual({
        installations: {
          board: { act: false, other: true, dropped: false },
          removed: { go: true },
        },
        seeWindows: true,
      });
      // Collection of a removed quark leaves the surviving quark's explicit false untouched.
      yield* switches.collect((installation) => installation === "board");
      expect(yield* onDisk(home)).toEqual({
        installations: {
          board: { act: false, other: true, dropped: false },
        },
        seeWindows: true,
      });
      // An update that keeps permissions drops only what the new package no longer declares.
      yield* switches.keepDeclared([declared("board", "rev-2", ["act", "other"])]);
      expect(yield* onDisk(home)).toEqual({
        installations: {
          board: { act: false, other: true },
        },
        seeWindows: true,
      });
      // Its code replaced, as an update does: what was on goes, what was kept off stays,
      // so no card asks for it again.
      yield* Effect.scoped(switches.replacing("board", []));
      expect(yield* onDisk(home)).toEqual({
        installations: { board: { act: false } },
        seeWindows: true,
      });
      yield* switches.set("board", "other", true);
    }).pipe(Effect.provide(onHome(home, Permissions.layer)));

    // Restart: reopening reads the false back and keeps it across collection, update and toggling.
    yield* Effect.gen(function* () {
      const switches = yield* Permissions;
      expect(yield* switches.current).toEqual({
        installations: { board: { act: false, other: true } },
        seeWindows: true,
      });
      yield* switches.collect((installation) => installation === "board");
      yield* switches.keepDeclared([declared("board", "rev-3", ["act", "other"])]);
      expect(yield* onDisk(home)).toEqual({
        installations: { board: { act: false, other: true } },
        seeWindows: true,
      });
      // Settings switch toggled on and off again writes false.
      yield* switches.set("board", "act", true);
      expect((yield* onDisk(home)).installations.board?.act).toBe(true);
      yield* switches.set("board", "act", false);
      expect((yield* onDisk(home)).installations.board?.act).toBe(false);
    }).pipe(Effect.provide(onHome(home, Permissions.layer)));

    expect(yield* reopened(home)).toEqual({
      installations: { board: { act: false, other: true } },
      seeWindows: true,
    });
  }),
);

it.effect(
  "a card's answer is written only while its switch is undecided: a stale yes never overwrites a Keep off",
  () =>
    withSwitches((home, switches) =>
      Effect.gen(function* () {
        // Undecided: the answer is written, once.
        expect(yield* switches.decide("notes", "edit", false)).toBe(true);
        expect(yield* switches.decide("notes", "edit", true)).toBe(false);
        expect((yield* onDisk(home)).installations.notes).toEqual({ edit: false });
        // Turned off in Settings while a yes is on its way: the yes is refused,
        // whichever of the two reaches the save lane first.
        const [, yes] = yield* Effect.all(
          [switches.set("notes", "share", false), switches.decide("notes", "share", true)],
          { concurrency: "unbounded" },
        );
        expect(yes).toBe(false);
        expect((yield* onDisk(home)).installations.notes).toEqual({ edit: false, share: false });
        // Settings still decides as it always did.
        yield* switches.set("notes", "edit", true);
        expect((yield* reopened(home)).installations.notes).toEqual({ edit: true, share: false });
      }),
    ),
);

import { chmod, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { afterEach, vi } from "vitest";
import { identityOf } from "../src/contract/quark-identity.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { InstalledQuarks, type InstallTarget } from "../src/home/registry.ts";
import { initialState, packageFileOf } from "../src/quark-host/state.ts";
import { QUARK_PACKAGE } from "../src/sdk/build/package-manifest.ts";
import { holdRename, renames } from "./held-rename.ts";
import { installOver, onHome } from "./home.ts";
import { editPackage, writePackage } from "./package-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

vi.mock("node:fs/promises", async (original) =>
  (await import("./held-rename.ts")).renaming(await original()),
);
afterEach(() => {
  renames.before = undefined;
  renames.removing = undefined;
});

// One layer per test: every concurrent change shares its registry lane.
const inRegistry = <A, E>(
  use: (home: string) => Effect.Effect<A, E, InstalledQuarks | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => tempFolder("registry"));
    const home = join(root, "home");
    return yield* use(home).pipe(
      Effect.scoped,
      Effect.provide(onHome(home, InstalledQuarks.layer)),
    );
  });

const installedFixture = (home: string) =>
  Effect.gen(function* () {
    const source = join(home, "..", "source");
    const quarks = yield* InstalledQuarks;
    yield* Effect.promise(() => mkdir(source));
    yield* Effect.promise(() =>
      writePackage(source, { title: "Sample", description: "Cached documentation" }),
    );
    yield* installOver(quarks, source);
    const [installed] = yield* quarks.load;
    if (!installed) throw new Error("Fixture quark was not installed");
    return { installed, source };
  });

it.effect(
  "a quark built for an earlier Matter is unavailable on its own, saying why, and the rest load",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        yield* installedFixture(home);
        const other = join(home, "..", "other");
        yield* Effect.promise(() => mkdir(other));
        yield* Effect.promise(() =>
          writePackage(other, { id: "other", title: "Other", description: "Another quark" }),
        );
        yield* installOver(quarks, other);
        // Its tool was named before tool names carried their quark's.
        const file = join(home, "installed.json");
        const registry = JSON.parse(yield* Effect.promise(() => readFile(file, "utf8")));
        registry.sample.manifest.operations = [
          {
            name: "greet",
            title: "Greet",
            description: "Say hello",
            effect: "read",
            service: "sample.agent",
            member: "greet",
            inputSchema: { type: "object" },
          },
        ];
        yield* Effect.promise(() => writeFile(file, JSON.stringify(registry)));
        const loaded = yield* quarks.loadForMatter;
        expect(loaded.error).toBeUndefined();
        expect(
          loaded.quarks.map((quark) => [
            quark.manifest.id,
            quark.manifest.title,
            Boolean(quark.error),
          ]),
        ).toEqual([
          ["sample", "Sample", true],
          ["other", "Other", false],
        ]);
        expect(initialState(loaded.quarks).quarks.map((quark) => quark.status)).toEqual([
          "unavailable",
          "starting",
        ]);
        // It can still be removed.
        if (!loaded.quarks[0]) throw new Error("Missing fixture");
        yield* quarks.remove(identityOf(loaded.quarks[0]));
        expect((yield* quarks.load).map((quark) => quark.manifest.id)).toEqual(["other"]);
      }),
    ),
);

it.effect(
  "a stored manifest this Matter refuses keeps what the person sees and allowed, and runs nothing",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const source = join(home, "..", "source");
        yield* Effect.promise(() => mkdir(source));
        const shown = {
          title: "Browser",
          // A package built before windows took the quark's own title had one here.
          window: { title: "Browser", width: 1100, height: 760 },
          views: { browse: { title: "Browse", params: { type: "object", properties: {} } } },
          settingsPages: [{ id: "sites", title: "Sites" }],
          permissions: [
            { id: "see", title: "See your tabs" },
            { id: "use", title: "Open pages" },
          ],
        };
        yield* Effect.promise(() => writePackage(source, { id: "browser", ...shown }));
        yield* installOver(quarks, source);
        // An older Matter stored its interface unversioned, as Browser 0.2.0 did.
        const file = join(home, "installed.json");
        const registry = JSON.parse(yield* Effect.promise(() => readFile(file, "utf8")));
        registry.browser.manifest.exports = { "browser.browser": 1 };
        registry.browser.manifest.runtime = "0 another Matter";
        yield* Effect.promise(() => writeFile(file, JSON.stringify(registry)));

        const [refused] = yield* quarks.load;
        if (!refused) throw new Error("Nothing loaded");
        expect(refused.error).toContain("doesn't fit Matter's rules");
        expect(refused.manifest).toMatchObject({
          ...shown,
          // The window's old title is dropped; its size is kept.
          window: { width: 1100, height: 760 },
          icon: QUARK_PACKAGE.icon,
          renderer: QUARK_PACKAGE.renderer,
          operations: [],
        });
        expect(refused.manifest.window).not.toHaveProperty("title");
        // Nothing of it runs: no runtime, so it is built again, and no backend or interface.
        expect(refused.manifest).not.toHaveProperty("runtime");
        expect(refused.manifest).not.toHaveProperty("backend");
        expect(refused.manifest).not.toHaveProperty("exports");
        // Its window keeps its place in the menu, showing it can't run.
        expect(initialState([refused]).quarks[0]).toMatchObject({
          status: "unavailable",
          rendererUrl: expect.stringContaining(QUARK_PACKAGE.renderer),
        });
        // Its icon shows while Matter builds it again, or once that failed; a
        // package that can't run for any other reason serves nothing.
        const waiting = { ...refused, error: "Matter is building it again", rebuild: {} };
        expect(initialState([waiting]).quarks[0]?.iconUrl).toContain(QUARK_PACKAGE.icon);
        expect(initialState([refused]).quarks[0]).not.toHaveProperty("iconUrl");
      }),
    ),
);

it.effect("a missing package retains cached metadata and is unavailable", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { installed } = yield* installedFixture(home);
      yield* Effect.promise(() => rm(installed.directory, { recursive: true }));

      const [missing] = yield* quarks.load;

      if (!missing) throw new Error("Missing package did not produce a quark descriptor");
      expect(missing?.manifest.description).toBe("Cached documentation");
      expect(missing?.error).toEqual(expect.any(String));
      expect(initialState([missing]).quarks[0]).toMatchObject({
        status: "unavailable",
        error: expect.any(String),
      });
    }),
  ),
);

/** Matter's page, wherever it is served: package URLs are relative to it. */
const PAGE = "http://127.0.0.1:1";

it.effect("a quark that is off keeps its icon, and one whose package can't be used has none", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const { installed } = yield* installedFixture(home);
      const [off] = initialState([{ ...installed, enabled: false }]).quarks;
      expect(off?.status).toBe("disabled");
      expect(packageFileOf(new URL(off?.iconUrl ?? "/none", PAGE))?.file).toBe(
        installed.manifest.icon,
      );
      const [broken] = initialState([{ ...installed, error: "Its package can't be read" }]).quarks;
      expect(broken?.iconUrl).toBeUndefined();
    }),
  ),
);

it.effect("every URL a package is served at names a file in that package", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const { installed } = yield* installedFixture(home);
      const [state] = initialState([installed]).quarks;
      const urls = [state?.rendererUrl, ...(state?.styleUrls ?? []), state?.iconUrl];
      expect(urls).toHaveLength(3);
      for (const url of urls) {
        // Relative to the page, so the same state serves it wherever it is.
        expect(new URL(url ?? "", PAGE).origin).toBe(PAGE);
        const named = packageFileOf(new URL(url ?? "", PAGE));
        expect(named).toMatchObject({ id: installed.manifest.id, revision: installed.revision });
        yield* Effect.promise(() =>
          expect(
            readFile(join(installed.directory, named?.file ?? ""), "utf8"),
          ).resolves.toBeTruthy(),
        );
      }
    }),
  ),
);

it.effect(
  "an installed package edited in place loads as edited, its revision what was installed",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const { installed } = yield* installedFixture(home);
        const renderer = join(installed.directory, QUARK_PACKAGE.renderer);
        yield* Effect.promise(() => writeFile(renderer, "export default {}; // edited in place\n"));

        const [edited] = yield* quarks.load;

        expect(edited?.error).toBeUndefined();
        expect(edited?.revision).toBe(installed.revision);
        expect(yield* Effect.promise(() => readFile(renderer, "utf8"))).toContain(
          "edited in place",
        );
      }),
    ),
);

it.effect("installing again repairs a package a crash left part of under its name", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { installed, source } = yield* installedFixture(home);
      // As a crash while removing it would leave it.
      yield* Effect.promise(() => rm(join(installed.directory, QUARK_PACKAGE.renderer)));
      expect((yield* quarks.load)[0]?.error).toEqual(expect.any(String));
      yield* installOver(quarks, source);
      const [repaired] = yield* quarks.load;
      expect(repaired?.revision).toBe(installed.revision);
      expect(repaired?.error).toBeUndefined();
    }),
  ),
);

it.effect("a missing disabled package retains its enabled setting and metadata", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { installed } = yield* installedFixture(home);
      yield* quarks.setEnabled("sample", false);
      yield* Effect.promise(() => rm(installed.directory, { recursive: true }));

      const [missing] = yield* quarks.load;

      expect(missing).toMatchObject({
        enabled: false,
        error: expect.any(String),
        manifest: { description: "Cached documentation" },
      });
    }),
  ),
);

it.effect("installation stores a static manifest beside the pinned package hash", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      yield* installedFixture(home);
      const registry = JSON.parse(
        yield* Effect.promise(() => readFile(join(home, "installed.json"), "utf8")),
      );

      expect(registry.sample.manifest).toMatchObject({
        id: "sample",
        version: "1.0.0",
        description: "Cached documentation",
      });
    }),
  ),
);

it.effect("installation rejects a declared style that is absent from the package", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { source } = yield* installedFixture(home);
      yield* Effect.promise(() =>
        editPackage(source, (manifest) => ({ ...manifest, styles: ["missing.css"] })),
      );

      expect(
        Cause.squash(yield* Effect.flip(Effect.sandbox(installOver(quarks, source)))),
      ).toMatchObject({ message: expect.stringContaining("missing.css") });
    }),
  ),
);

it.effect("an invalid registry yields a visible startup diagnostic without rewriting it", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      yield* Effect.promise(() => mkdir(home));
      const registryFile = join(home, "installed.json");
      yield* Effect.promise(() => writeFile(registryFile, "{broken registry\n"));

      const result = yield* quarks.loadForMatter;

      expect(result.quarks).toEqual([]);
      expect(result.error).toEqual(expect.any(String));
      expect(yield* Effect.promise(() => readFile(registryFile, "utf8"))).toBe(
        "{broken registry\n",
      );
    }),
  ),
);

it.effect(
  "a list of quarks gone from a home whose quarks kept data is a failure, so nothing is collected as uninstalled",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        yield* installedFixture(home);
        yield* Effect.promise(() => mkdir(join(home, "quarks", "sample"), { recursive: true }));
        yield* Effect.promise(() => rm(join(home, "installed.json")));

        const result = yield* quarks.loadForMatter;

        expect(result.quarks).toEqual([]);
        expect(result.error).toEqual(expect.any(String));
        expect(result.report).toContain("installed.json");
      }),
    ),
);

it.effect("a home with no list and no quark's data is a first use", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      yield* Effect.promise(() => mkdir(home));

      expect(yield* quarks.loadForMatter).toEqual({ quarks: [] });
    }),
  ),
);

it.effect.each([undefined, "undeclared"])(
  "installation rejects an agent operation with effect %s",
  (effect) =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const { source } = yield* installedFixture(home);
        yield* Effect.promise(() =>
          editPackage(source, (manifest) => ({
            ...manifest,
            operations: [
              {
                name: "sample_change",
                effect,
                description: "Change sample",
                service: "sample.workspace",
                member: "change",
                inputSchema: { type: "object" },
              },
            ],
          })),
        );
        expect(
          Cause.squash(yield* Effect.flip(Effect.sandbox(installOver(quarks, source)))),
        ).toBeInstanceOf(Error);
        expect((yield* quarks.load)[0]?.error).toBeUndefined();
      }),
    ),
);

const git = (commit: string) => ({
  kind: "git" as const,
  url: "git@bitbucket.org:team/quarks.git",
  ref: "main",
  path: "sample",
  commit,
  tree: "c".repeat(40),
});
const read = async (home: string) =>
  JSON.parse(await readFile(join(home, "installed.json"), "utf8"));

it.effect(
  "an install records its source; a reinstall is the same installation, its old package gone once nothing runs it",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const { source } = yield* installedFixture(home);
        const first = yield* Effect.promise(() => read(home));
        expect(first.sample.source).toEqual({ kind: "folder", path: source });

        yield* Effect.promise(() =>
          writeFile(join(source, QUARK_PACKAGE.renderer), "export default { second: true };\n"),
        );
        yield* installOver(quarks, source);
        const entry = (yield* Effect.promise(() => read(home))).sample;
        expect(entry).toMatchObject({ installation: first.sample.installation });
        expect(entry.hash).not.toBe(first.sample.hash);
        yield* quarks.collectPackages([first.sample.hash]);
        expect((yield* Effect.promise(() => readdir(join(home, "packages")))).sort()).toEqual(
          [first.sample.hash, entry.hash].sort(),
        );
        yield* quarks.collectPackages([]);
        expect(yield* Effect.promise(() => readdir(join(home, "packages")))).toEqual([entry.hash]);
      }),
    ),
);

it.effect("what a crash left being copied goes as Matter starts, and a package stays", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      yield* installedFixture(home);
      const left = join(home, "packages", ".install-left-by-a-crash");
      yield* Effect.promise(() => mkdir(left));
      yield* Effect.promise(() => writeFile(join(left, "quark.json"), "{}"));
      const kept = yield* Effect.promise(() => readdir(join(home, "packages")));
      yield* quarks.collectInstallLeftovers;
      expect((yield* Effect.promise(() => readdir(join(home, "packages")))).sort()).toEqual(
        kept.filter((name) => !name.startsWith(".install-")).sort(),
      );
      expect((yield* Effect.promise(() => read(home))).sample).toBeDefined();
    }),
  ),
);

it.effect("a Git install and a local one never overwrite each other", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { source } = yield* installedFixture(home);
      const before = yield* Effect.promise(() => read(home));
      expect(
        yield* Effect.flip(installOver(quarks, source, { source: git("a".repeat(40)) })),
      ).toMatchObject(
        expect.objectContaining({
          code: "QUARK_ID_TAKEN",
          agentGuidance: expect.stringContaining(source),
        }),
      );
      expect(yield* Effect.promise(() => read(home))).toEqual(before);
      expect(yield* Effect.promise(() => readdir(join(home, "packages")))).toEqual([
        before.sample.hash,
      ]);
    }),
  ),
);

it.effect(
  "a replace from another source runs its step first with the installation it keeps; one whose step fails installs nothing",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const { source, installed } = yield* installedFixture(home);
        const before = yield* Effect.promise(() => read(home));
        const failed = new Error("Not now");
        expect(
          yield* Effect.flip(
            installOver(quarks, source, {
              source: git("a".repeat(40)),
              replace: () => Effect.fail(failed),
            }),
          ),
        ).toBe(failed);
        expect(yield* Effect.promise(() => read(home))).toEqual(before);
        const replaced: string[] = [];
        const replace = (installation: string) =>
          Effect.sync(() => {
            replaced.push(installation);
          });
        yield* installOver(quarks, source, { source: git("a".repeat(40)), replace });
        expect(yield* quarks.load).toMatchObject([
          { installation: installed.installation, source: { kind: "git" } },
        ]);
        // Installed again from that source, it replaces nothing.
        yield* installOver(quarks, source, { source: git("a".repeat(40)), replace });
        expect(replaced).toEqual([installed.installation]);
      }),
    ),
);

it.effect(
  "an install bound to what was asked refuses another quark, another installation or another package",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;
        const { installed, source } = yield* installedFixture(home);
        const { installation, revision } = installed;
        // Each from the place it is installed from: only what it was asked over tells them apart.
        const from = { source: installed.source };
        const refused = (target: InstallTarget, directory = source) =>
          Effect.map(Effect.flip(quarks.install(directory, { ...from, target })), (refusal) =>
            expect(refusal).toMatchObject({ code: "QUARK_CHANGED" }),
          );
        // Asked when nothing held the ID.
        yield* refused({ id: "sample", over: null });
        yield* refused({ id: "sample", over: { installation: "another" } });
        yield* refused({ id: "sample", over: { installation, revision: "0".repeat(64) } });
        // Asked as another quark than the package says, when nothing holds either ID.
        const stray = join(home, "..", "stray");
        yield* Effect.promise(() => mkdir(stray));
        yield* Effect.promise(() => writePackage(stray, { id: "stray" }));
        yield* refused({ id: "wanted", over: null }, stray);
        expect(yield* Effect.promise(() => read(home))).toEqual({
          sample: expect.objectContaining({ hash: revision }),
        });

        // Over that installation, at the package seen or whichever it has by now.
        yield* quarks.install(source, {
          ...from,
          target: { id: "sample", over: { installation, revision } },
        });
        const next = join(home, "..", "next");
        yield* Effect.promise(() => mkdir(next));
        yield* Effect.promise(() => writePackage(next, { title: "Sample", version: "2.0.0" }));
        yield* quarks.install(next, { ...from, target: { id: "sample", over: { installation } } });
        expect((yield* Effect.promise(() => read(home))).sample).toMatchObject({
          installation,
          manifest: { version: "2.0.0" },
        });
        // The package they saw is no longer the one installed.
        yield* refused({ id: "sample", over: { installation, revision } }, next);
      }),
    ),
);

it.effect.skipIf(process.platform === "win32")(
  "a package that differs only in whether a file may run is another package",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;
        const { installed, source } = yield* installedFixture(home);
        const helper = join(QUARK_PACKAGE.directory, "helper.sh");
        const stored = Effect.gen(function* () {
          const [quark] = yield* quarks.load;
          if (!quark) throw new Error("Nothing installed");
          const { mode } = yield* Effect.promise(() => stat(join(quark.directory, helper)));
          return { revision: quark.revision, runs: (mode & 0o100) !== 0 };
        });
        yield* Effect.promise(() =>
          writeFile(join(source, helper), "#!/bin/sh\n", { mode: 0o644 }),
        );
        yield* installOver(quarks, source);
        const plain = yield* stored;
        expect(plain).toEqual({
          revision: expect.not.stringMatching(installed.revision),
          runs: false,
        });
        // The same bytes, now a program: the stored copy must become one too.
        yield* Effect.promise(() => chmod(join(source, helper), 0o755));
        yield* installOver(quarks, source);
        expect(yield* stored).toEqual({
          revision: expect.not.stringMatching(plain.revision),
          runs: true,
        });
      }),
    ),
);

it.effect("remove drops the entry; packages go once nothing uses or runs them; data stays", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const { installed } = yield* installedFixture(home);
      const data = join(home, "quarks", "sample");
      yield* Effect.promise(() => mkdir(data, { recursive: true }));
      yield* Effect.promise(() => writeFile(join(data, "notes.json"), "{}"));
      expect(
        yield* Effect.flip(quarks.remove({ ...identityOf(installed), revision: "0".repeat(64) })),
      ).toMatchObject(expect.objectContaining({ code: "QUARK_CHANGED" }));
      // The same package, as from another source than the one the person was shown.
      expect(
        yield* Effect.flip(
          quarks.remove(identityOf(installed), { kind: "folder", path: "/elsewhere" }),
        ),
      ).toMatchObject(expect.objectContaining({ code: "QUARK_CHANGED" }));
      yield* quarks.remove(identityOf(installed), installed.source);
      expect(yield* Effect.promise(() => read(home))).toEqual({});
      yield* quarks.collectPackages([installed.revision]);
      expect(yield* Effect.promise(() => readdir(join(home, "packages")))).toEqual([
        installed.revision,
      ]);
      yield* quarks.collectPackages([]);
      expect(yield* Effect.promise(() => readdir(join(home, "packages")))).toEqual([]);
      expect(yield* Effect.promise(() => readFile(join(data, "notes.json"), "utf8"))).toBe("{}");
    }),
  ),
);

it.effect(
  "a removal reviewed before reinstall cannot remove the identical package's new installation",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;

        const { installed, source } = yield* installedFixture(home);
        const reviewed = identityOf(installed);
        yield* quarks.remove(reviewed);
        yield* installOver(quarks, source);
        const [replacement] = yield* quarks.load;
        expect(replacement).toMatchObject({
          revision: installed.revision,
          source: installed.source,
        });
        expect(replacement?.installation).not.toBe(reviewed.installation);

        expect(yield* Effect.flip(quarks.remove(reviewed))).toMatchObject(
          expect.objectContaining({ code: "QUARK_CHANGED" }),
        );
        expect(yield* quarks.load).toEqual([replacement]);
      }),
    ),
);

it.effect(
  "a build reads the packages only while no change runs: one asked during a removal starts once it is done",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;
        const { installed } = yield* installedFixture(home);
        // The removal is writing the registry, and holds every change and read until it has.
        const rename = holdRename((to) => to === join(home, "installed.json"));
        const removed = yield* quarks
          .remove(identityOf(installed), installed.source)
          .pipe(Effect.forkScoped);
        yield* Effect.promise(() => rename.entered);
        let started = false;
        const reading = yield* quarks
          .holdingPackages(
            Effect.sync(() => {
              started = true;
            }),
          )
          .pipe(Effect.forkScoped);
        yield* Effect.yieldNow;
        expect(started).toBe(false);
        rename.release();
        yield* Fiber.join(removed);
        yield* Fiber.join(reading);
        expect(started).toBe(true);
      }),
    ),
);

it.effect("changes asked at once all land, one after another", () =>
  inRegistry((home) =>
    Effect.gen(function* () {
      const quarks = yield* InstalledQuarks;

      const ids = Array.from({ length: 24 }, (_, index) => `quark-${index}`);
      for (const id of ids) {
        const source = join(home, "sources", id);
        yield* Effect.promise(() => writePackage(source, { id }));
        yield* installOver(quarks, source);
      }
      for (const enabled of [false, true]) {
        // Each change reads the registry and writes it back: two at once would lose one.
        yield* Effect.forEach(ids, (id) => quarks.setEnabled(id, enabled), {
          concurrency: ids.length,
        });
        const loaded = yield* quarks.load;
        expect(loaded.filter((quark) => quark.enabled !== enabled)).toEqual([]);
      }
    }),
  ),
);

it.effect(
  "an install given up as its record is written is carried through: the list never names a package that is gone",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() => tempFolder("registry"));
      const home = join(root, "home");
      const source = join(root, "source");
      yield* Effect.promise(() => mkdir(source));
      yield* Effect.promise(() =>
        writePackage(source, { title: "Sample", description: "Cached documentation" }),
      );
      // The home's files, where a write that has landed waits to be let go.
      const written = yield* Deferred.make<void>();
      const letGo = yield* Deferred.make<void>();
      const files = Layer.effect(
        HomeFiles,
        Effect.map(HomeFiles, (real) =>
          HomeFiles.of({
            ...real,
            write: (path, format, value) =>
              real
                .write(path, format, value)
                .pipe(
                  Effect.andThen(Deferred.succeed(written, undefined)),
                  Effect.andThen(Deferred.await(letGo)),
                ),
          }),
        ),
      ).pipe(Layer.provide(HomeFiles.layer));
      yield* Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;
        const installing = yield* Effect.forkScoped(
          quarks.install(source, { target: { id: "sample", over: null } }),
        );
        yield* Deferred.await(written);
        const givenUp = yield* Effect.forkScoped(Fiber.interrupt(installing));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(letGo, undefined);
        yield* Fiber.join(givenUp);
        const [installed] = yield* quarks.load;
        expect(installed?.error).toBeUndefined();
        expect(yield* Effect.promise(() => readdir(join(home, "packages")))).toEqual([
          installed?.revision,
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          InstalledQuarks.layer.pipe(Layer.provide(files), Layer.provide(Home.layerTest(home))),
        ),
      );
    }),
);

it.effect("closing the home waits for a change of the installed quarks that was asked", () =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => tempFolder("registry"));
    const home = join(root, "home");
    const layer = onHome(home, InstalledQuarks.layer);
    yield* installedFixture(home).pipe(Effect.provide(layer));
    const scope = yield* Scope.make();
    const quarks = yield* Effect.provide(
      InstalledQuarks,
      yield* Layer.buildWithScope(layer, scope),
    );
    // As a promise owner asks it: nothing waits on the change but the home.
    yield* Effect.forkScoped(quarks.setEnabled("sample", false));
    yield* Effect.yieldNow;
    yield* Scope.close(scope, Exit.void);
    const [reopened] = yield* InstalledQuarks.use((installed) => installed.load).pipe(
      Effect.provide(layer),
    );
    expect(reopened?.enabled).toBe(false);
  }),
);

it.effect("closing the home waits for an install that was asked, from its copy on", () =>
  Effect.gen(function* () {
    const root = yield* Effect.promise(() => tempFolder("registry"));
    const home = join(root, "home");
    const source = join(root, "source");
    yield* Effect.promise(() => mkdir(source));
    yield* Effect.promise(() =>
      writePackage(source, { title: "Sample", description: "Cached documentation" }),
    );
    const layer = onHome(home, InstalledQuarks.layer);
    const scope = yield* Scope.make();
    const quarks = yield* Effect.provide(
      InstalledQuarks,
      yield* Layer.buildWithScope(layer, scope),
    );
    // As a promise owner asks it: nothing waits on the install but the home.
    yield* Effect.forkScoped(quarks.install(source, { target: { id: "sample", over: null } }));
    yield* Effect.yieldNow;
    yield* Scope.close(scope, Exit.void);
    const [installed] = yield* InstalledQuarks.use((each) => each.load).pipe(Effect.provide(layer));
    expect(installed).toMatchObject({ manifest: { id: "sample" }, error: undefined });
  }),
);

it.effect.skipIf(process.platform === "win32")(
  "a quarks folder Matter may not read, with the list gone, is a list that can't be read, never a start that dies",
  () =>
    inRegistry((home) =>
      Effect.gen(function* () {
        const quarks = yield* InstalledQuarks;
        const data = join(home, "quarks");
        yield* Effect.acquireRelease(
          Effect.promise(async () => {
            await mkdir(data, { recursive: true });
            await chmod(data, 0o000);
          }),
          () => Effect.promise(() => chmod(data, 0o700)),
        );
        const loaded = yield* quarks.loadForMatter;
        expect(loaded).toMatchObject({
          quarks: [],
          error: "Matter can't read its list of installed quarks",
        });
        expect(loaded.report).toContain("HOME_FILE_UNREADABLE");
      }),
    ),
);

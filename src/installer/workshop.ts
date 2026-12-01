import { createHash, randomUUID } from "node:crypto";
import { access, cp, lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { workshopOf } from "../home/conversation-files.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { writeDevelopment } from "../sdk/build/development.ts";
import { errorOf, recover } from "../sdk/build/effects.ts";
import { fillKit } from "../sdk/build/fill-kit.ts";
import { isGenerated } from "../sdk/build/generated.ts";
import { linkPackage } from "../sdk/build/package-link.ts";
import { isSnapshot, readyFor, SNAPSHOT_READY } from "../sdk/build/snapshot-path.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/errors.ts";
import { fileCause, missingFile, removeTree, replace } from "../sdk/files.ts";
import { type Contract, contractsOf, matterPackages } from "./build.ts";
import { DiskFailed, diskFailed, type KitUnavailable, onDisk } from "./failures.ts";
import { writeNodeTools } from "./launchers.ts";
import { collectSnapshots, removeSnapshot, selectSnapshot } from "./snapshots.ts";

/*
 * Matter's workshop, `<home>/workshop/`, where Matter's agent builds quarks,
 * each in a folder of its own that Matter never touches. Matter owns two
 * folders there, whose names no quark takes: `node_modules/`, Matter's
 * packages as a quark builds against them, with Matter's
 * own Node and the tools that run on it (`NODE_TOOLS`) in `.bin/`; and
 * `examples/`, the starter, one small quark per pattern, and the quarks Matter
 * ships preinstalled (`quarks/`), as worked examples. Both are made from
 * the running Matter's own files, so a Matter moved or updated never leaves a
 * link to where it was.
 */

interface WorkshopSources {
  /** Matter's own folder, holding `templates/`, `quarks/` and `node_modules/`: the
   * checkout under pnpm dev, or the packaged app's folder. */
  matter: string;
  /** The Node the workshop's tools run on: Electron's binary, run as Node, or node. */
  node: string;
  /** The kit this Matter selected once at startup. */
  packages: Effect.Effect<string, KitUnavailable>;
}

/** The two folders Matter owns at the top of its workshop, by the names it
 * makes them under: the person's own things are everything else there. */
export const WORKSHOP_OWN = { examples: "examples", modules: "node_modules" } as const;

/** What marks `examples/` as Matter's: a quark an agent named `examples` has none, and stays. */
const EXAMPLES_MARK = ".matter-examples";
/** A folder being made, renamed into place once whole; one a crash left is removed at the next start. */
const STAGING = ".matter-staging-";

const exists = (path: string) =>
  step(() => access(path)).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** Every way making the workshop fails. */
export type WorkshopFailure = CodedFailure | KitUnavailable | DiskFailed;

/** The workshop is a link to somewhere else, so it isn't Matter's to fill. */
class WorkshopLinked extends matterFailure<WorkshopLinked>()("WORKSHOP_LINKED", {
  fields: { report: Schema.String },
  message: "Agents can't build quarks with this Matter as it's set up",
  agentGuidance: "Use a Matter home whose workshop folder is its own.",
}) {}
/** The development folder is a link to somewhere else. */
class DevelopmentLinked extends matterFailure<DevelopmentLinked>()("WORKSHOP_LINKED", {
  fields: { report: Schema.String },
  message: "Agents can't build quarks with this Matter as it's set up",
  agentGuidance: "Use a Matter home whose development folder is its own.",
}) {}
/** The examples' folder holds files that aren't Matter's: `templates` is
 * where Matter's own copy of them is. */
class ExamplesOccupied extends matterFailure<ExamplesOccupied>()("EXAMPLES_OCCUPIED", {
  fields: { templates: Schema.String, report: Schema.String },
  message: "Matter's examples for agents weren't placed: their folder holds other files",
  agentGuidance: ({ templates }) => `Examples are also in ${templates}.`,
}) {}

const step = onDisk;

/**
 * The workshop as Matter keeps it: made as Matter starts (`start`), and its
 * packages made again after each change to the installed quarks (`changed`),
 * so the contracts of the providers installed since are there too. One change
 * at a time; a failure is the caller's to say, never stops Matter, whose
 * installs build on in their own scratch copy, and leaves no last-good
 * contract selection behind. The caller's interruption, as Matter quits, ends
 * the work between its steps, each of which swaps a whole folder in: the next
 * start makes it again.
 */
export const makeWorkshop = (home: string, sources: WorkshopSources) =>
  Effect.gen(function* () {
    const turn = (yield* Semaphore.make(1)).withPermit;
    const workshop = workshopOf(home);
    /** The examples' contracts, found as Matter starts. */
    const examples = yield* Ref.make<Contract[]>([]);
    const inTurn = <A>(work: Effect.Effect<A, WorkshopFailure>) =>
      turn(
        work.pipe(
          Effect.tapError((error) =>
            // Never leave a last-good contract selection after a failed update.
            writeDevelopment(home, { problem: problemOf(error) })
              .pipe(recover((cause) => Effect.fail(diskFailed(errorOf(cause)))))
              .pipe(Effect.ignore),
          ),
        ),
      );
    const linked = () =>
      step(() => lstat(workshop))
        .pipe(Effect.catch(() => Effect.succeed(undefined)))
        .pipe(Effect.map((found) => found?.isSymbolicLink() === true));
    return {
      /** Makes the workshop as Matter starts, answering why the examples
       * weren't placed, when they weren't: that stops nothing else. */
      start: (quarks: readonly InstalledQuark[]) =>
        inTurn(
          Effect.gen(function* () {
            // A workshop linked elsewhere, into a repository say, isn't Matter's to
            // fill: its node_modules would be replaced on every start.
            if (yield* linked())
              return yield* Effect.fail(new WorkshopLinked({ report: `${workshop} is a link` }));
            yield* step(() => mkdir(workshop, { recursive: true, mode: 0o700 }));
            for (const entry of yield* step(() => readdir(workshop)))
              if (entry.startsWith(STAGING))
                yield* removeTree(join(workshop, entry)).pipe(
                  Effect.mapError((failure) => diskFailed(fileCause(failure))),
                );
            const unplaced = yield* placeExamples(workshop, sources.matter).pipe(
              Effect.as(undefined),
              Effect.catch((error) => Effect.succeed(error)),
            );
            const found = unplaced ? [] : yield* exampleContracts(join(workshop, "examples"));
            yield* Ref.set(examples, found);
            yield* linkPackages(workshop, sources, [...contractsOf(quarks), ...found], true);
            return { unplaced };
          }),
        ),
      /** Makes its packages again for `quarks`, the set installed now. */
      changed: (quarks: readonly InstalledQuark[]) =>
        inTurn(
          Effect.gen(function* () {
            if (yield* linked()) return;
            yield* linkPackages(workshop, sources, [
              ...contractsOf(quarks),
              ...(yield* Ref.get(examples)),
            ]);
          }),
        ),
    };
  });

/** Replaces generated aliases; failure restores their directory and is
 * reported. The immutable files those aliases name remain available. */
const swapIn = Effect.fn("swapIn")(function* (made: string, target: string) {
  const aside = `${made}-old`;
  const had = yield* replace(target, aside)
    .pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))))
    .pipe(
      Effect.as(true),
      Effect.catchIf(
        (error) => error instanceof DiskFailed && missingFile(error.cause),
        () => Effect.succeed(false),
      ),
    );
  yield* replace(made, target)
    .pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))))
    .pipe(
      Effect.onError(() =>
        had
          ? replace(aside, target)
              .pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))))
              .pipe(Effect.ignore)
          : Effect.void,
      ),
    );
  if (had)
    yield* removeTree(aside).pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))));
});

/** Makes a folder aside, then swaps it into place whole. */
const makeInPlace = <E>(
  workshop: string,
  name: string,
  make: (folder: string) => Effect.Effect<void, E>,
) =>
  Effect.suspend(() => {
    const staging = join(workshop, `${STAGING}${randomUUID()}`);
    return make(staging).pipe(
      Effect.andThen(swapIn(staging, join(workshop, name))),
      Effect.catchCause((cause) =>
        removeTree(staging)
          .pipe(Effect.mapError((failure) => diskFailed(fileCause(failure))))
          .pipe(Effect.andThen(Effect.failCause(cause))),
      ),
      Effect.uninterruptible,
    );
  });

/** The starter, examples and shipped quarks, copied so edits stay in the
 * workshop, each written for this kit. */
const placeExamples = Effect.fn("placeExamples")(function* (workshop: string, matter: string) {
  const examples = join(workshop, "examples");
  if ((yield* exists(examples)) && !(yield* exists(join(examples, EXAMPLES_MARK))))
    return yield* new ExamplesOccupied({
      templates: join(matter, "templates"),
      report: `${examples} isn't Matter's`,
    });
  const filter = (path: string) => !isGenerated(basename(path));
  yield* makeInPlace(workshop, WORKSHOP_OWN.examples, (folder) =>
    Effect.gen(function* () {
      yield* step(() =>
        cp(join(matter, "templates", "examples"), folder, { recursive: true, filter }),
      );
      yield* step(() =>
        cp(join(matter, "templates", "quark"), join(folder, "starter"), {
          recursive: true,
          filter,
        }),
      );
      yield* step(() => cp(join(matter, "quarks"), folder, { recursive: true, filter }));
      for (const entry of yield* step(() => readdir(folder, { withFileTypes: true })))
        if (entry.isDirectory())
          yield* fillKit(join(folder, entry.name)).pipe(
            recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
          );
      yield* step(() =>
        writeFile(
          join(folder, EXAMPLES_MARK),
          "Matter's examples: Matter replaces this folder as it starts. Copy an example before changing it.\n",
        ),
      );
    }),
  );
});

/** Each example's public contract, under its owner's name. */
const exampleContracts = Effect.fn("exampleContracts")(function* (examples: string) {
  const contracts: Contract[] = [];
  const read = Effect.fnUntraced(function* (file: string) {
    const text = yield* step(() => readFile(file, "utf8")).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (text === undefined) return undefined;
    // Keep the native JSON report and the existing serialized bytes.
    return yield* Effect.try({
      // @effect-diagnostics-next-line globalJsonInEffect:off
      try: () => JSON.parse(text) as Record<string, unknown>,
      catch: diskFailed,
    });
  });
  for (const name of yield* step(() => readdir(examples))) {
    const directory = join(examples, name, "public");
    const manifest = yield* read(join(directory, "package.json"));
    const quark = yield* read(join(examples, name, "quark.json"));
    if (typeof manifest?.name === "string" && typeof quark?.id === "string")
      contracts.push({ name: manifest.name, directory, owner: quark.id });
  }
  return contracts;
});

/** Matter's packages, the installed providers' contracts and then the
 * examples', and the launchers, in a new `node_modules`. */
const linkPackages = (
  workshop: string,
  sources: WorkshopSources,
  installed: Contract[],
  collect = false,
) =>
  Effect.gen(function* () {
    const packages = yield* sources.packages;
    // A generation is published whole and stays unchanged during the run; the
    // kit itself never gains contracts.
    const key = createHash("sha256")
      // A path and plain data, which stringify can't refuse.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      .update(JSON.stringify([packages, installed]))
      .digest("hex");
    const home = join(workshop, "..");
    const snapshot = join(home, "development", key);
    const root = join(home, "development");
    const modules = join(snapshot, "node_modules");
    const present = yield* step(() => lstat(root)).pipe(
      Effect.catchIf(
        (error) => error instanceof DiskFailed && missingFile(error.cause),
        () => Effect.succeed(undefined),
      ),
    );
    if (present?.isSymbolicLink())
      return yield* new DevelopmentLinked({ report: `${root} is a link` });
    const made = yield* isSnapshot(snapshot, "development").pipe(
      recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
    );
    if (!made) {
      const staging = join(root, `.staging-${randomUUID()}`);
      yield* Effect.gen(function* () {
        const stagedModules = join(staging, "node_modules");
        yield* matterPackages(packages, stagedModules, installed);
        for (const contract of installed)
          if (contract.quark)
            yield* step(() =>
              cp(contract.quark as string, join(stagedModules, contract.name, "quark"), {
                recursive: true,
              }),
            );
        yield* step(() => writeFile(join(staging, SNAPSHOT_READY), readyFor("development")));
        yield* removeSnapshot(snapshot);
        yield* replace(staging, snapshot).pipe(
          Effect.mapError((failure) => diskFailed(fileCause(failure))),
        );
      }).pipe(
        Effect.ensuring(removeTree(staging).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
      );
    }
    yield* makeInPlace(workshop, WORKSHOP_OWN.modules, (folder) =>
      Effect.gen(function* () {
        yield* step(() => mkdir(folder, { recursive: true }));
        for (const entry of yield* step(() => readdir(modules))) {
          if (entry.startsWith("@")) {
            for (const name of yield* step(() => readdir(join(modules, entry)))) {
              const target = yield* step(() => realpath(join(modules, entry, name)));
              yield* linkPackage(folder, `${entry}/${name}`, target).pipe(
                recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
              );
            }
          } else {
            const target = yield* step(() => realpath(join(modules, entry)));
            yield* linkPackage(folder, entry, target).pipe(
              recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
            );
          }
        }
        yield* writeNodeTools(join(folder, ".bin"), packages, sources.node);
      }),
    );
    yield* writeDevelopment(home, {
      kit: relative(home, packages),
      packages: relative(home, modules),
    }).pipe(recover((cause) => Effect.fail(diskFailed(errorOf(cause)))));
    yield* selectSnapshot(snapshot);
    if (collect) yield* collectSnapshots(root, snapshot);
  });

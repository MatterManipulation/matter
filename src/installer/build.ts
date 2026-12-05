import { spawn } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { STRICT } from "../home/file.ts";
import type { InstalledQuark } from "../home/registry.ts";
import { closedOrEnded, ownProcess } from "../owned-process.ts";
import { KIT_GUIDANCE } from "../sdk/build/build-failure.ts";
import { CONTRACT_OWNER } from "../sdk/build/contract-identity.ts";
import { errorOf, recover } from "../sdk/build/effects.ts";
import { KIT_PACKAGES } from "../sdk/build/kit-packages.ts";
import { linkKit } from "../sdk/build/links.ts";
import { packageLinkSource } from "../sdk/build/package-link.ts";
import { QUARK_PACKAGE } from "../sdk/build/package-manifest.ts";
import { QUARK_FILE } from "../sdk/build/source-manifest.ts";
import { matterFailureOf } from "../sdk/coded-error.ts";
import { failureAccount, problemAccount, problemOf } from "../sdk/errors.ts";
import { FileError, missingFile, removeTree } from "../sdk/files.ts";
import { kitStanding } from "../sdk/kit-version.ts";
import { tryPromiseToEnd } from "../settled-promise.ts";
import {
  type BuildOrigin,
  type CarriedFailure,
  DiskFailed,
  diskFailed,
  onDisk,
  QuarkBuildFailedError,
  QuarkNeedsUpdateError,
} from "./failures.ts";
import { entryOf, writeNodeTools } from "./launchers.ts";
import { recordRuntime } from "./package-runtime.ts";
import { within } from "./within.ts";

/** A failure's code, words and report, as one report. */
const codedReport = problemAccount;

/** The fields of the quark.json the build reads when its source is written
 * for an older kit than this Matter's; none otherwise, or when it can't be
 * read, which the build then says. */
const olderSource = Effect.fn("olderSource")(function* (
  folder: string,
  reviewed: string | undefined,
) {
  const text =
    reviewed ??
    (yield* Effect.tryPromise({
      try: () => readFile(join(folder, QUARK_FILE), "utf8"),
      catch: (cause) => new FileError({ cause }),
    }).pipe(Effect.catch(() => Effect.succeed(undefined))));
  if (text === undefined) return undefined;
  return yield* Effect.try({
    try: () => {
      // Keep the native JSON report and the existing serialized bytes.
      // @effect-diagnostics-next-line globalJsonInEffect:off
      const raw: unknown = JSON.parse(text);
      return kitStanding(raw) === "older" ? raw : undefined;
    },
    catch: diskFailed,
  }).pipe(Effect.catch(() => Effect.succeed(undefined)));
});

/** What a build needs of Matter: its kit, a Node to run on, and the
 * contracts installed providers offer, lent for as long as `use` reads them. */
export interface BuildEnvironment {
  /** Matter's selected kit's packages. */
  packages: string;
  /** A Node runtime to build with: Electron's own binary, run as Node, or node. */
  node: string;
  contracts<A, E>(
    use: (contracts: readonly Contract[]) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E>;
}

// Far past a healthy build, even during a pass over every quark on a busy
// laptop; meanwhile the person can cancel it.
const BUILD_TIMEOUT_MS = 300_000;
const INSTALL_TIMEOUT_MS = 300_000;
const OUTPUT_TAIL = 8_000;

const exists = (path: string) =>
  Effect.tryPromise({ try: () => stat(path), catch: (cause) => new FileError({ cause }) }).pipe(
    Effect.as(true),
    Effect.catch(() => Effect.succeed(false)),
  );

/** Whether a folder's packages are installed, whichever tool put them in
 * its `node_modules`: every one its package.json needs, dev tooling included
 * since its build is among them; a link `matter-quark` made to the kit isn't
 * one. An optional one may be absent where npm left it out, as one made for
 * another system, which only npm's own record of an install there (its
 * hidden lockfile) tells from never installed; with no `package-lock.json`
 * nothing can install it, and its absence is the quark's to handle. */
export const packagesInstalled = Effect.fn("packagesInstalled")(function* (folder: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(join(folder, "package.json"), "utf8"),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => missingFile(cause),
      () => Effect.succeed(undefined),
    ),
    Effect.catch(() => Effect.fail(QuarkBuildFailedError.of("package.json is not valid JSON"))),
  );
  if (text === undefined) return true;
  const manifest = yield* Effect.try({
    // Keep the native JSON report and the existing serialized bytes.
    try: () =>
      // @effect-diagnostics-next-line globalJsonInEffect:off
      JSON.parse(text) as {
        dependencies?: object;
        devDependencies?: object;
        optionalDependencies?: object;
      },
    catch: () => QuarkBuildFailedError.of("package.json is not valid JSON"),
  });
  const modules = join(folder, "node_modules");
  const absent = Effect.fnUntraced(function* (name: string) {
    const path = join(modules, name);
    return (
      !(yield* exists(path)) ||
      Boolean(
        yield* packageLinkSource(path).pipe(
          recover((cause) => Effect.fail(diskFailed(errorOf(cause)))),
        ),
      )
    );
  });
  const { optional, needed } = yield* Effect.try({
    try: () => {
      // As npm reads them: optional wins over dependencies, dev tooling still needs it.
      const optional = Object.keys(manifest.optionalDependencies ?? {});
      const needed = new Set([
        ...Object.keys(manifest.dependencies ?? {}).filter((name) => !optional.includes(name)),
        ...Object.keys(manifest.devDependencies ?? {}),
      ]);
      return { optional, needed };
    },
    catch: diskFailed,
  });
  for (const name of needed) if (yield* absent(name)) return false;
  for (const name of optional)
    if (!needed.has(name) && (yield* absent(name)))
      return (
        (yield* exists(join(modules, ".package-lock.json"))) ||
        !(yield* exists(join(folder, "package-lock.json")))
      );
  return true;
});

/**
 * Builds a quark's source folder into a package in a temporary folder of
 * the caller's scope, with the installed Matter's kit: the Matter that runs
 * a quark is the one that built it. A folder missing any of its packages has
 * them installed first, from its `package-lock.json` (required), which
 * writes its `node_modules`. Ordinary dependencies keep their versions;
 * Matter refreshes its editor links to this kit before staging source and
 * linking ordinary dependencies. Nothing is built inside the folder or
 * Matter's own checkout. The caller's interruption ends the tool running and
 * its process group before this answers.
 */
export const buildQuark = Effect.fn("buildQuark")(function* (
  environment: BuildEnvironment,
  folder: string,
  {
    reviewed,
    moved,
    origin = { kind: "folder" },
  }: {
    /** The quark.json a person reviewed: install scripts may rewrite the file,
     * and the build reads what was reviewed. */
    reviewed?: string;
    /** Each step as it starts, for whoever waits on the build. */
    moved: (step: "packages" | "building") => Effect.Effect<void>;
    /** Where its source came from: a folder unless said. */
    origin?: BuildOrigin;
  },
) {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "matter-build-"))),
    (made) => removeTree(made).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
  );
  const kitPackages = environment.packages;
  // Given up, each waits for what it writes into `root` to stop (`tryPromiseToEnd`):
  // the scope removes `root` after.
  const files = <A>(work: () => Promise<A>) =>
    tryPromiseToEnd({ try: work, catch: buildFailed("Matter couldn't prepare the build") });
  // Matter's Node and npm, which installing the quark's packages runs on.
  const tools = join(root, "bin");
  yield* writeNodeTools(tools, kitPackages, environment.node).pipe(
    Effect.mapError((error) => buildFailed("Matter couldn't prepare the build")(error.cause)),
    Effect.uninterruptible,
  );
  const packages = join(folder, "node_modules");
  const keepReviewed =
    reviewed === undefined
      ? Effect.void
      : files(() => writeFile(join(folder, QUARK_FILE), reviewed));
  yield* keepReviewed;
  const installed = yield* packagesInstalled(folder).pipe(
    Effect.mapError((error) =>
      error instanceof QuarkBuildFailedError
        ? error
        : buildFailed("Matter couldn't read package.json")(error.cause),
    ),
  );
  if (!installed) {
    yield* moved("packages");
    yield* installDependencies(environment, tools, folder);
    yield* keepReviewed;
  }
  // A source written for an older kit whose build fails needs an update:
  // whatever failed, its code stays in the report.
  const older = yield* olderSource(folder, reviewed);
  const output = join(root, "out");
  const source = join(root, "source");
  const modules = join(source, "node_modules");
  // A selected root junction becomes scratch source, rather than a link
  // back to the person's folder. Links within the source stay links.
  const originFolder = yield* files(() => realpath(folder));
  const copy = (contracts: readonly Contract[]) =>
    Effect.gen(function* () {
      yield* linkKit(folder, kitPackages, contracts).pipe(
        Effect.mapError((error) => {
          const problem = problemOf(error);
          // Matter's own kit, which no change to the source mends, as it is.
          if (NOT_THE_SOURCE.has(error.code)) return error;
          if (older) return QuarkNeedsUpdateError.of(older, codedReport(problem), origin);
          return QuarkBuildFailedError.of(codedReport(problem), {
            ...((problem.agentGuidance ?? problem.guidance)
              ? { guidance: problem.agentGuidance ?? problem.guidance }
              : {}),
          });
        }),
      );
      yield* Effect.gen(function* () {
        yield* files(() =>
          cp(originFolder, source, {
            recursive: true,
            filter: (path) => ![".git", "node_modules"].includes(basename(path)),
          }),
        );
        if (yield* exists(packages))
          for (const { name, path } of yield* packageEntries(packages)) {
            const destination = join(modules, name);
            yield* files(() => mkdir(dirname(destination), { recursive: true }));
            if ((yield* files(() => stat(path))).isDirectory()) {
              const real = yield* files(() => realpath(path));
              yield* linkFolder(real, destination);
            } else yield* files(() => copyFile(path, destination));
          }
        // The quark's own copy of a contract comes first, as package.json
        // names it, then what installed providers offer: read from the copy
        // this build made, so its source and contracts are of one moment.
        const carried = yield* carriedContracts(source);
        const placed = [
          ...carried,
          ...contracts.filter(({ name }) => !carried.some((own) => own.name === name)),
        ];
        yield* matterPackages(kitPackages, modules, placed);
        yield* files(() =>
          writeFile(
            join(root, "contracts.json"),
            JSON.stringify(placed.map(({ name }) => ({ name, directory: join(modules, name) }))),
          ),
        );
      }).pipe(
        Effect.mapError((error) =>
          error instanceof DiskFailed
            ? buildFailed("Matter couldn't prepare the build")(error.cause)
            : error,
        ),
      );
    });
  yield* environment.contracts(copy);
  yield* moved("building");
  const command = yield* entryOf(kitPackages, "@matter/sdk", "matter-quark").pipe(
    Effect.mapError((error) => buildFailed("Matter couldn't prepare the build")(error.cause)),
  );
  const failure = join(root, "failure.json");
  yield* run(
    environment.node,
    [
      command,
      "build",
      source,
      "--out",
      output,
      "--source-root",
      originFolder,
      "--contracts",
      join(root, "contracts.json"),
      "--failure",
      failure,
    ],
    { cwd: root, timeoutMs: BUILD_TIMEOUT_MS, what: "The build", guidance: KIT_GUIDANCE },
  ).pipe(
    Effect.catch((error) =>
      Effect.flatMap(carriedFailure(failure), (carried) =>
        // The build's own failure, whatever its code; never one no change to
        // the source mends (`NOT_THE_SOURCE`), nor a timeout or a signal.
        older &&
        error instanceof QuarkBuildFailedError &&
        error.exited &&
        !NOT_THE_SOURCE.has(carried?.code ?? "")
          ? Effect.fail(
              QuarkNeedsUpdateError.of(older, codedReport(problemOf(carried ?? error)), origin),
            )
          : Effect.fail(carried ?? error),
      ),
    ),
  );
  // Built for this Matter's runtime: another builds it again.
  yield* recordRuntime(output).pipe(
    Effect.mapError((error) => buildFailed("Matter couldn't prepare the build")(error.cause)),
    Effect.uninterruptible,
  );
  return output;
});

/** What the kit's build fails with that no change to the source mends: a
 * provider it waits on, which Matter tries again, and Matter's own kit or the
 * home it was run for. An older source's build that ends with one fails with
 * it as it is, never as the source's need of an update. */
const NOT_THE_SOURCE: ReadonlySet<string> = new Set([
  "PROVIDER_MISSING",
  "KIT_UNAVAILABLE",
  "KIT_HOME_MISMATCH",
]);

/** A step of preparing the build that failed on the disk, as Matter's own. */
const buildFailed = (what: string) => (error: unknown) =>
  QuarkBuildFailedError.of(what, { report: failureAccount(error) });

/** The coded failure a build wrote, `--failure`, as the error it was: its
 * code is the build's own, never QUARK_BUILD_FAILED's. None when it wrote
 * none; one it wrote that can't be read is Matter's own failure. */
const carriedFailure = Effect.fn("carriedFailure")(function* (file: string) {
  const text = yield* Effect.tryPromise({
    try: () => readFile(file, "utf8"),
    catch: diskFailed,
  }).pipe(
    Effect.catchIf(
      (error) => missingFile(error.cause),
      () => Effect.succeed(undefined),
    ),
    Effect.mapError((error) =>
      buildFailed("Matter couldn't read why the build failed")(error.cause),
    ),
  );
  if (text === undefined) return undefined;
  // Keep the native JSON report and the existing serialized bytes.
  const failure = yield* Effect.try({
    // @effect-diagnostics-next-line globalJsonInEffect:off
    try: () => readCarried(JSON.parse(text), STRICT),
    catch: buildFailed("Matter couldn't read why the build failed"),
  });
  return matterFailureOf({
    code: failure.code,
    message: failure.message,
    ...(failure.guidance ? { guidance: failure.guidance } : {}),
    ...(failure.agentGuidance ? { agentGuidance: failure.agentGuidance } : {}),
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  }) satisfies CarriedFailure;
});

const readCarried = Schema.decodeUnknownSync(
  Schema.Struct({
    code: Schema.String.check(Schema.isMinLength(1)),
    message: Schema.String,
    guidance: Schema.optionalKey(Schema.String),
    agentGuidance: Schema.optionalKey(Schema.String),
    // An envelope's detail is an object whose keys don't shadow the envelope's.
    detail: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Json).check(
        Schema.makeFilter((detail) =>
          ["ok", "code", "message", "guidance"].some((key) => key in detail)
            ? "a detail with no key of the envelope's own"
            : undefined,
        ),
      ),
    ),
  }),
);

/** Resolve scopes before reading them, and link each package separately:
 * relative package links reached through a scope junction break on Windows.
 * `@matter` is left out: Matter's packages, the contracts the quark carries
 * (`carriedContracts`) and the installed providers' take its place, never a
 * contract npm fetched or one from outside the quark's folder. */
const packageEntries = Effect.fn("packageEntries")(function* (modules: string) {
  const root = yield* onDisk(() => realpath(modules));
  const entries: { name: string; path: string }[] = [];
  for (const name of yield* onDisk(() => readdir(root))) {
    if (name === "@matter" || name === ".bin" || name.startsWith(".matter-link-")) continue;
    const path = join(root, name);
    if (name.startsWith("@")) {
      const scope = yield* onDisk(() => realpath(path));
      for (const child of yield* onDisk(() => readdir(scope)))
        entries.push({ name: `${name}/${child}`, path: join(scope, child) });
    } else entries.push({ name, path });
  }
  return entries;
});

/** A contract package a provider offers: its name, `@matter/<id>`, its
 * folder, and the ID of the quark that offers it, which every copy Matter
 * places says (`CONTRACT_OWNER`). */
export interface Contract {
  name: string;
  directory: string;
  owner: string;
  quark?: string;
}

/** The provider contracts the quark in `folder` carries: each `@matter/<id>`
 * its own package.json names with a `file:` path inside the folder, links
 * resolved, whose package says whose it is (`CONTRACT_OWNER`). A kit package,
 * a registry version, a path that leaves the folder or a copy that names no
 * owner is none. Placed before an installed provider's of the same name. */
export const carriedContracts = Effect.fn("carriedContracts")(function* (folder: string) {
  const fields = yield* readPackageJson(folder);
  const carried: Contract[] = [];
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const specs = fieldOf(fields, field);
    if (!specs || typeof specs !== "object") continue;
    for (const [name, spec] of Object.entries(specs)) {
      if (!name.startsWith("@matter/") || KIT_PACKAGES.some((entry) => entry.name === name))
        continue;
      if (typeof spec !== "string" || !spec.startsWith("file:")) continue;
      const directory = resolve(folder, spec.slice("file:".length));
      if (!(yield* within(folder, directory))) continue;
      const owner = fieldOf(yield* readPackageJson(directory), CONTRACT_OWNER);
      if (typeof owner === "string" && !carried.some((each) => each.name === name))
        carried.push({ name, directory: yield* onDisk(() => realpath(directory)), owner });
    }
  }
  return carried;
});

/** A JSON object's field; none of anything else. */
const fieldOf = (json: unknown, key: string): unknown =>
  json && typeof json === "object" ? (json as Record<string, unknown>)[key] : undefined;

/** A folder's package.json, or none where it has none or isn't JSON: the
 * build then says what is wrong with it. */
const readPackageJson = (folder: string) =>
  Effect.tryPromise({
    try: () => readFile(join(folder, "package.json"), "utf8"),
    catch: (cause) => new FileError({ cause }),
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        // Keep the native JSON report and the existing serialized bytes.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        try: (): unknown => JSON.parse(text),
        catch: (cause) => new FileError({ cause }),
      }),
    ),
    Effect.catch(() => Effect.succeed(undefined)),
  );

/** How many quarks build at once: each build's type check keeps a core busy
 * and peaks near 750 MB, so half the cores Node counts and one per 4 GB of
 * memory, whichever is fewer, and at least one. */
export const BUILD_SLOTS = Math.max(
  1,
  Math.min(Math.floor(availableParallelism() / 2), Math.floor(totalmem() / 2 ** 32)),
);

/** The contracts the installed quarks offer, in their packages. */
export const contractsOf = (quarks: readonly InstalledQuark[]): Contract[] =>
  quarks.flatMap((quark) =>
    // Only a package that runs offers its contract: one waiting to be built
    // again, built for another runtime, is never read here.
    quark.manifest.contract && !quark.error
      ? [
          {
            name: quark.manifest.contract,
            directory: join(quark.directory, QUARK_PACKAGE.contract),
            owner: quark.manifest.id,
            quark: quark.directory,
          },
        ]
      : [],
  );

/** What a quark builds against, added where absent in `modules`:
 * Matter's packages from `packages`, and each contract as
 * `@matter/<id>`, the first of a name kept. The installer builds against it,
 * and the workshop is made of it. */
export const matterPackages = Effect.fn("matterPackages")(function* (
  packages: string,
  modules: string,
  contracts: readonly Contract[],
) {
  yield* onDisk(() => mkdir(join(modules, "@matter"), { recursive: true }));
  // Each package links to where it really is: on Windows a package manager's
  // relative link resolves from the path it was reached by, so one inside a
  // linked scope folder would lead nowhere.
  for (const { name } of KIT_PACKAGES) {
    const target = join(modules, name);
    if (yield* exists(target)) continue;
    yield* onDisk(() => mkdir(dirname(target), { recursive: true }));
    yield* linkFolder(yield* onDisk(() => realpath(join(packages, name))), target);
  }
  // Copied, not linked: a contract's own imports then resolve from here,
  // where Matter's packages are, not from the installed package's folder.
  for (const contract of contracts) {
    const target = join(modules, contract.name);
    if (yield* exists(target)) continue;
    yield* onDisk(() => cp(contract.directory, target, { recursive: true }));
    // The copy says whose it is, as a built contract does, so a build reads its owner here.
    const file = join(target, "package.json");
    const text = yield* onDisk(() => readFile(file, "utf8"));
    // Keep the native JSON report and the existing serialized bytes.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const fields = yield* Effect.try({ try: () => JSON.parse(text), catch: diskFailed });
    yield* onDisk(() =>
      writeFile(
        file,
        `${JSON.stringify({ ...fields, [CONTRACT_OWNER]: contract.owner }, null, 2)}\n`,
      ),
    );
  }
});

/** Links a folder: on Windows a junction, which needs no privilege. */
const linkFolder = (target: string, path: string) =>
  onDisk(() => symlink(target, path, process.platform === "win32" ? "junction" : "dir"));

/** Installs a folder's packages from its `package-lock.json` with `npm ci`,
 * and refuses packages with none: without one, the versions installed would
 * be the registry's latest, not the ones the quark was built with. npm is
 * Matter's own, on Matter's Node, so the person needs no Node or npm. A
 * package whose install script package.json doesn't approve fails the
 * install, rather than leaving a native module unbuilt. Dev dependencies
 * install too, whatever NODE_ENV the environment has: the type check and the
 * bundle read them. Run only where a package is missing, it replaces the
 * folder's `node_modules`, the kit's links with it (the build links them
 * again), and removes the one a failed or cut short install leaves: the next
 * install would take its packages as installed and skip npm. */
const installDependencies = (environment: BuildEnvironment, tools: string, folder: string) =>
  Effect.gen(function* () {
    if (!(yield* exists(join(folder, "package-lock.json"))))
      return yield* Effect.fail(
        QuarkBuildFailedError.of(
          "The quark's package.json has dependencies but no package-lock.json beside it",
          {
            guidance:
              "Install its packages with npm in its folder, which writes package-lock.json, then install it again.",
          },
        ),
      );
    const npm = yield* entryOf(environment.packages, "npm", "npm").pipe(
      Effect.mapError((error) => buildFailed("Matter's npm isn't there")(error.cause)),
    );
    yield* run(
      environment.node,
      // From npm's cache when it holds the packages, so a build again needs no network.
      [
        npm,
        "ci",
        "--include=dev",
        "--prefer-offline",
        "--no-audit",
        "--no-fund",
        "--strict-allow-scripts",
      ],
      { cwd: folder, timeoutMs: INSTALL_TIMEOUT_MS, what: "Installing the dependencies", tools },
    ).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : removeTree(join(folder, "node_modules")).pipe(
              Effect.catch(({ cause }) => Effect.die(cause)),
            ),
      ),
    );
  });

/** Runs one tool on Matter's Node in its own process group, killed whole at
 * its timeout or as its caller is interrupted; a failure carries the tail of
 * what it printed. Nothing answers while what it ended can still write: the
 * caller deletes the folder it wrote to. One not verified gone keeps its
 * record, which the next start reaps. */
const run = (
  node: string,
  args: string[],
  opts: {
    cwd: string;
    timeoutMs: number;
    what: string;
    /** A folder of `writeNodeTools` launchers, ahead of the rest of PATH. */
    tools?: string;
    guidance?: string;
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      // Read now: main sets PATH from the login shell once it has started.
      const { ELECTRON_RUN_AS_NODE: _runAsNode, ...inherited } = process.env;
      if (opts.tools) {
        // Windows spells it Path; one entry, so the child reads this one.
        const key = Object.keys(inherited).find((name) => name.toUpperCase() === "PATH") ?? "PATH";
        inherited[key] = [opts.tools, inherited[key]].filter(Boolean).join(delimiter);
      }
      const owned = yield* ownProcess((leader) =>
        spawn(node, args, {
          cwd: opts.cwd,
          ...leader,
          stdio: ["ignore", "pipe", "pipe"],
          // Electron's binary, run as Node: the launchers in `tools` hand the
          // switch on to what they start, on purpose (`writeNodeTools`).
          env: { ...inherited, ELECTRON_RUN_AS_NODE: "1" },
        }),
      );
      let output = "";
      const collect = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL);
      };
      owned.child.stdout.on("data", collect);
      owned.child.stderr.on("data", collect);
      const { closed, ended } = yield* closedOrEnded(
        owned,
        Effect.sleep(Duration.millis(opts.timeoutMs)).pipe(Effect.as("timeout" as const)),
      ).pipe(
        Effect.catchTag("NotStarted", ({ error }) =>
          Effect.fail(
            error.code === "ENOENT"
              ? QuarkBuildFailedError.of(`${node} was not found`)
              : QuarkBuildFailedError.of(`${opts.what} couldn't start`, { report: error.message }),
          ),
        ),
      );
      // Finished: whatever it left running is no longer Matter's to end.
      yield* owned.release;
      if (ended === "timeout")
        return yield* Effect.fail(
          QuarkBuildFailedError.of(`${opts.what} took longer than ${opts.timeoutMs / 1000} s`, {
            ...(opts.guidance ? { guidance: opts.guidance } : {}),
          }),
        );
      if (closed.code === 0) return;
      return yield* Effect.fail(
        QuarkBuildFailedError.of(
          closed.code === null
            ? `${opts.what} was ended by ${closed.signal ?? "a signal"}`
            : `${opts.what} failed`,
          {
            ...(opts.guidance ? { guidance: opts.guidance } : {}),
            ...(output.trim() ? { report: output.trim() } : {}),
            exited: closed.code !== null,
          },
        ),
      );
    }),
  );

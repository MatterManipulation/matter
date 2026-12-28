// matter-quark: the dev kit's command, run in a quark's repository.
//   new <id> [--from <example>]   a quark repository in ./<id>/, from the starter or an example
//   build [folder] [--out dist]   the installable package, in dist/ by default
//   dev [folder] [--replace]      on each change, the running Matter installs it again
//   link | check | test           editor links, type-check, and tests with this kit
//   home                          a new home for a dev Matter, past its first open; prints its path

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Schema from "effect/Schema";
import { startHome } from "../../home/home-format.ts";
import { endpointCredentials } from "../../home/mcp.ts";
import { saveOnboarding } from "../../home/onboarding.ts";
import { ledgerOf, ownProcess, ProcessLedger } from "../../owned-process.ts";
import { isCodedFailure, matterFailure, matterFailureOf } from "../coded-error.ts";
import { problemText } from "../errors.ts";
import { missingFile, removeTree, replace } from "../files.ts";
import { KIT, kitAccount, kitChangesSince, kitStanding, newerKitRefusal } from "../kit-version.ts";
import { MATTER_TOOLS } from "../matter-names.ts";
import { ONBOARDED } from "../onboarding.ts";
import { searchKeysLabel } from "../search-keys.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { readDevelopment } from "./development.ts";
import { checked, errorOf, reading, recover, writing } from "./effects.ts";
import { isGenerated, STAGING } from "./generated.ts";
import { launcherLine } from "./launcher-line.ts";
import { commandPackages, linkKit, linkRepository } from "./links.ts";
import { beginSession, endSession, postToMatter } from "./mcp-bridge.ts";
import { newQuark } from "./new-quark.ts";
import { NeedsHome, ownHome, writeCliFailure } from "./own-home.ts";
import { isBuiltPackage, readSource } from "./package-manifest.ts";
import { buildQuarkPackage, checkQuark } from "./quark-build.ts";
import { QUARK_KEYS_FILE, quarkKeys } from "./quark-keys.ts";
import { decodeBuildSchema } from "./schema-issues.ts";
import { homeOf } from "./snapshot-path.ts";
import { QUARK_FILE, type SourceManifest } from "./source-manifest.ts";
import { QUARK_TEST_TIMEOUT_MS, TEST_BUILDS_VARIABLE, testTarget } from "./test-target.ts";
import { watchFolder } from "./watch.ts";

const say = (message: string) => process.stdout.write(`${message}\n`);

/** A quark's folder (`folder`, by its name) whose quark.json an install would refuse. */
class QuarkFileRefused extends matterFailure<QuarkFileRefused>()("QUARK_MANIFEST_INVALID", {
  fields: { folder: Schema.String, report: Schema.String },
  message: "The quark's description file doesn't meet Matter's rules.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: ({ folder }) =>
    `Fix it: an install would refuse it too.\n${folder}: ${QUARK_FILE} doesn't fit Matter's rules`,
}) {}
class NoQuark extends matterFailure<NoQuark>()("NO_QUARK", {
  fields: { folder: Schema.String },
  message: ({ folder }) => `${folder} holds no quark`,
  guidance: `Run it in a quark's folder, or a folder of quarks, each with its ${QUARK_FILE}; matter-quark new <id> makes one.`,
}) {}
class ContractsNotReady extends matterFailure<ContractsNotReady>()("WORKSHOP_UNAVAILABLE", {
  fields: { reason: Schema.String },
  unsent: ["reason"],
  message: "Matter's quark connections aren't ready.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: ({ reason }) =>
    `Start Matter on this home to prepare its workshop, then retry.\nMatter's contracts aren't ready: ${reason}`,
}) {}
/** Flags that take no value: each is there or not. */
const SWITCHES = new Set(["replace", "help"]);

/** The folder argument (default: here) and the value of each `--flag value`. */
function parse(args: string[]) {
  const flags: Record<string, string> = {};
  const rest: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const flag = arg.slice(2);
    if (arg.startsWith("--")) flags[flag] = SWITCHES.has(flag) ? "true" : (args[++index] ?? "");
    else rest.push(arg);
  }
  return { rest, flags, folder: resolve(rest[0] ?? ".") };
}

/** Where `build` writes: a folder it may replace, which is never the quark's
 * folder or one holding it, and holds nothing but a package it built before. */
const outputFolder = Effect.fn("outputFolder")(function* (
  folder: string,
  flag: string | undefined,
) {
  if (flag === "") throw new Error("--out needs a folder");
  const output = resolve(flag ?? join(folder, "dist"));
  if (folder === output || folder.startsWith(`${output}${sep}`))
    throw new Error(`${output} holds the quark's own files; choose another folder for --out`);
  const entries = yield* reading(() => readdir(output)).pipe(
    Effect.catch(({ cause }) => {
      if (missingFile(cause)) return Effect.succeed([]);
      throw new Error(`${output} can't be read as a folder; choose an empty folder`);
    }),
  );
  if (entries.length && !(yield* isBuiltPackage(output)))
    throw new Error(`${output} holds files matter-quark didn't build; choose an empty folder`);
  return output;
});

/** The name a build's folder starts with, beside its output until it
 * replaces it; the repository template's .gitignore names it too. */

/** Builds into a folder beside `output`, at its depth so every relative path
 * and hashed name is the same, and replaces `output` with it only once the
 * build succeeds: a failed build leaves the package built before. */
const build = Effect.fn("build")(function* (folder: string, output: string, sourceRoot?: string) {
  const staging = join(dirname(output), `${STAGING}${basename(output)}-${randomUUID()}`);
  return yield* Effect.gen(function* () {
    const { manifest, warnings } = yield* buildQuarkPackage({
      directory: folder,
      output: staging,
      ...(sourceRoot ? { sourceRoot } : {}),
    });
    // Asked again: something else may have been put there while it built.
    yield* outputFolder(folder, output);
    yield* removeTree(output).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
    yield* replace(staging, output).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
    return { manifest, warnings };
  }).pipe(
    Effect.ensuring(removeTree(staging).pipe(Effect.catch(({ cause }) => Effect.die(cause)))),
  );
});

/** Each quark a command covers, the folder's or a repository's, read as an
 * install reads it, so a quark.json an install would refuse fails it too, one
 * written for a newer kit among them; and the keys it declares, written for
 * its editor (`QUARK_KEYS_FILE`). Resolves to each folder with its source. */
const prepareSources = Effect.fn("prepareSources")(function* (folder: string) {
  const quarks = yield* quarkFolders(folder);
  const sources: { quark: string; source: SourceManifest }[] = [];
  for (const quark of quarks) {
    const source = yield* Effect.gen(function* () {
      const raw: unknown = parseJson(
        yield* Effect.promise(() => readFile(join(quark, QUARK_FILE), "utf8")),
      );
      const newer = newerKitRefusal(raw);
      if (newer)
        return yield* matterFailureOf({
          code: newer.code,
          message: `${basename(quark)}: ${newer.message}`,
          ...(newer.agentGuidance ? { agentGuidance: newer.agentGuidance } : {}),
        });
      const read = yield* readSource(quark, raw);
      yield* writing(() => mkdir(dirname(join(quark, QUARK_KEYS_FILE)), { recursive: true }));
      yield* writing(() => writeFile(join(quark, QUARK_KEYS_FILE), quarkKeys(read)));
      return read;
    }).pipe(
      recover((cause) => {
        const error = errorOf(cause);
        return Effect.fail(
          isCodedFailure(error) && error.code === "QUARK_NEEDS_NEWER_MATTER"
            ? error
            : new QuarkFileRefused({ folder: basename(quark), report: problemText(error) }),
        );
      }),
    );
    sources.push({ quark, source });
  }
  return sources;
});

/** The quarks a command reaches: the folder itself when it is one, else each
 * quark in it. One that holds none is refused before anything is written in it. */
const quarkFolders = Effect.fn("quarkFolders")(function* (folder: string) {
  if (existsSync(join(folder, QUARK_FILE))) return [folder];
  const quarks = statSync(folder, { throwIfNoEntry: false })?.isDirectory()
    ? (yield* Effect.promise(() => readdir(folder, { withFileTypes: true })))
        .filter(
          (entry) =>
            entry.isDirectory() &&
            !isGenerated(entry.name) &&
            existsSync(join(folder, entry.name, QUARK_FILE)),
        )
        .map((entry) => join(folder, entry.name))
    : [];
  if (quarks.length === 0) return yield* new NoQuark({ folder });
  return quarks;
});

/** What `check` says of a source written for an older kit than this one,
 * which it checks: where to read what changed since. One written for a newer
 * kit `prepareSources` refused, as an install would. */
function checkKits(sources: readonly { quark: string; source: SourceManifest }[]) {
  for (const { quark, source } of sources)
    if (kitStanding(source) === "older")
      say(
        `${basename(quark)}: ${kitAccount(source)}, and this kit is ${KIT}: ${kitChangesSince(source.kit)}.`,
      );
}

/** How long `dev` waits for a Matter that is starting to answer, and how
 * often it asks meanwhile. */
const MATTER_START_MS = 60_000;
const ASKED_EVERY_MS = 1_000;

/** Whether Matter's endpoint failed as one that is starting fails: nothing
 * listens at the address it recorded yet, or it listens and says it is
 * starting. */
const starting = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ECONNREFUSED" ||
  (error instanceof Error && error.message.startsWith("Matter answered 503"));

/** A session of the Matter on `home`, as an outside client, once it answers:
 * none when no Matter ever ran there. A Matter that recorded its address but
 * doesn't answer there yet is starting, which the person did on purpose
 * beside this: it is asked again each second for a minute, saying once what
 * this waits for. The address is read afresh each time, as a starting Matter
 * may listen at another. */
const sessionWith = Effect.fn("sessionWith")(function* (home: string) {
  const until = Date.now() + MATTER_START_MS;
  let waiting = false;
  for (;;) {
    const endpoint = yield* endpointCredentials(home);
    if (!endpoint) return undefined;
    const attempt = yield* Effect.exit(beginSession(endpoint));
    if (attempt._tag === "Success") return { endpoint, session: attempt.value };
    const error = errorOf(attempt.cause);
    if (!starting(error) || Date.now() >= until) return yield* Effect.failCause(attempt.cause);
    if (!waiting) say(`Waiting for Matter on ${home} to start; it has a minute to answer.`);
    waiting = true;
    yield* Effect.sleep(ASKED_EVERY_MS);
  }
});

/** What `dev --help` says. */
const DEV_HELP = `matter-quark dev [folder] [--replace]
  Watches the quark's folder; on each change, the Matter running on this command's own home (the one whose bin folder holds it) installs it again.
  --replace  The run's first install takes the place of a quark installed under the same ID from elsewhere, or of the data a removed quark left under it, once you accept it: Matter asks you in its window first.`;

/** Install failures whose way out is installing this folder in place of
 * what holds its ID, which `--replace` asks for. */
const REPLACEABLE = new Set(["QUARK_DATA_KEPT", "QUARK_ID_TAKEN"]);
const REPLACE_HINT =
  "To install this folder in its place, run matter-quark dev --replace: Matter asks you in its window first.";

/** Whether `folder`'s quark.json declares a window. One that can't be read
 * declares none here: the install that just took it says what it holds. */
const declaresWindow = (folder: string) =>
  Effect.tryPromise(() => readFile(join(folder, QUARK_FILE), "utf8")).pipe(
    Effect.map((text) => {
      const manifest = parseJson(text);
      return typeof manifest === "object" && manifest !== null && "window" in manifest;
    }),
    Effect.orElseSucceed(() => false),
  );

/** Where a quark with a window opens, said once a run: the first time it
 * runs, since its window doesn't open by itself. */
const opensFrom = (title: string) =>
  ` Open it from Matter's search: press ${searchKeysLabel(process.platform)} and type ${title}.`;

/** Asks the Matter running on this command's own home to install the
 * folder again, through its own agent tool, and says how that went. With
 * `replace`, it takes the place of what holds the quark's ID once the person
 * accepts. Resolves whether a replace is spent: the quark installed, or the
 * call became a task, as one does the moment Matter asks the person
 * (`Tasks.answer`), whatever they answered and whatever the build did after. */
const install = Effect.fn("install")(function* (
  folder: string,
  home: string,
  replace: boolean,
  /** The quarks this run has already said where to open. */
  pointed: Set<string>,
) {
  let session: string | undefined;
  let task = false;
  return yield* Effect.gen(function* () {
    // An outside client of Matter's, which it serves only in a session.
    const opened = yield* sessionWith(home);
    if (!opened) {
      say(`Matter isn't running on ${home}; open it, and the next change installs.`);
      return false;
    }
    const { endpoint } = opened;
    session = opened.session;
    const headers = { "mcp-session-id": session };
    const call = Effect.fn("matterTool")(function* (name: string, args: Record<string, unknown>) {
      const body = yield* post(endpoint, headers, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      });

      const reply = parseJson(body) as {
        result?: { isError?: boolean; content?: { text?: string }[] };
        error?: { message?: string };
      };
      const text = reply.result?.content?.[0]?.text;
      // A failure Matter didn't expect is an error, not an answer: it says what happened.
      return reply.error || reply.result?.isError || text === undefined
        ? { ok: false, message: reply.error?.message ?? text ?? "Matter gave no answer" }
        : parseJson(text);
    });
    let answer = yield* call(MATTER_TOOLS.quarkInstallFolder, {
      folder,
      ...(replace ? { replace } : {}),
    });
    task = typeof answer.task === "string";
    let told = false;
    // A long build, or a replace the person decides, goes on as a task: this waits for how it ends.
    while (typeof answer.task === "string" && ["running", "waiting"].includes(answer.status)) {
      if (answer.status === "waiting" && !told) say("Matter asks you in its window; waiting.");
      told ||= answer.status === "waiting";
      yield* Effect.sleep(1_000);
      answer = yield* call(MATTER_TOOLS.task, { task: answer.task });
    }
    // The tool answers the installed quark, or a coded failure as data.
    if (answer.ok === false) {
      const hint = !replace && REPLACEABLE.has(answer.code) ? ` ${REPLACE_HINT}` : "";
      say(`Not installed: ${answer.message}${answer.guidance ? ` ${answer.guidance}` : ""}${hint}`);
      return task;
    }
    const first = answer.running === true && !pointed.has(answer.id);
    if (first) pointed.add(answer.id);
    const opens = first && (yield* declaresWindow(folder)) ? opensFrom(answer.title) : "";
    say(
      `Installed ${answer.title} ${answer.version}; ${answer.running ? "it runs." : (answer.guidance ?? "it isn't running.")}${opens}`,
    );
    return true;
  }).pipe(
    recover((cause) =>
      Effect.sync(() => {
        const error = errorOf(cause);
        say(`Matter didn't answer: ${error instanceof Error ? error.message : String(error)}`);
        return task;
      }),
    ),
    Effect.ensuring(
      Effect.suspend(() =>
        session ? endSession(home, session).pipe(Effect.ignoreCause) : Effect.void,
      ),
    ),
  );
});

/** One POST to Matter, answered when the install is. */
const post = Effect.fn("post")(function* (
  endpoint: { url: string; token: string },
  headers: Record<string, string>,
  message: unknown,
) {
  const { status, text } = yield* postToMatter(endpoint, message, headers);
  if (status !== 200) throw new Error(`Matter answered ${status}: ${text}`);
  return text;
});

/** With `replace`, each install asks to replace until one spends it
 * (`install`): the run's first that reaches the person, never every rebuild. */
const dev = Effect.fn("dev")(function* (folder: string, home: string, replace: boolean) {
  say(`Watching ${folder}; each change is installed in the running Matter.`);
  let replacing = replace;
  const pointed = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let debounce: Deferred.Deferred<void> | undefined;
  const pending = yield* FiberSet.make<void>();
  const run = yield* FiberSet.runtime(pending)();
  let installing = false;
  let again = false;
  const next = () => {
    if (installing) {
      if (!again) say("Changed while installing: it installs again once this install ends.");
      again = true;
      return;
    }
    installing = true;
    run(
      install(folder, home, replacing, pointed).pipe(
        Effect.tap((spent) =>
          Effect.sync(() => {
            if (spent) replacing = false;
          }),
        ),
        Effect.asVoid,
        Effect.ensuring(
          Effect.sync(() => {
            installing = false;
            if (again) {
              again = false;
              next();
            }
          }),
        ),
      ),
    );
  };
  const watcher = yield* Effect.acquireRelease(
    Effect.sync(() =>
      watchFolder(
        folder,
        (name) => !isGenerated(name),
        (path) => {
          if (relative(folder, path).split(sep).some(isGenerated)) return;
          clearTimeout(timer);
          const tick = Deferred.makeUnsafe<void>();
          debounce = tick;
          timer = setTimeout(() => {
            next();
            Deferred.doneUnsafe(tick, Exit.void);
          }, 300);
        },
      ),
    ),
    (watcher) =>
      Effect.sync(() => {
        clearTimeout(timer);
        watcher.close();
      }),
  );
  next();
  yield* Effect.callback<void>((resume) => {
    const stop = () => {
      watcher.close();
      resume(Effect.void);
    };
    process.once("SIGINT", stop);
    return Effect.sync(() => process.removeListener("SIGINT", stop));
  });
  // The old command's pending timer and requests kept Node alive after
  // SIGINT. Drain the same admitted work before this scope closes.
  if (debounce) yield* Deferred.await(debounce);
  yield* FiberSet.awaitEmpty(pending);
});

const [command, ...args] = process.argv.slice(2);
const parsed = parse(args);
const { flags } = parsed;
let { folder } = parsed;
let filters: string[] = [];
const contractList = Schema.mutable(
  Schema.Array(Schema.Struct({ name: Schema.String, directory: Schema.String })),
);
/** The contracts of the providers the running Matter on `home` has installed,
 * for those package.json names none of. */
const contractsFor = Effect.fn("contractsFor")(function* (
  home: string | undefined,
  packages: string,
) {
  // Matter's installer's own channel, never a person's: it names the
  // contracts it placed, so its builds never read a workshop that may be
  // mid-update. A person's contracts come from package.json or the workshop.
  const listedContracts = flags.contracts;
  if (listedContracts)
    return decodeBuildSchema(
      contractList,
      parseJson(yield* Effect.promise(() => readFile(listedContracts, "utf8"))),
    );
  if (!home) return [];
  return yield* Effect.gen(function* () {
    const snapshot = yield* readDevelopment(home);
    if (!snapshot) return [];
    if ("problem" in snapshot)
      // The workshop's own failure, as Matter recorded it.
      return yield* matterFailureOf({
        code: snapshot.problem.code ?? "WORKSHOP_UNAVAILABLE",
        message: snapshot.problem.message,
        guidance: snapshot.problem.guidance ?? "Read Matter's log to resolve its workshop problem.",
        ...(snapshot.problem.agentGuidance === undefined
          ? {}
          : { agentGuidance: snapshot.problem.agentGuidance }),
        ...(snapshot.problem.report === undefined
          ? {}
          : { detail: { report: snapshot.problem.report } }),
      });
    if (
      (yield* Effect.promise(() => realpath(resolve(home, snapshot.kit)))) !==
      (yield* Effect.promise(() => realpath(packages)))
    )
      throw new Error("The workshop belongs to another kit; start Matter on this home");
    const modules = resolve(home, snapshot.packages);
    const names = yield* Effect.promise(() => readdir(join(modules, "@matter")));
    return names.map((name) => ({
      name: `@matter/${name}`,
      directory: join(modules, "@matter", name),
    }));
  }).pipe(
    recover((cause) => {
      const error = errorOf(cause);
      return Effect.fail(
        isCodedFailure(error) ? error : new ContractsNotReady({ reason: problemText(error) }),
      );
    }),
  );
});

const USAGE =
  "Usage: matter-quark new <id> [--from <example>] | build [folder] [--out dist] | dev [folder] [--replace] | link [folder] | check [folder] | test [folder] [filter...] | home (a new home for a dev Matter)";

/** `--help`, alone or after a command, says what it does and does nothing
 * else: asked for, it isn't a failure. */
const helping = command === "--help" || flags.help !== undefined;

const main = Effect.gen(function* () {
  if (command === "mcp") {
    const own = yield* checked(() => commandPackages(fileURLToPath(import.meta.url))).pipe(
      Effect.flatMap(homeOf),
      recover(() => Effect.succeed(undefined)),
    );
    process.stderr.write(
      `Use ${own ? launcherLine(own, process.platform) : "<home>/bin/matter mcp"} instead of matter-quark mcp.\n`,
    );
    process.exitCode = 1;
    return;
  }
  const packages = yield* checked(() => commandPackages(fileURLToPath(import.meta.url)));
  const home = yield* homeOf(packages);
  if (!helping && ["link", "check", "test", "build", "dev"].includes(command ?? "")) {
    yield* quarkFolders(folder);
    yield* ownHome(home, "matter-quark");
    const contracts = yield* contractsFor(home, packages);
    // Linking, checking and testing reach every quark under the folder, a
    // quark's fixtures among them; a build or a dev run is one quark's.
    if (command === "link" || command === "check" || command === "test")
      yield* linkRepository(folder, packages, contracts);
    else yield* linkKit(folder, packages, contracts);
  }
  const sources =
    !helping && (command === "link" || command === "check" || command === "test")
      ? yield* prepareSources(folder)
      : [];
  if (helping) say(command === "dev" ? DEV_HELP : USAGE);
  else if (command === "new") {
    yield* ownHome(home, "matter-quark");
    const made = yield* newQuark(packages, parsed.rest[0], flags.from);
    yield* prepareSources(made);
    yield* linkRepository(made, packages, yield* contractsFor(home, packages));
    say(`Made ${made}`);
  } else if (command === "link") say(`Linked ${folder} to ${packages}`);
  else if (command === "check") {
    checkKits(sources);
    for (const { quark } of sources) {
      const warnings = yield* checkQuark(quark);
      for (const warning of warnings) process.stderr.write(`${warning}\n`);
    }
  } else if (command === "test") {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const builds = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "matter-test-builds-"))),
          (made) => removeTree(made).pipe(Effect.catch(({ cause }) => Effect.die(cause))),
        );
        const child = yield* ownProcess((leader) =>
          spawn(
            process.execPath,
            [
              join(packages, "vitest/vitest.mjs"),
              "run",
              `--testTimeout=${QUARK_TEST_TIMEOUT_MS}`,
              `--hookTimeout=${QUARK_TEST_TIMEOUT_MS}`,
              ...filters,
              "--fsModuleCache=false",
            ],
            {
              ...leader,
              cwd: folder,
              stdio: "inherit",
              env: { ...process.env, [TEST_BUILDS_VARIABLE]: builds },
            },
          ),
        );
        const closed = yield* child.closed.pipe(Effect.catch(({ error }) => Effect.die(error)));
        yield* child.release;
        process.exitCode = closed.code ?? 1;
      }),
    );
  } else if (command === "build") {
    if (flags["source-root"] === "") throw new Error("--source-root needs a folder");
    const output = yield* outputFolder(folder, flags.out);
    const sourceRoot = flags["source-root"] ? resolve(flags["source-root"]) : undefined;
    const { manifest, warnings } = yield* build(folder, output, sourceRoot);
    for (const warning of warnings) process.stderr.write(`Warning: ${warning}\n`);
    say(`Built ${manifest.title} ${manifest.version} into ${output}`);
  } else if (command === "dev") {
    if (!home)
      return yield* new NeedsHome({
        next: "Start Matter, then use its home/bin/matter-quark dev.",
      });
    yield* dev(folder, home, flags.replace !== undefined);
  } else if (command === "home") {
    // A home to try a quark in, which leaves the person's Matter alone and
    // opens on Matter itself, not its intro. mkdtemp makes it 0700, as Matter's.
    // Its real path: on macOS the temporary folder is reached through a link,
    // and an agent's sandbox can take the two for different places.
    const made = yield* Effect.promise(() => mkdtemp(join(tmpdir(), "matter-home-")));
    const home = yield* Effect.promise(() => realpath(made));
    startHome(home);
    yield* saveOnboarding(home, ONBOARDED);
    say(home);
  } else {
    // No command, or one it doesn't know.
    say(USAGE);
    process.exitCode = 1;
  }
}).pipe(
  recover((cause) =>
    Effect.gen(function* () {
      const error = errorOf(cause);
      // A manifest that doesn't fit reads as its problems, each at its field.
      writeCliFailure(error);
      // Matter's installer, which runs this, takes a coded failure whole from here.
      const failureFile = flags.failure;
      if (failureFile && isCodedFailure(error))
        yield* writing(() =>
          writeFile(
            failureFile,

            jsonText({
              code: error.code,
              message: error.message,
              ...(error.guidance ? { guidance: error.guidance } : {}),
              ...(error.agentGuidance ? { agentGuidance: error.agentGuidance } : {}),
              ...(error.detail === undefined ? {} : { detail: error.detail }),
            }),
          ),
        );
    }),
  ),
);

// The two commands that start a program own its cancellation. Dev keeps its
// existing signal handler: it drains installs.
const cancelled = new AbortController();
const program = Effect.gen(function* () {
  if (command === "new" || command === "test") {
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const interrupt = () => {
          process.exitCode = 130;
          cancelled.abort();
        };
        const terminate = () => {
          process.exitCode = 143;
          cancelled.abort();
        };
        process.once("SIGINT", interrupt);
        process.once("SIGTERM", terminate);
        return { interrupt, terminate };
      }),
      ({ interrupt, terminate }) =>
        Effect.sync(() => {
          process.removeListener("SIGINT", interrupt);
          process.removeListener("SIGTERM", terminate);
        }),
    );
  }
  // As before, a failure selecting the test project precedes command reporting.
  if (command === "test") ({ folder, filters } = yield* testTarget(args, process.cwd()));
  yield* main;
});
try {
  await Effect.runPromise(
    program.pipe(
      Effect.scoped,
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
    { signal: cancelled.signal },
  );
} catch (error) {
  if (!cancelled.signal.aborted) throw error;
}

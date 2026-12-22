// The person's own program for an engine: found where
// their terminal would find it, and asked its version.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, sep } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import { ownProcess } from "../owned-process.ts";
import { displayPath, programAt } from "../program-path.ts";
import { lastLine } from "./engine-command.ts";
import { managedUpdate } from "./engine-managers.ts";
import {
  compareVersions,
  ENGINES,
  type EngineId,
  olderLine,
  ownProgram,
  tooOldNotice,
  type UpdateManager,
} from "./engines.ts";
import type { ProgramView } from "./view.ts";

/** How long `--version` has to answer: a version manager's shim, or a Mac
 * checking a program it hasn't run before, may take a moment. */
const VERSION_MS = 5_000;
/** What `--version` may print: a version is one line. */
const VERSION_BYTES = 65_536;
/** The version in what `--version` printed: "2.1.331 (Claude Code)", "codex-cli
 * 0.170.0", "opencode v2.3.0"; a whole token, so "127.0.0.1" holds none. */
const VERSION = /(?<![\d.])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?!\.?\d)/;

/** A program Matter found that didn't say its version, and its last line. */
type Passed = { readonly path: string; readonly line: string };

/** The program an engine runs on: the person's own, at the version it said,
 * with the command that updates this installation where known (`ownUpdate`),
 * or none, with the person's own that didn't start. */
export type EngineProgram =
  | {
      readonly by: "person";
      readonly path: string;
      readonly version: string;
      readonly update?: {
        readonly by: UpdateManager;
        readonly path: string;
        readonly args: readonly string[];
      };
    }
  | { readonly by: "none"; readonly passed?: Passed };

/** What a conversation on `engine` says as it starts: the person's own
 * program is older than this Matter was tried with, yet still supported.
 * Programs below `oldest` are refused directly by the driver instead. */
export const olderNotice = (engine: EngineId, program: EngineProgram): string | undefined =>
  program.by === "person" &&
  tooOldNotice(engine, program.version) === undefined &&
  compareVersions(program.version, ENGINES[engine].program.triedWith) < 0
    ? olderLine(engine, program.version)
    : undefined;

/** `program` as Settings → Providers says it: `unread`, the terminal's PATH couldn't be read. */
export const programView = (
  engine: EngineId,
  program: EngineProgram,
  said: { readonly unread: boolean },
): ProgramView => {
  if (program.by === "person") {
    const tooOld = tooOldNotice(engine, program.version);
    const older = tooOld ?? olderNotice(engine, program);
    return {
      by: "person",
      version: program.version,
      path: displayPath(program.path),
      ...(program.update ? { manager: program.update.by } : {}),
      ...(older
        ? {
            older: {
              line: older,
              ...(tooOld !== undefined ? { tooOld: true as const } : {}),
            },
          }
        : {}),
    };
  }
  const { passed } = program;
  return {
    by: "none",
    ...(passed ? { passed: { path: displayPath(passed.path), line: passed.line } } : {}),
    ...(said.unread ? { unread: true as const } : {}),
  };
};

/** The first `command` the person's terminal would run, on `path`'s folders
 * in order, else at `installed` under their `home` folder: an absolute path
 * to a file it may run, as their PATH names it, which is what is shown and
 * started. A relative or empty folder is left out, which a shell would read
 * from the folder it is in, and so is a program whose real file is in
 * Matter's own home, however a folder or a link reaches it: Matter runs
 * nothing by a bare name, nor its own programs as the person's. */
export function findProgram(look: {
  readonly command: string;
  readonly path: string;
  readonly matterHome: string;
  readonly home: string;
  readonly installed?: string;
}): string | undefined {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const matterHome = real(look.matterHome);
  const theirs = (found: string | undefined) => {
    if (found === undefined) return undefined;
    const inside = relative(matterHome, real(found));
    const inMatter = inside === "" || !(inside.startsWith(`..${sep}`) || isAbsolute(inside));
    return inMatter ? undefined : found;
  };
  for (const folder of look.path.split(delimiter)) {
    const found = isAbsolute(folder)
      ? theirs(programAt(look.command, "/", { PATH: folder }))
      : undefined;
    if (found) return found;
  }
  return look.installed ? theirs(programAt(join(look.home, look.installed), "/", {})) : undefined;
}

/** Prefer a verified package owner, even at the native installer's place:
 * ~/.local/bin/codex can be an npm link. An unrecognised package stays
 * manual. Otherwise only the native installer's file, by real path, can
 * run its own update command. */
export const ownUpdate = Effect.fn("EngineProgram.ownUpdate")(function* (
  engine: EngineId,
  found: string,
  home: string,
  windows: boolean,
  find: (command: string) => string | undefined,
) {
  const real = (path: string) => Effect.promise(() => realpath(path).catch(() => undefined));
  const file = yield* real(found);
  if (!file) return undefined;
  if (
    !windows &&
    file.split(sep).some((part) => ["node_modules", "Caskroom", "Cellar"].includes(part))
  )
    return yield* managedUpdate(engine, found, file, find);

  const own = ENGINES[engine].program;
  const installed = ownProgram(engine, windows)?.installed;
  if (!("update" in own && installed && file === (yield* real(join(home, installed)))))
    return undefined;
  return { by: "native" as const, path: found, args: own.update };
});

/** What `--version` said: a version, or the line the person reads of why not. */
export type VersionRead = { readonly version: string } | { readonly line: string };

/** What running `path --version` says, in a group of its own recorded like
 * every process Matter starts, ended at `deadlineMs` or once it prints more
 * than a version: its version, from its output when it exits 0, else its
 * last line, which goes on screen with anything like a token cut. */
export const readVersion = Effect.fn("EngineProgram.readVersion")(function* (
  path: string,
  env: Readonly<Record<string, string>>,
  deadlineMs: number = VERSION_MS,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const printed: Buffer[] = [];
      const flooded = Deferred.makeUnsafe<void>();
      const opened = yield* ownProcess((leader) => {
        const child = spawn(path, ["--version"], {
          env,
          stdio: ["ignore", "pipe", "pipe"],
          ...leader,
        });
        // Read from its start: Node throws away what a process printed unread
        // when it exits, as a quick `--version` does before its record is written.
        let bytes = 0;
        for (const stream of [child.stdout, child.stderr])
          stream.on("data", (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > VERSION_BYTES) Deferred.doneUnsafe(flooded, Exit.void);
            else printed.push(chunk);
          });
        return child;
      }).pipe(Effect.result);
      if (Result.isFailure(opened)) return { line: opened.failure.message } satisfies VersionRead;
      const { closed } = opened.success;
      const heard = yield* Effect.raceAll([
        Deferred.await(flooded).pipe(Effect.as("too much" as const)),
        closed.pipe(
          Effect.map(({ code }) => ({ code })),
          Effect.catchTag("NotStarted", ({ error }) => Effect.succeed({ error: error.message })),
        ),
        Effect.sleep(deadlineMs).pipe(Effect.as("no answer" as const)),
      ]);
      // Ending the scope ends what still runs of it.
      const output = Buffer.concat(printed).toString("utf8");
      const last = lastLine(output);
      if (heard === "too much") return { line: "It printed too much for a version" };
      if (heard === "no answer")
        return { line: last ?? `It didn't answer in ${deadlineMs / 1000} s` };
      if ("error" in heard) return { line: heard.error };
      const version = heard.code === 0 ? VERSION.exec(output)?.[1] : undefined;
      if (version) return { version };
      return { line: last ?? "It printed nothing" };
    }),
  );
});

/** `readVersion`, once per path and file as they are: a version said is kept
 * until the real file the path resolves to, its size or its modified time
 * changes, as an update changes them, and for that path alone: two commands
 * may be links to one program that answers by the name it was run as. One
 * that couldn't be read is asked again next time: the person may have mended it.
 * `fresh`, the person's Check again, asks it whatever is kept: a version
 * manager's shim stays the same file when what it runs changes. */
export function makeVersions(read: (path: string) => Effect.Effect<VersionRead, never, never>) {
  const said = new Map<string, string>();
  return Effect.fn("EngineProgram.version")(function* (path: string, fresh = false) {
    // The real file a link resolves to: one pointed at another file is read again.
    const real = yield* Effect.promise(() => realpath(path).catch(() => undefined));
    const file =
      real === undefined
        ? undefined
        : yield* Effect.promise(() => stat(real).catch(() => undefined));
    if (!real || !file) return { line: "It isn't there any more" } satisfies VersionRead;
    const key = `${path}\n${real}\n${file.size}\n${file.mtimeMs}`;
    const known = fresh ? undefined : said.get(key);
    if (known) return { version: known } satisfies VersionRead;
    const answer = yield* read(path);
    if ("version" in answer) said.set(key, answer.version);
    return answer;
  });
}

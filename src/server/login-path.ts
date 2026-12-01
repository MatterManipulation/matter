import { spawn } from "node:child_process";
import { delimiter } from "node:path";
import type { Readable } from "node:stream";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import { ownProcess } from "../owned-process.ts";

/** How long the login shell has to say its PATH: past a slow profile, or the
 * minutes after a Mac starts. */
const SHELL_MS = 20_000;
/** How many bytes of what the login shell prints are kept, its PATH among them. */
const KEPT_BYTES = 1_048_576;
/** The PATH the shell prints, between markers. */
const MARKED = /__MATTER_PATH__(.*?)__MATTER_PATH__/s;

/** The PATH to run with, and why it is only the app's own when the login shell
 * didn't say its: on a Mac opened from the Dock, what's installed won't be found. */
export interface LoginPath {
  readonly path: string;
  readonly unread?: string;
}

/** What the shell's output said, as it read. */
type Heard =
  | { readonly kind: "said"; readonly path: string }
  | { readonly kind: "too much" }
  | { readonly kind: "unsaid"; readonly unread: string; readonly closed: boolean };

/** Its output until it says its PATH between markers, or prints more than
 * Matter keeps; counted in bytes, as execFile did. */
const said = (output: Readable) =>
  Effect.callback<Heard>((resume) => {
    const printed: Buffer[] = [];
    let bytes = 0;
    const data = (chunk: Buffer) => {
      printed.push(chunk);
      bytes += chunk.length;
      if (bytes > KEPT_BYTES) return resume(Effect.succeed({ kind: "too much" }));
      const found = MARKED.exec(Buffer.concat(printed).toString("utf8"))?.[1];
      if (found !== undefined) resume(Effect.succeed({ kind: "said", path: found }));
    };
    output.on("data", data);
    return Effect.sync(() => output.off("data", data));
  });

/**
 * The person's login-shell PATH, so what Matter runs finds what their
 * terminal finds: an app opened from the Dock starts with a bare PATH. The
 * value is read between markers, so whatever the shell prints around it
 * doesn't matter, and answered as soon as it is said. The shell gets no input
 * and leads a group of its own, recorded in the ledger, in a scope inside the
 * caller's: at the deadline, or as the caller's scope ends (Matter quits), the
 * group ends, said or not, as an interactive shell ignores SIGTERM and one its
 * profile execs, or an exit trap, may never end. One that ends by itself
 * leaves what its profile started to the person. Unsaid, the app's own PATH
 * stands, and why.
 */
export const loginPath = Effect.fn("loginPath")(function* (deadlineMs: number = SHELL_MS) {
  const inherited = process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin";
  // Windows gives every app the person's PATH, and has no login shell to ask.
  if (process.platform === "win32") return { path: inherited } satisfies LoginPath;
  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const began = yield* Clock.currentTimeMillis;
  const own = yield* Scope.fork(yield* Effect.scope);
  const opened = yield* ownProcess((leader) =>
    spawn(shell, ["-l", "-i", "-c", 'printf "__MATTER_PATH__%s__MATTER_PATH__" "$PATH"'], {
      stdio: ["ignore", "pipe", "ignore"],
      ...leader,
    }),
  ).pipe(Scope.provide(own), Effect.result);
  if (Result.isFailure(opened)) {
    yield* Scope.close(own, Exit.void);
    return {
      path: inherited,
      unread: `it couldn't be recorded: ${opened.failure.message}`,
    } satisfies LoginPath;
  }
  const owned = opened.success;
  // Ending its scope ends its group, and drops its record once none of it runs.
  const ended = Scope.close(own, Exit.void);
  // Finished by itself: what the profile left running, such as an agent, is the person's.
  const finished = Effect.andThen(owned.release, ended);
  const heard = yield* Effect.raceAll([
    said(owned.child.stdout),
    owned.closed.pipe(
      Effect.as<Heard>({ kind: "unsaid", unread: "it ended without saying", closed: true }),
      Effect.catch(({ error }) =>
        Effect.succeed<Heard>({
          kind: "unsaid",
          unread: `it couldn't start: ${error.message}`,
          closed: true,
        }),
      ),
    ),
    Effect.sleep(deadlineMs).pipe(
      Effect.as<Heard>({
        kind: "unsaid",
        unread: `no answer in ${deadlineMs / 1000} s`,
        closed: false,
      }),
    ),
  ]);
  if (heard.kind === "too much") {
    yield* ended;
    return { path: inherited, unread: "it printed too much" } satisfies LoginPath;
  }
  if (heard.kind === "unsaid") {
    yield* heard.closed ? finished : ended;
    return { path: inherited, unread: heard.unread } satisfies LoginPath;
  }
  // Said: answered now, and what the profile left holding the pipe isn't
  // waited for. The shell ends by itself, or at the deadline.
  owned.child.stdout.destroy();
  const left = Math.max(0, deadlineMs - ((yield* Clock.currentTimeMillis) - began));
  yield* Effect.raceFirst(
    owned.closed.pipe(Effect.ignore, Effect.andThen(finished)),
    Effect.sleep(left).pipe(Effect.andThen(ended)),
  ).pipe(Effect.forkScoped);
  // A Mac app's own is the Dock's bare PATH, or under `pnpm dev` one with
  // the checkout's tools, which the app doesn't have: the shell's alone.
  return {
    path: process.platform === "darwin" ? heard.path : joinedPath(heard.path, inherited),
  } satisfies LoginPath;
});

/** `first`'s folders, then those of `then` it lacks: a login shell on Linux
 * sets PATH afresh, which would lose what the desktop session added. */
export function joinedPath(first: string, then: string): string {
  const folders = [...first.split(delimiter), ...then.split(delimiter)].filter(Boolean);
  return [...new Set(folders)].join(delimiter);
}

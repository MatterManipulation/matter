import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ownProcess } from "../../owned-process.ts";
import type { VersionRead } from "../engine-program.ts";
import { compareVersions, tooOldLine, updateAdvice } from "../engines.ts";
import type { QuotaReading } from "../quota.ts";
import { initialized } from "./acp-schemas.ts";
import { AGY_OLDEST } from "./antigravity-engine.ts";
import type { LimitsWhen } from "./antigravity-limits.ts";
import { parse } from "./codex-decode.ts";
import {
  type EngineLauncher,
  type EngineRefused,
  EngineSignedOut,
  EngineStartFailed,
  EngineTooOld,
} from "./engine.ts";
import { jsonRpcPeer, type PeerHandlers } from "./json-rpc.ts";

/** How Matter starts `agy`: the program, and the environment Matter itself
 * was started with. */
export interface AgyDriverDeps {
  readonly binary: string;
  readonly env: Readonly<Record<string, string>>;
  /** Where each `agy`'s temporary folder is made (`agyTemps`). */
  readonly temps: string;
  /** Where `agy` keeps its conversations' own records (`agyBrain`). */
  readonly brain: string;
  /** Usage's limits, one reader for every conversation (`makeAgyLimits`). */
  readonly limits: (when: LimitsWhen) => Effect.Effect<QuotaReading | undefined>;
}

/** Where `agy`'s temporary folders are kept, under Matter's home: the engine
 * runtime empties it as it starts (`makeEngineRuntime`), before any `agy`
 * runs, so what a crash left there goes at the next start. */
export const agyTemps = (home: string) => join(home, "cache", "antigravity");
export type AgyRuntime = AgyDriverDeps & { readonly launcher: EngineLauncher["Service"] };

/** What Matter tells `agy` it is, that it reads and writes no files for it
 * (advertising writes swaps `agy`'s diff edits for whole-file writes, and
 * client reads break a subagent's read), and that it shows forms: without,
 * `agy` asks its questions in its reply and ends its turn. */
const INITIALIZE = {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    elicitation: { form: {} },
  },
  clientInfo: { name: "matter", title: "Matter", version: "0.0.0" },
};
/** The sign-in a person makes in their own `agy`, kept by it. */
const SIGN_IN_METHOD = "oauth-personal";
/** ACP's code for a request that needs a sign-in first. */
const AUTH_REQUIRED = -32_000;
/** What `agy` answers a sign-in it would open a browser for, where none opens. */
const NO_BROWSER = "No browser is available here";

/** The environment of one `agy`: the person's own, with a temporary folder
 * of its own and output unbuffered. `quiet`: for a read that runs no turn (and
 * for `agy acp --login`), suppress browser launch so a signed-out `agy` opens
 * no browser unasked and `--login` prints Google's pasted-code link — removing
 * `DISPLAY`/`WAYLAND_DISPLAY` on Linux, and setting `SSH_CONNECTION` on Windows
 * where `agy` checks SSH variables rather than X11/Wayland displays. */
export function agyEnv(
  env: Readonly<Record<string, string>>,
  temp: string,
  quiet: boolean,
  windows = process.platform === "win32",
): Record<string, string> {
  const kept = Object.entries(env).filter(([name]) => {
    if (quiet && (name === "DISPLAY" || name === "WAYLAND_DISPLAY")) return false;
    if (windows) {
      const upper = name.toUpperCase();
      if (upper === "TEMP" || upper === "TMP") return false;
    }
    return true;
  });
  const hasSsh =
    windows &&
    kept.some(([name]) => {
      const upper = name.toUpperCase();
      return upper === "SSH_CONNECTION" || upper === "SSH_CLIENT" || upper === "SSH_TTY";
    });
  return {
    ...Object.fromEntries(kept),
    PYTHONUNBUFFERED: "1",
    ...(windows
      ? { TEMP: temp, TMP: temp, ...(quiet && !hasSsh ? { SSH_CONNECTION: "1" } : {}) }
      : { TMPDIR: temp }),
  };
}

/** The environment of `agy acp --login`, for the scope it runs in: browser
 * launch suppressed (`agyEnv` with `quiet: true`) so it prints Google's
 * pasted-code link rather than opening a browser on a screen nobody may be at,
 * and a temporary folder of its own. */
export const agyLoginEnv = (env: Readonly<Record<string, string>>, temps: string) =>
  Effect.map(tempFolder(temps), (temp) => agyEnv(env, temp, true));

/** A temporary folder for one `agy`, in `temps`, removed once the scope that
 * made it ends: after the process, whose scope it was made before, so what a
 * killed `agy` left in it goes too. */
export const tempFolder = (temps: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        await mkdir(temps, { recursive: true });
        return await mkdtemp(join(temps, "run-"));
      },
      catch: (cause) =>
        new EngineStartFailed({ message: "Matter couldn't prepare Antigravity's folder", cause }),
    }),
    (folder) =>
      Effect.promise(() =>
        rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).then(
          () => undefined,
          (error: NodeJS.ErrnoException) => ({
            code: error?.code,
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      ).pipe(
        Effect.flatMap((failed) => {
          if (
            failed === undefined ||
            (process.platform === "win32" && (failed.code === "EPERM" || failed.code === "EBUSY"))
          )
            return Effect.void;
          return Effect.logWarning(`Antigravity temp folder wasn't removed: ${failed.message}`);
        }),
      ),
  );

/** The skills folders `agy` may make in the folder it works in. */
const SKILLS_FOLDERS = [join(".gemini", "skills"), join(".agents", "skills")];

/** The sessions open in each folder in this process, and the skills folders
 * that weren't there as the first of them opened. */
const openIn = new Map<
  string,
  { readonly sessions: number; readonly missing: Promise<string[]> }
>();

/** Each skills folder of `folder`, and the folder holding it, that isn't
 * there as the first session there opens: removed as the last session there
 * ends, where it is there and empty then, so no session takes away another's
 * and none leaves its own in the person's project. */
export const madeFolders = (folder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const held = openIn.get(folder);
      // Counted before anything is looked at, so two opening at once count as two.
      openIn.set(folder, {
        sessions: (held?.sessions ?? 0) + 1,
        missing:
          held?.missing ??
          (async () => {
            const missing: string[] = [];
            for (const skills of SKILLS_FOLDERS)
              for (const path of [join(folder, skills), join(folder, dirname(skills))])
                if (
                  !(await stat(path).then(
                    () => true,
                    () => false,
                  ))
                )
                  missing.push(path);
            return missing;
          })(),
      });
    }).pipe(
      Effect.andThen(Effect.promise(() => openIn.get(folder)?.missing ?? Promise.resolve([]))),
    ),
    () =>
      Effect.promise(async () => {
        const held = openIn.get(folder);
        if (!held) return;
        if (held.sessions > 1) {
          openIn.set(folder, { ...held, sessions: held.sessions - 1 });
          return;
        }
        openIn.delete(folder);
        // The skills folder before the one holding it.
        for (const path of await held.missing) {
          const left = await readdir(path).catch(() => undefined);
          if (left?.length === 0) await rmdir(path).catch(() => undefined);
        }
      }),
  );

/** `agy` started in `folder` and greeted for the scope: its version checked
 * from its own answer, and signed in. `quiet`: a read that runs no turn. */
export const launchAgy = Effect.fn("Antigravity.launch")(function* (
  deps: AgyRuntime,
  start: { readonly folder: string; readonly quiet: boolean },
  handlers: Ref.Ref<PeerHandlers>,
) {
  const temp = yield* tempFolder(deps.temps);
  const launched = yield* deps.launcher.launch({
    command: deps.binary,
    args: ["acp"],
    cwd: start.folder,
    env: agyEnv(deps.env, temp, start.quiet),
  });
  const peer = yield* jsonRpcPeer(launched, {
    notification: (method, params) =>
      Effect.flatMap(Ref.get(handlers), (now) => now.notification(method, params)),
    request: (method, params, id) =>
      Effect.flatMap(Ref.get(handlers), (now) => now.request(method, params, id)),
  });
  const hello = yield* peer.request("initialize", INITIALIZE, initialized);
  yield* checkVersion(hello.agentInfo?.version);
  yield* peer
    .request("authenticate", { methodId: SIGN_IN_METHOD }, Schema.Unknown)
    .pipe(
      Effect.catchTag("ENGINE_REFUSED", (refused) =>
        Effect.fail<EngineRefused | EngineSignedOut>(
          signedOut(refused) ? signedOutFailure() : refused,
        ),
      ),
    );
  const antigravityMeta = hello.agentCapabilities?._meta?.antigravity;
  const systemPromptAppend =
    typeof antigravityMeta === "object" &&
    antigravityMeta !== null &&
    "systemPrompt" in antigravityMeta &&
    typeof antigravityMeta.systemPrompt === "object" &&
    antigravityMeta.systemPrompt !== null &&
    "append" in antigravityMeta.systemPrompt &&
    antigravityMeta.systemPrompt.append === true;
  return {
    peer,
    launched,
    temp,
    images: hello.agentCapabilities?.promptCapabilities?.image === true,
    files: hello.agentCapabilities?.promptCapabilities?.embeddedContext === true,
    folders: hello.agentCapabilities?.sessionCapabilities?.additionalDirectories != null,
    systemPromptAppend,
  };
});

/** Whether `agy` refused a request because nobody is signed in. */
export function signedOut(refused: EngineRefused): boolean {
  const code = refused.detail?.code;
  return code === AUTH_REQUIRED || refused.message.includes(NO_BROWSER);
}

const signedOutFailure = () =>
  new EngineSignedOut({ message: "Nobody is signed in to Antigravity" });

/** `agy`'s version as it said it, refused when older than the oldest Matter runs. */
const checkVersion = Effect.fn("Antigravity.checkVersion")(function* (version: string | undefined) {
  if (version === undefined)
    return yield* new EngineStartFailed({ message: "Antigravity didn't say its version" });
  if (compareVersions(version, AGY_OLDEST) < 0)
    return yield* new EngineTooOld({
      message: tooOldLine("antigravity", version),
      guidance: updateAdvice(false),
    });
});

/** How long `agy` has to say its version. */
const VERSION_MS = 5_000;

/** `agy`'s version for Settings, from its answer to `initialize`: never from
 * `agy --version`. A process of its own, recorded like every process Matter
 * starts, with a temporary folder of its own, ended once it answered. */
export const readAgyVersion = Effect.fn("Antigravity.readVersion")(function* (
  path: string,
  env: Readonly<Record<string, string>>,
  temps: string,
) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const temp = yield* tempFolder(temps).pipe(Effect.orDie);
      const answered = Deferred.makeUnsafe<string>();
      const opened = yield* ownProcess((leader) => {
        const child = spawn(path, ["acp"], {
          env: agyEnv(env, temp, true),
          stdio: ["pipe", "pipe", "ignore"],
          ...leader,
        });
        let text = "";
        child.stdout.on("data", (chunk: Buffer) => {
          text += chunk.toString("utf8");
          const end = text.indexOf("\n");
          if (end >= 0) Deferred.doneUnsafe(answered, Exit.succeed(text.slice(0, end)));
        });
        // A JSON-RPC frame to a program Matter started.
        child.stdin.end(
          `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: INITIALIZE })}\n`,
        );
        return child;
      }).pipe(Effect.result);
      if (Result.isFailure(opened)) return { line: opened.failure.message } satisfies VersionRead;
      const line = yield* Effect.raceFirst(
        Deferred.await(answered),
        Effect.raceFirst(
          opened.success.closed.pipe(
            Effect.as(undefined),
            Effect.orElseSucceed(() => undefined),
          ),
          Effect.sleep(VERSION_MS).pipe(Effect.as(undefined)),
        ),
      );
      const version = line === undefined ? undefined : versionIn(line);
      return version
        ? ({ version } satisfies VersionRead)
        : ({ line: "It didn't say its version" } satisfies VersionRead);
    }),
  );
});

/** The version in `agy`'s answer to `initialize`, when the line is that answer. */
function versionIn(line: string): string | undefined {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return undefined;
  }
  const answer = parse(Schema.Struct({ result: initialized }), json);
  return answer.success ? (answer.data.result.agentInfo?.version ?? undefined) : undefined;
}

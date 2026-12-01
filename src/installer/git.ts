import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  closedOrEnded,
  ownProcess,
  type ProcessLedger,
  type StopFailed,
} from "../owned-process.ts";
import { type Coded, isCodedFailure, matterFailure, matterFailures } from "../sdk/coded-error.ts";

/**
 * Stable codes for git failures, one per failure a person can act on. Each
 * has its own next step (`GIT_GUIDANCE`); anything unrecognised is
 * `GIT_FAILED` and carries git's own message.
 */
type GitErrorCode =
  /** `git` is not installed. */
  | "GIT_UNAVAILABLE"
  /** The repository needs credentials git doesn't have; no prompt is ever shown. */
  | "GIT_AUTH"
  /** The SSH host's key is not trusted yet. */
  | "GIT_HOST_KEY"
  | "GIT_REPO_NOT_FOUND"
  /** The branch, tag or commit does not exist in the repository. */
  | "GIT_REF_NOT_FOUND"
  | "GIT_NETWORK"
  | "GIT_DISK_FULL"
  /** Git's checks of what it fetched refused it, as a `.git` folder planted in a quark. */
  | "GIT_CONTENT_REFUSED"
  | "GIT_TIMEOUT"
  /** It printed more than the caller keeps (`maxBytes`). */
  | "GIT_OUTPUT_LIMIT"
  | "GIT_FAILED";

/** How this system gets Git, for Matter's agent to run with the person's
 * approval. */
const INSTALL_GIT: Record<"darwin" | "win32" | "other", string> = {
  darwin: "xcode-select --install",
  win32: "winget install --id Git.Git -e",
  other: "the distribution's git package, such as sudo apt install git",
};
const installGit =
  INSTALL_GIT[
    process.platform === "darwin" || process.platform === "win32" ? process.platform : "other"
  ];

/** The next step, in the person's words, where they can take it; where they
 * can't (installing Git, setting up access), Matter's agent can, and git's
 * own output (`report`) tells it how. */
const GIT_GUIDANCE: Partial<Record<GitErrorCode, string>> = {
  GIT_REPO_NOT_FOUND: "Check the address.",
  GIT_REF_NOT_FOUND: "Check the branch, tag or version named.",
  GIT_NETWORK: "Check your connection, then try again.",
  GIT_DISK_FULL: "Free some disk space, then try again.",
  GIT_CONTENT_REFUSED: "Ask whoever publishes it to remove those files.",
  GIT_TIMEOUT: "Check your connection, then try again.",
};

/** What a failure of git's own means, in the person's words: git's output
 * never is (it goes to the failure's `report`, for agents). */
const GIT_MESSAGES: Record<GitErrorCode, string> = {
  GIT_UNAVAILABLE: "This needs Git, which isn't installed",
  GIT_AUTH: "That address needs a sign-in Matter doesn't have",
  GIT_HOST_KEY: "Matter can't confirm that server is the right one",
  GIT_REPO_NOT_FOUND: "Nothing was found at that address",
  GIT_REF_NOT_FOUND: "That version isn't there",
  GIT_NETWORK: "That server can't be reached",
  GIT_DISK_FULL: "The disk is full",
  GIT_CONTENT_REFUSED: "It holds files Matter won't save to disk",
  GIT_TIMEOUT: "That server took too long to answer",
  GIT_OUTPUT_LIMIT: "It's too large for Matter to read",
  GIT_FAILED: "Matter couldn't read it",
};

/** Whether a failure's code is one of git's. */
export const isGitFailure = (code: string | undefined) =>
  code !== undefined && Object.hasOwn(GIT_MESSAGES, code);

/** An agent's next step, only where Matter knows the cause: a code read from
 * git's output is a guess, and the agent reads that output (`report`) itself. */
const GIT_AGENT_GUIDANCE: Partial<Record<GitErrorCode, string>> = {
  GIT_UNAVAILABLE: `No git on the PATH Matter runs with. Install it with the person's approval (${installGit}); Matter reads PATH as it starts, so it finds Git once the person quits and opens it again.`,
};

/** A git failure Matter expects, a class a code, its words from the tables
 * above. `message` and `guidance` are said where the person reads them; an
 * agent's own step and what git printed (`report`) stay behind them for
 * agents. The code that picks the class is often read from what git printed
 * (`classifyGitError`). */
export const gitFailures = matterFailures(
  Object.keys(GIT_MESSAGES) as GitErrorCode[],
  { report: Schema.optionalKey(Schema.String) },
  (code) => {
    const guidance = GIT_GUIDANCE[code];
    const agentGuidance = GIT_AGENT_GUIDANCE[code];
    return {
      message: GIT_MESSAGES[code],
      ...(guidance === undefined ? {} : { guidance }),
      ...(agentGuidance === undefined ? {} : { agentGuidance }),
    };
  },
);

/** A repository with no default branch to take. */
export class GitNoDefaultBranch extends matterFailure<GitNoDefaultBranch>()("GIT_REF_NOT_FOUND", {
  fields: { report: Schema.String },
  message: "The repository has no default branch",
  guidance: GIT_GUIDANCE.GIT_REF_NOT_FOUND,
}) {}
/** A repository with no branch or tag of the name asked for. */
export class GitNoSuchRef extends matterFailure<GitNoSuchRef>()("GIT_REF_NOT_FOUND", {
  fields: { ref: Schema.String, report: Schema.String },
  message: ({ ref }) => `The repository has no branch or version named ${ref}`,
  guidance: GIT_GUIDANCE.GIT_REF_NOT_FOUND,
}) {}
/** A branch or tag that moved between its resolution and its fetch. */
export class GitRefMoved extends matterFailure<GitRefMoved>()("GIT_REF_NOT_FOUND", {
  fields: { ref: Schema.String },
  message: ({ ref }) => `${ref} changed while Matter was downloading it.`,
  guidance: "Try again.",
}) {}

/** One of git's failures, whichever its code. */
export type GitError =
  | InstanceType<(typeof gitFailures)[GitErrorCode]>
  | GitNoDefaultBranch
  | GitNoSuchRef
  | GitRefMoved;
export const isGitError = (error: unknown): error is GitError =>
  isCodedFailure(error) && isGitFailure(error.code);

// Git prints no code of its own, so its message is read. Order matters: git
// often prints a generic line under the specific one.
const PATTERNS: ReadonlyArray<{ code: GitErrorCode; rx: RegExp }> = [
  { code: "GIT_HOST_KEY", rx: /host key verification failed/i },
  {
    code: "GIT_AUTH",
    rx: /permission denied \(publickey|terminal prompts disabled|could not read (?:username|password)|authentication failed|invalid username or password|repository access denied|returned error: 40[13]/i,
  },
  { code: "GIT_DISK_FULL", rx: /no space left on device/i },
  { code: "GIT_CONTENT_REFUSED", rx: /fsck error|error: object [0-9a-f]+: \w+:/i },
  {
    code: "GIT_REPO_NOT_FOUND",
    rx: /repository not found|conq: repository does not exist|does not appear to be a git repository|not a git repository|returned error: 404/i,
  },
  {
    code: "GIT_REF_NOT_FOUND",
    rx: /couldn't find remote ref|remote branch .* not found|not our ref|unadvertised object|unknown revision|invalid reference|no such ref was fetched|bad object/i,
  },
  {
    code: "GIT_NETWORK",
    rx: /could not resolve (?:host|proxy)|connection (?:timed out|refused|reset)|temporary failure in name resolution|network is unreachable|failed to connect|couldn't connect to server/i,
  },
];

export function classifyGitError(stderr: string): GitErrorCode {
  for (const { code, rx } of PATTERNS) if (rx.test(stderr)) return code;
  return "GIT_FAILED";
}

/** How long one git command may take: a shallow fetch of one commit, at most. */
const GIT_TIMEOUT_MS = 60_000;
/** The most of each stream kept; Matter's commands print far less. */
const KEPT_OUTPUT_BYTES = 1024 * 1024;

/** Settings ahead of every subcommand. No hook runs, the person's global ones
 * included, and the `ext::` transport, which runs a command named in the URL,
 * stays refused whatever their config says. Every object fetched is checked,
 * so a tree that plants a `.git` folder (in any spelling a filesystem takes
 * for one), whose config would run a command once anyone runs git in the
 * written folder, never arrives (`fetch.fsckObjects` outranks
 * `transfer.fsckObjects` in their config). Git never collects garbage or runs
 * maintenance on its own, which it would detach from Matter's process group:
 * Matter prunes its copies itself (`Repositories`). */
const SAFETY_OPTIONS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "fetch.fsckObjects=true",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
];

/** Nothing may prompt, as no one would answer: an empty `GIT_ASKPASS` runs no
 * askpass program at all (neither core.askPass nor SSH_ASKPASS), and ssh never
 * asks either. Messages stay English for `classifyGitError`. Read per command:
 * main sets PATH from the login shell once it has started. */
const environment = (): NodeJS.ProcessEnv => ({
  ...process.env,
  LC_ALL: "C",
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  SSH_ASKPASS_REQUIRE: "never",
});

/** The subcommand and its first argument, with a URL's user name or token
 * masked: what an error message may show. */
const summary = (args: readonly string[]) =>
  `git ${args
    .slice(0, 2)
    .map((word) => word.replace(/\/\/[^/@]+@/, "//***@"))
    .join(" ")}`;

/** What a stream prints, up to `limit` bytes, and whether it printed more. */
function collect(stream: Readable, limit: number) {
  const chunks: Buffer[] = [];
  let seen = 0;
  stream.on("data", (chunk: Buffer) => {
    seen += chunk.length;
    if (seen <= limit) chunks.push(chunk);
  });
  return { bytes: () => Buffer.concat(chunks), over: () => seen > limit };
}

/** What starting and ending a process Matter owns can fail with: Windows
 * couldn't hold it in a job, its record couldn't be written, or its end
 * couldn't be verified (`src/owned-process.ts`). */
export type ProcessFailure = Coded<"PROCESS_NOT_CONTAINED" | "HOME_FILE_WRITE_FAILED"> | StopFailed;

/** Every way one git command fails. */
export type GitFailure = GitError | ProcessFailure;

interface GitOptions {
  cwd?: string;
  timeoutMs?: number;
  /** The most it may print: a command that printed more fails rather than answer part. */
  maxBytes?: number;
  /** What it reads on stdin. */
  input?: string;
}

/**
 * One git command in `cwd`, answering what it printed as bytes, as a file's
 * content is. Git leads a process group of its own for as long as it runs
 * (`src/owned-process.ts`), recorded in the ledger, so ending it at its
 * timeout or when its caller is interrupted ends the ssh transport it
 * started too; on macOS and Linux the group is a session as well, so git
 * has no terminal to prompt on. Nothing answers, an interruption included,
 * while what it ended can still write, as a caller deletes the folder it
 * wrote to. A failure is a `GitError`, coded from what git printed.
 */
export function runGit(
  args: readonly string[],
  { cwd, timeoutMs = GIT_TIMEOUT_MS, maxBytes = KEPT_OUTPUT_BYTES, input }: GitOptions = {},
): Effect.Effect<Buffer, GitFailure, ProcessLedger> {
  return Effect.scoped(
    Effect.gen(function* () {
      const owned = yield* ownProcess((leader) =>
        spawn("git", [...SAFETY_OPTIONS, ...args], {
          ...(cwd ? { cwd } : {}),
          env: environment(),
          stdio: "pipe",
          ...leader,
        }),
      );
      const { child } = owned;
      // Read to its end, empty without `input`; a git that ended early fails
      // through `close`, not a broken pipe.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
      const stdout = collect(child.stdout, maxBytes);
      const stderr = collect(child.stderr, KEPT_OUTPUT_BYTES);
      const { closed, ended } = yield* closedOrEnded(
        owned,
        Effect.sleep(Duration.millis(timeoutMs)).pipe(Effect.as("timeout" as const)),
      ).pipe(
        Effect.catchTag("NotStarted", ({ error }) =>
          Effect.fail(
            error.code === "ENOENT"
              ? new gitFailures.GIT_UNAVAILABLE({})
              : new gitFailures.GIT_FAILED({ report: error.message }),
          ),
        ),
      );
      yield* owned.release;
      // A killed git never exits 0, so 0 is its answer even when the end
      // came between its exit and `close`.
      if (closed.code === 0 && stdout.over())
        return yield* Effect.fail(
          new gitFailures.GIT_OUTPUT_LIMIT({
            report: `${summary(args)} printed more than ${maxBytes} bytes`,
          }),
        );
      if (closed.code === 0) return stdout.bytes();
      if (ended === "timeout")
        return yield* Effect.fail(
          new gitFailures.GIT_TIMEOUT({
            report: `${summary(args)} took longer than ${timeoutMs / 1000} s`,
          }),
        );
      const said = stderr.bytes().toString("utf8").trim();
      return yield* Effect.fail(
        new gitFailures[classifyGitError(said)]({
          report: said || `${summary(args)} exited with ${closed.code}`,
        }),
      );
    }),
  );
}

/** `runGit`, answering what it printed as text. */
export const gitText = (args: readonly string[], options?: GitOptions) =>
  runGit(args, options).pipe(Effect.map((printed) => printed.toString("utf8")));

/**
 * Links into a Git host's web UI for a remote URL, for the hosts Matter knows:
 * github.com and bitbucket.org. Every accepted form names the same repository:
 * `git@github.com:o/r.git`, `ssh://git@github.com/o/r.git`, `https://github.com/o/r`.
 * Anything else, including a local path, has no links.
 */
interface RemoteLinks {
  commit(sha: string): string;
  /** What changed from `from` to `to`. */
  diff(from: string, to: string): string;
}

/** The host of a git remote URL; null when the URL has no host (a local path). */
function remoteHost(url: string): string | null {
  const scp = /^[^@/]+@([^:/]+):/.exec(url);
  if (scp?.[1]) return scp[1].toLowerCase();
  try {
    return new URL(url).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function repositoryPath(url: string): string | null {
  const scp = /^[^@/]+@[^:/]+:(.+)$/.exec(url);
  let path: string;
  if (scp?.[1] && !url.includes("://")) path = scp[1];
  else {
    try {
      path = new URL(url).pathname;
    } catch {
      return null;
    }
  }
  const parts = path
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/, "")
    .split("/");
  if (parts.length !== 2 || parts.some((part) => !/^[\w.-]+$/.test(part))) return null;
  return parts.join("/");
}

const HOSTS: Record<string, (base: string) => RemoteLinks> = {
  "github.com": (base) => ({
    commit: (sha) => `${base}/commit/${sha}`,
    diff: (from, to) => `${base}/compare/${from}...${to}`,
  }),
  "bitbucket.org": (base) => ({
    commit: (sha) => `${base}/commits/${sha}`,
    // Bitbucket compares a source against a destination: the newer commit first.
    diff: (from, to) => `${base}/branches/compare/${to}%0D${from}#diff`,
  }),
};

/** A host that serves only Git over SSH, by the host whose pages show its
 * repositories: Bitbucket's, from 2026-11-12. */
const WEB_HOSTS: Record<string, string> = { "ssh.bitbucket.org": "bitbucket.org" };

export function remoteLinks(url: string): RemoteLinks | null {
  const remote = remoteHost(url);
  const host = remote ? (WEB_HOSTS[remote] ?? remote) : null;
  const links = host ? HOSTS[host] : undefined;
  const path = repositoryPath(url);
  return links && path ? links(`https://${host}/${path}`) : null;
}

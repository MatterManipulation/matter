import { type ChildProcessWithoutNullStreams, execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { chmod, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import {
  classifyGitError,
  type GitError,
  gitText,
  remoteLinks,
  runGit,
} from "../src/installer/git.ts";
import { makeGitTransport } from "../src/installer/git-transport.ts";
import { writablePath } from "../src/installer/quark-files.ts";
import { fetchInto, fetchQuark, fetchQuarkIn, resolveRef } from "../src/installer/sources.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { hasExited, procStatFields } from "../src/proc-stat.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { GIT_REF_PATTERN, gitSourceInputSchema } from "../src/sdk/quark-installs.ts";
import { gitIn } from "./git-in.ts";
import { isSignallable, pidIn, pidOf } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const track = () => () => {};
/** Runs a git Effect as main would, its processes recorded nowhere: a test
 * ends what it starts. */
const run = <A, E>(
  effect: Effect.Effect<A, E, ProcessLedger>,
  options?: { readonly signal?: AbortSignal },
) => Effect.runPromise(effect.pipe(Effect.provideService(ProcessLedger, ledgerOf(track))), options);
const git = (args: readonly string[], options?: Parameters<typeof gitText>[1]) =>
  run(gitText(args, options));
const gitBytes = (args: readonly string[], options?: Parameters<typeof runGit>[1]) =>
  run(runGit(args, options));
/** What an Effect holds in its scope, kept until `discard` closes it. */
async function held<A, E>(effect: Effect.Effect<A, E, ProcessLedger | Scope.Scope>) {
  const scope = Scope.makeUnsafe();
  const discard = () => Effect.runPromise(Scope.close(scope, Exit.void));
  try {
    return { ...(await run(Scope.provide(effect, scope))), discard };
  } catch (error) {
    await discard();
    throw error;
  }
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error("expected git to fail");
    },
    (error: unknown) => error as GitError,
  );
const exists = (path: string) =>
  readFile(path).then(
    () => true,
    () => false,
  );

/** Observe the real child without replacing spawn or freezing its events. */
function nextGit() {
  const started = Promise.withResolvers<{
    child: ChildProcessWithoutNullStreams;
    exited: Promise<unknown[]>;
    helper: Promise<number>;
  }>();
  const births = channel("child_process");
  const observe = (message: unknown) => {
    const child = (message as { process: ChildProcessWithoutNullStreams }).process;
    child.once("spawn", () => {
      if (child.spawnfile !== "git") return;
      const helper = Promise.withResolvers<number>();
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
        if (stderr.includes("\n")) helper.resolve(pidIn(stderr.split("\n")[0] ?? ""));
      });
      started.resolve({ child, exited: once(child, "exit"), helper: helper.promise });
    });
  };
  births.subscribe(observe);
  onTestFinished(() => births.unsubscribe(observe));
  return started.promise;
}

/** An unreaped Linux zombie has exited too; signal 0 still finds it. */
async function processExited(pid: number) {
  try {
    process.kill(pid, 0);
    return process.platform === "linux"
      ? hasExited(procStatFields(await readFile(`/proc/${pid}/stat`, "utf8")).state, "linux")
      : false;
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return true;
    throw error;
  }
}

const environment = { ...process.env };
afterEach(() => {
  process.env = { ...environment };
});

/** The person's own Git settings, as a global config file and nothing else. */
async function personsConfig(text: string) {
  const file = join(await tempFolder("git-config"), "gitconfig");
  await writeFile(file, text);
  process.env.GIT_CONFIG_GLOBAL = file;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
}

/** A repository of a quark's to commit in and the bare `remote` it is fetched
 * from, both empty, with git run in each as a test's own author. */
async function repositories(name: string) {
  const dir = await tempFolder(name);
  const work = join(dir, "work");
  const remote = join(dir, "quarks.git");
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  return {
    dir,
    work,
    remote,
    commit: (...args: string[]) => gitIn(work, ...args),
    /** Git in the remote, given `input` to read: what is planted there is made object by object. */
    inRemote: (args: string[], input?: string) =>
      execFileSync("git", ["-C", remote, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
        encoding: "utf8",
        input,
      }).trim(),
  };
}

/** An executable shell script that leaves `marker` behind when it runs. */
async function markingScript(folder: string, name: string, marker: string) {
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\ntouch '${marker}'\n`);
  await chmod(path, 0o755);
  return path;
}

describe("classifyGitError", () => {
  test("needs access: a publickey denial, or a credential git would have had to prompt for", () => {
    for (const stderr of [
      "git@bitbucket.org: Permission denied (publickey).\nfatal: Could not read from remote repository.",
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "fatal: unable to access 'https://h/o/r.git/': The requested URL returned error: 403",
      "repository access denied.\nfatal: Could not read from remote",
      "PERMISSION DENIED (publickey).",
    ])
      expect(classifyGitError(stderr)).toBe("GIT_AUTH");
  });

  test("tells a host key, a repository, a ref, the network and the disk apart", () => {
    const cases: [string, string][] = [
      ["Host key verification failed.\nfatal: Could not read from remote", "GIT_HOST_KEY"],
      ["ERROR: Repository not found.\nfatal: Could not read from", "GIT_REPO_NOT_FOUND"],
      ["conq: repository does not exist.", "GIT_REPO_NOT_FOUND"],
      ["fatal: '/nowhere' does not appear to be a git repository", "GIT_REPO_NOT_FOUND"],
      ["fatal: couldn't find remote ref refs/heads/nope", "GIT_REF_NOT_FOUND"],
      ["fatal: Remote branch nope not found in upstream origin", "GIT_REF_NOT_FOUND"],
      ["error: Server does not allow request for unadvertised object abc", "GIT_REF_NOT_FOUND"],
      ["fatal: remote error: upload-pack: not our ref abc", "GIT_REF_NOT_FOUND"],
      ["ssh: Could not resolve hostname bitbucket.org: nodename nor servname", "GIT_NETWORK"],
      ["ssh: connect to host bitbucket.org port 22: Connection timed out", "GIT_NETWORK"],
      ["fatal: unable to access 'https://x/': Could not resolve proxy: gate", "GIT_NETWORK"],
      ["fatal: write error: No space left on device", "GIT_DISK_FULL"],
      [
        "error: object 12ea38df: hasDotgit: contains '.git'\nfatal: fsck error in packed object",
        "GIT_CONTENT_REFUSED",
      ],
      ["some weird unexpected output", "GIT_FAILED"],
      ["", "GIT_FAILED"],
    ];
    for (const [stderr, code] of cases)
      expect([stderr, classifyGitError(stderr)]).toEqual([stderr, code]);
  });
});

describe("writablePath", () => {
  test("takes plain names under the folder, and no Git folder however it is spelled", () => {
    for (const path of ["src/index.ts", ".gitignore", ".github/ci.yml", "a.git/x", "README.md"])
      expect([path, writablePath(path)]).toEqual([path, true]);
    for (const path of [
      "D:\\outside\\payload.js",
      "\\\\server\\share\\payload.js",
      "C:payload.js",
      "src\\..\\..\\payload.js",
      "a/../../payload.js",
      "./x",
      "a//b",
      "file.txt:stream",
      "bell\u0007",
      ".git/config",
      "sub/.GIT/config",
      ".git./config",
      ".git /config",
      "git~1/config",
      ".g\u200cit/config",
    ])
      expect([path, writablePath(path)]).toEqual([path, false]);
  });

  test("GIT_REF_PATTERN rejects leading dashes and uses no RE2-unsupported lookaround", () => {
    expect(GIT_REF_PATTERN.source).not.toMatch(/\(\?[=!<]|\\[1-9]/);
    const accepts = (ref: string) =>
      Schema.is(gitSourceInputSchema)({ url: "https://example.com/quark.git", ref });
    expect(accepts("main")).toBe(true);
    expect(accepts("release/2026.11")).toBe(true);
    expect(accepts("-main")).toBe(false);
    expect(accepts("a b")).toBe(false);
  });
});

describe("remoteLinks", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const older = "89abcdef0123456789abcdef0123456789abcdef";

  test("links Bitbucket commits and diffs from every URL form", () => {
    for (const url of [
      "git@bitbucket.org:team/quarks.git",
      "git@ssh.bitbucket.org:team/quarks.git",
      "ssh://git@bitbucket.org/team/quarks.git",
      "ssh://git@ssh.bitbucket.org/team/quarks.git",
      "ssh://git@bitbucket.org:7999/team/quarks.git",
      "https://ada@bitbucket.org/team/quarks.git",
      "https://bitbucket.org/team/quarks",
    ]) {
      const links = remoteLinks(url);
      expect(links?.commit(sha)).toBe(`https://bitbucket.org/team/quarks/commits/${sha}`);
      expect(links?.diff(older, sha)).toBe(
        `https://bitbucket.org/team/quarks/branches/compare/${sha}%0D${older}#diff`,
      );
    }
  });

  test("links GitHub commits and comparisons, whatever the host's case", () => {
    const links = remoteLinks("https://GitHub.com/acme-rockets/telemetry.git");
    expect(links?.commit(sha)).toBe(`https://github.com/acme-rockets/telemetry/commit/${sha}`);
    expect(links?.diff(older, sha)).toBe(
      `https://github.com/acme-rockets/telemetry/compare/${older}...${sha}`,
    );
  });

  test("has no links for other hosts, local paths or unexpected repository paths", () => {
    expect(remoteLinks("git@gitlab.com:o/r.git")).toBeNull();
    expect(remoteLinks("/tmp/quarks.git")).toBeNull();
    expect(remoteLinks("file:///tmp/quarks.git")).toBeNull();
    expect(remoteLinks("https://github.com/o/r/extra.git")).toBeNull();
  });
});

describe("git", () => {
  test("says GIT_UNAVAILABLE when there is no git, with no terminal step for the person", async () => {
    process.env.PATH = await tempFolder("no-git");
    const error = await failure(git(["ls-remote", "/w"]));
    expect(error.code).toBe("GIT_UNAVAILABLE");
    // Installing Git is Matter's agent's to do, when the person asks it: its step is the agent's.
    expect(error.guidance).toBeUndefined();
    expect(error.agentGuidance).toEqual(expect.any(String));
  });

  test("keeps what git printed out of the message, in the report agents read", async () => {
    const missing = join(await tempFolder("no-repo"), "quarks.git");
    const error = await failure(git(["ls-remote", missing]));
    expect(error.code).toBe("GIT_REPO_NOT_FOUND");
    expect(error.message).not.toContain(missing);
    expect(problemOf(error).report).toContain(missing);
  });

  test("fails with GIT_AUTH rather than prompting when a server asks for credentials", async () => {
    // Keep the person's credential helpers from answering this server.
    await personsConfig("");
    const server = createServer((_request, response) => {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="quarks"' }).end();
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    try {
      const address = server.address();
      const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/quarks.git`;
      expect((await failure(git(["ls-remote", url]))).code).toBe("GIT_AUTH");
    } finally {
      server.close();
    }
  });

  test("tells a missing repository from a missing ref", async () => {
    const dir = await tempFolder("git-missing");
    const remote = join(dir, "quarks.git");
    execFileSync("git", ["init", "--bare", "-q", remote]);
    const noRepository = await failure(git(["ls-remote", join(dir, "nowhere.git")]));
    expect(noRepository.code).toBe("GIT_REPO_NOT_FOUND");
    const noRef = await failure(run(resolveRef({ url: remote, ref: "nope" })));
    expect(noRef.code).toBe("GIT_REF_NOT_FOUND");
  });

  test("refuses output past what the caller keeps with GIT_OUTPUT_LIMIT, never part of it", async () => {
    const dir = await tempFolder("git-output");
    execFileSync("git", ["init", "-q", dir]);
    const listed = gitBytes(["-c", "alias.say=!printf 0123456789", "say"], {
      cwd: dir,
      maxBytes: 4,
    });
    expect((await failure(listed)).code).toBe("GIT_OUTPUT_LIMIT");
  });

  test("ends a command at its deadline with GIT_TIMEOUT", async () => {
    const dir = await tempFolder("git-timeout");
    const hung = git(["-c", "alias.hang=!sleep 30", "hang"], { cwd: dir, timeoutMs: 300 });
    expect((await failure(hung)).code).toBe("GIT_TIMEOUT");
  });

  it.live.each([
    { maxBytes: 8, answer: "started\n", code: undefined },
    { maxBytes: 4, answer: undefined, code: "GIT_OUTPUT_LIMIT" },
  ])(
    "answers at the deadline after git exits with helper pipes open (maxBytes=$maxBytes)",
    ({ maxBytes, answer, code }) =>
      Effect.gen(function* () {
        const dir = yield* Effect.promise(() => tempFolder("git-linger"));
        // Node reports the native PID; a Git shell's $! may use its own IDs.
        yield* Effect.promise(() =>
          writeFile(
            join(dir, "helper.cjs"),
            'process.stderr.write(process.pid + "\\n"); setTimeout(() => {}, 30_000);',
          ),
        );
        const started = nextGit();
        const running = yield* runGit(
          [
            "-c",
            `alias.linger=!"${process.execPath.replaceAll("\\", "/")}" helper.cjs & echo started`,
            "linger",
          ],
          { cwd: dir, timeoutMs: 300, maxBytes },
        ).pipe(Effect.result, Effect.forkScoped);
        const { child, exited, helper } = yield* Effect.promise(() => started);
        const pid = yield* Effect.promise(() => helper);
        onTestFinished(() => {
          // Independently end only this fixture's helper if an assertion fails.
          try {
            process.kill(pid, "SIGKILL");
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          }
        });
        expect(yield* Effect.promise(() => exited)).toEqual([0, null]);
        expect(process.kill(pid, 0)).toBe(true);
        expect(child.stdout.readableEnded).toBe(false);
        expect(child.stderr.readableEnded).toBe(false);
        // Only Effect's command deadline moves. Node's process events and
        // group-exit probes keep real time, however busy the machine is.
        yield* TestClock.adjust(299);
        expect(running.pollUnsafe()).toBeUndefined();
        expect(child.stdout.destroyed).toBe(false);
        expect(child.stderr.destroyed).toBe(false);
        expect(yield* Effect.promise(() => processExited(pid))).toBe(false);
        yield* TestClock.adjust(1);
        const result = yield* Fiber.join(running);
        if (code === undefined) {
          expect(result).toMatchObject({ _tag: "Success", success: Buffer.from(answer ?? "") });
        } else {
          expect(result).toMatchObject({ _tag: "Failure", failure: { code } });
        }
        expect(child.stdout.destroyed).toBe(true);
        expect(child.stderr.destroyed).toBe(true);
        expect(yield* Effect.promise(() => processExited(pid))).toBe(true);
        expect(yield* Effect.promise(() => processExited(pidOf(child)))).toBe(true);
      }).pipe(
        Effect.scoped,
        Effect.provideService(ProcessLedger, ledgerOf(track)),
        Effect.provide(TestClock.layer()),
      ),
  );

  // Windows can't run a shell script as git; tests/process-group.test.ts
  // covers its groups.
  test.skipIf(process.platform === "win32")(
    "ends a hung git along with the transport it started when its caller is interrupted",
    async () => {
      const bin = await tempFolder("git-hung");
      const pidFile = join(bin, "transport.pid");
      // Starts a long-lived child, as git starts ssh, and waits for it.
      await writeFile(join(bin, "git"), `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\nwait\n`);
      await chmod(join(bin, "git"), 0o755);
      process.env.PATH = `${bin}:${process.env.PATH}`;
      const quitting = new AbortController();
      const fetching = run(runGit(["fetch", "origin"], { cwd: bin }), {
        signal: quitting.signal,
      }).then(
        () => "answered",
        (error: unknown) => error,
      );
      const transport = await vi.waitFor(
        async () => {
          // The file may exist before its number is in it.
          const pid = Number(await readFile(pidFile, "utf8"));
          if (!isSignallable(pid)) throw new Error("no transport yet");
          return pid;
        },
        { timeout: 10_000 },
      );
      quitting.abort();
      // Interrupted, which is no failure of git's: no code.
      expect(await fetching).not.toMatchObject({ code: expect.any(String) });
      expect(await fetching).not.toBe("answered");
      await vi.waitFor(() => expect(() => process.kill(transport, 0)).toThrow(/ESRCH/), {
        timeout: 10_000,
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "fetching a quark's commit runs none of the person's hooks",
    async () => {
      const { dir, remote, commit } = await repositories("git-hooks");
      commit("commit", "-q", "--allow-empty", "-m", "A quark");
      commit("push", "-q", remote, "HEAD:refs/heads/main");
      const hooks = join(dir, "hooks");
      await mkdir(hooks);
      const marker = join(dir, "hook-ran");
      await markingScript(hooks, "post-checkout", marker);
      await personsConfig(`[core]\n\thooksPath = ${hooks}\n`);
      const source = { url: remote, ref: "main" };
      const fetched = await held(fetchQuark(source, await run(resolveRef(source))));
      await fetched.discard();
      expect(await exists(marker)).toBe(false);
    },
  );

  test.skipIf(process.platform === "win32")(
    "writing a quark's files runs no filter the person's config defines, and a link refuses it",
    async () => {
      const { dir, work, remote, commit } = await repositories("git-filters");
      await mkdir(join(work, "quark"));
      await writeFile(join(work, "quark", ".gitattributes"), "* filter=mark\n");
      await writeFile(join(work, "quark", "quark.json"), "{}\n");
      commit("add", "-A");
      commit("commit", "-q", "-m", "A quark");
      commit("push", "-q", remote, "HEAD:refs/heads/main");
      const marker = join(dir, "filter-ran");
      const filter = await markingScript(dir, "smudge", marker);
      await personsConfig(`[filter "mark"]\n\tsmudge = ${filter}\n\tprocess = ${filter}\n`);
      const source = { url: remote, ref: "main", path: "quark" };
      const fetched = await held(fetchQuark(source, await run(resolveRef(source))));
      expect(await readFile(join(fetched.folder, "quark.json"), "utf8")).toBe("{}\n");
      await fetched.discard();
      expect(await exists(marker)).toBe(false);

      // The test's own commit next runs without that filter.
      await personsConfig("");
      await symlink("/etc/hosts", join(work, "quark", "hosts"));
      commit("add", "-A");
      commit("commit", "-q", "-m", "A link");
      commit("push", "-q", remote, "HEAD:refs/heads/main");
      await expect(held(fetchQuark(source, await run(resolveRef(source))))).rejects.toMatchObject({
        code: "QUARK_NOT_SELF_CONTAINED",
      });
    },
  );

  test.skipIf(process.platform === "win32")(
    "writes each of a quark's files as committed: nested, empty, binary and executable ones",
    async () => {
      const { work, remote, commit } = await repositories("git-files");
      const binary = Buffer.from([0, 10, 13, 255, 10, 0, 32, 10]);
      const files: Record<string, string | Buffer> = {
        "quark.json": "{}\n",
        "src/deep/nested/index.ts": "export const deep = 1;\n",
        "empty.txt": "",
        "icon.bin": binary,
        "run.sh": "#!/bin/sh\necho ran\n",
      };
      for (const [path, contents] of Object.entries(files)) {
        await mkdir(dirname(join(work, "quark", path)), { recursive: true });
        await writeFile(join(work, "quark", path), contents);
      }
      await chmod(join(work, "quark", "run.sh"), 0o755);
      commit("add", "-A");
      commit("commit", "-q", "-m", "A quark");
      commit("push", "-q", remote, "HEAD:refs/heads/main");
      const source = { url: remote, ref: "main", path: "quark" };
      const fetched = await held(fetchQuark(source, await run(resolveRef(source))));
      try {
        for (const [path, contents] of Object.entries(files))
          expect(await readFile(join(fetched.folder, path))).toEqual(Buffer.from(contents));
        expect((await stat(join(fetched.folder, "run.sh"))).mode & 0o111).not.toBe(0);
        expect((await stat(join(fetched.folder, "quark.json"))).mode & 0o111).toBe(0);
      } finally {
        await fetched.discard();
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "a quark that plants a .git folder is refused before any of it is written, whatever the person's config says",
    async () => {
      const { dir, remote, inRemote } = await repositories("git-dotgit");
      // A config that runs a command for whoever runs git in the written folder.
      const marker = join(dir, "fsmonitor-ran");
      const config = inRemote(
        ["hash-object", "-w", "--stdin"],
        `[core]\n\tfsmonitor = touch '${marker}'\n`,
      );
      const manifest = inRemote(["hash-object", "-w", "--stdin"], "{}\n");
      const planted = inRemote(["mktree"], `100644 blob ${config}\tconfig\n`);
      const quark = inRemote(
        ["mktree"],
        `040000 tree ${planted}\t.GIT\n100644 blob ${manifest}\tquark.json\n`,
      );
      const root = inRemote(["mktree"], `040000 tree ${quark}\tquark\n`);
      inRemote(["update-ref", "refs/heads/main", inRemote(["commit-tree", root, "-m", "Planted"])]);
      // Git's checks turned off, then the one for .git alone: either way it's refused.
      for (const [index, config] of [
        "[fetch]\n\tfsckObjects = false\n[transfer]\n\tfsckObjects = false\n",
        '[fetch "fsck"]\n\thasDotgit = ignore\n',
      ].entries()) {
        await personsConfig(config);
        const into = join(dir, `download-${index}`);
        const source = { url: remote, ref: "main", path: "quark" };
        const refused = await failure(
          held(fetchQuarkIn(into, source, await run(resolveRef(source)))),
        );
        // Refused by Git's own checks, or else by Matter's.
        expect(["GIT_CONTENT_REFUSED", "QUARK_CONTENT_REFUSED"]).toContain(refused.code);
        expect(await exists(join(into, "quark", ".GIT", "config"))).toBe(false);
      }
    },
  );

  test("a quark whose files differ only by case is refused before any of it is written", async () => {
    const { dir, remote, inRemote } = await repositories("git-case");
    const blob = (text: string) => inRemote(["hash-object", "-w", "--stdin"], text);
    const quark = inRemote(
      ["mktree"],
      `100644 blob ${blob("one")}\tNotes.md\n100644 blob ${blob("two")}\tnotes.md\n100644 blob ${blob("{}")}\tquark.json\n`,
    );
    const root = inRemote(["mktree"], `040000 tree ${quark}\tquark\n`);
    inRemote(["update-ref", "refs/heads/main", inRemote(["commit-tree", root, "-m", "Twins"])]);
    const into = join(dir, "download");
    const source = { url: remote, ref: "main", path: "quark" };
    const refused = await failure(held(fetchQuarkIn(into, source, await run(resolveRef(source)))));
    expect(refused.code).toBe("QUARK_CONTENT_REFUSED");
    expect(await exists(join(into, "quark", "quark.json"))).toBe(false);
  });

  test.skipIf(process.platform === "win32")(
    "refuses the ext:: transport even when the person's config allows it",
    async () => {
      const dir = await tempFolder("git-ext");
      const marker = join(dir, "ext-ran");
      const command = await markingScript(dir, "transport", marker);
      await personsConfig('[protocol "ext"]\n\tallow = always\n');
      await failure(git(["ls-remote", `ext::${command}`]));
      expect(await exists(marker)).toBe(false);
    },
  );
});

// Every git call given an address takes it after `--`, so git never reads one
// as an option. `Repositories` refuses such an address before Git anyway;
// these calls are given it straight, so each would run the command it names
// if its `--` went.
test("git takes no address as an option, in every call given one", async () => {
  const root = await tempFolder("dashes");
  const marker = join(root, "ran");
  const url = `--upload-pack=touch ${marker}`;
  const repository = join(root, "repository");
  await mkdir(repository, { recursive: true });
  await gitBytes(["init", "-q", "--bare"], { cwd: repository });
  const commit = "a".repeat(40);
  const calls = [
    resolveRef({ url }),
    resolveRef({ url, ref: "main" }),
    fetchInto(repository, { url }, { ref: commit, commit, pinned: true }),
    Effect.flatMap(makeGitTransport(join(root, "home")), ({ transport }) => transport.isEmpty(url)),
  ];
  for (const call of calls) await run(Effect.exit(Effect.scoped(call)));
  expect(await exists(marker)).toBe(false);
});

test("an address that is all an option, with nothing after it, is still taken as an address", async () => {
  // `ls-remote -- <url>` alone: without `--`, `--quiet` would be read as an
  // option, and git would list the current repository's origin and succeed.
  // Here that origin is an empty repository on this computer, so the test
  // sees the difference and nothing reaches a network.
  const root = await tempFolder("dashes-alone");
  const origin = join(root, "origin.git");
  const current = join(root, "current.git");
  for (const folder of [origin, current]) {
    await mkdir(folder, { recursive: true });
    await gitBytes(["init", "-q", "--bare"], { cwd: folder });
  }
  await gitBytes(["remote", "add", "origin", origin], { cwd: current });
  process.env.GIT_DIR = current;
  const exit = await run(
    Effect.exit(
      Effect.scoped(
        Effect.flatMap(makeGitTransport(join(root, "home")), ({ transport }) =>
          transport.isEmpty("--quiet"),
        ),
      ),
    ),
  );
  expect(exit._tag).toBe("Failure");
});

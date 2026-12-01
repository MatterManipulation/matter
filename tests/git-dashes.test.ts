import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { runGit } from "../src/installer/git.ts";
import { makeGitTransport } from "../src/installer/git-transport.ts";
import { fetchInto, resolveRef } from "../src/installer/sources.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { tempFolder } from "./temp-folder.ts";

// Every git call given an address takes it after `--`, so git never reads one
// as an option. `Repositories` refuses such an address before Git anyway;
// these calls are given it straight, so each would run the command it names
// if its `--` went.

const unrecorded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(
    effect,
    ProcessLedger,
    ledgerOf(() => () => {}),
  );

test("git takes no address as an option, in every call given one", async () => {
  const root = await tempFolder("dashes");
  const marker = join(root, "ran");
  const url = `--upload-pack=touch ${marker}`;
  const repository = join(root, "repository");
  await mkdir(repository, { recursive: true });
  await Effect.runPromise(unrecorded(runGit(["init", "-q", "--bare"], { cwd: repository })));
  const commit = "a".repeat(40);
  const calls = [
    resolveRef({ url }),
    resolveRef({ url, ref: "main" }),
    fetchInto(repository, { url }, { ref: commit, commit, pinned: true }),
    Effect.flatMap(makeGitTransport(join(root, "home")), ({ transport }) => transport.isEmpty(url)),
  ];
  for (const call of calls) await Effect.runPromise(Effect.exit(Effect.scoped(unrecorded(call))));
  expect(existsSync(marker)).toBe(false);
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
    await Effect.runPromise(unrecorded(runGit(["init", "-q", "--bare"], { cwd: folder })));
  }
  await Effect.runPromise(
    unrecorded(runGit(["remote", "add", "origin", origin], { cwd: current })),
  );
  const before = process.env.GIT_DIR;
  process.env.GIT_DIR = current;
  try {
    const exit = await Effect.runPromise(
      Effect.exit(
        Effect.scoped(
          unrecorded(
            Effect.flatMap(makeGitTransport(join(root, "home")), ({ transport }) =>
              transport.isEmpty("--quiet"),
            ),
          ),
        ),
      ),
    );
    expect(exit._tag).toBe("Failure");
  } finally {
    if (before === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = before;
  }
});

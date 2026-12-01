import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect, test } from "vitest";
import { untrustedProjectArgs } from "../src/agent/drivers/codex-trust.ts";
import { opened } from "./codex-test-session.ts";

/** A folder in a subdirectory of a repository, reached through a link, as
 * one may be: its own spelling and its canonical one differ, and the
 * repository's root above it may hold a layer the person trusts. */
const nestedFolder = Effect.acquireRelease(
  Effect.promise(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "codex-untrusted-")));
    const repository = join(root, "repository");
    await mkdir(join(repository, "sub"), { recursive: true });
    await symlink(join(repository, "sub"), join(repository, "link"));
    return {
      root,
      repository,
      given: join(repository, "link"),
      canonical: join(repository, "sub"),
    };
  }),
  ({ root }) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

/** `folder` and every folder above it, up to the root of its file system. */
const upFrom = (folder: string): string[] =>
  dirname(folder) === folder ? [folder] : [folder, ...upFrom(dirname(folder))];

const untrustedAll = (folders: readonly string[]) =>
  `projects={${folders.map((each) => `${JSON.stringify(each)}={trust_level="untrusted"}`).join(",")}}`;

it.effect(
  "an app server that runs nothing its folder brings starts with Codex's own untrusted decision for that folder and every folder above it, each as given and as its real path, so no layer of a root the person trusts applies, and every other start is unchanged",
  () =>
    Effect.gen(function* () {
      const { repository, given, canonical } = yield* nestedFolder;
      const untrusted = yield* opened({ folder: given, untrustedFolder: true });
      expect(yield* Queue.take(untrusted.launches)).toEqual({
        command: "/codex",
        args: ["app-server", "-c", untrustedAll([given, canonical, ...upFrom(repository)])],
        cwd: given,
        env: { PATH: "/bin" },
      });
      const ordinary = yield* opened({ folder: given });
      expect(yield* Queue.take(ordinary.launches)).toEqual({
        command: "/codex",
        args: ["app-server"],
        cwd: given,
        env: { PATH: "/bin" },
      });
      // The thread itself starts as any other: the decision is the process's.
      expect((yield* untrusted.request("thread/start")).params).toEqual(
        (yield* ordinary.request("thread/start")).params,
      );
    }).pipe(Effect.scoped),
);

it.effect("one whose folder isn't there starts nothing, and says so", () =>
  Effect.gen(function* () {
    const failure = yield* opened({ folder: "/no/such/checkout", untrustedFolder: true }).pipe(
      Effect.flip,
    );
    expect(failure).toMatchObject({ _tag: "ENGINE_START_FAILED" });
  }).pipe(Effect.scoped),
);

test("a folder's path stays data in Codex's TOML, its quote, backslash, DEL and letters beyond ASCII included", () => {
  expect(untrustedProjectArgs(['/r/a"b\\c\u007fé'])).toEqual([
    "-c",
    'projects={"/r/a\\"b\\\\c\\u007fé"={trust_level="untrusted"}}',
  ]);
});

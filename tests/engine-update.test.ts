import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { commandToEnd } from "../src/agent/engine-command.ts";
import { makeEngineRuntime } from "../src/agent/engine-runtime.ts";
import { makeUpdates } from "../src/agent/engine-update.ts";
import type { EngineId } from "../src/agent/engines.ts";
import type { ProcessIdentity } from "../src/agent/process-tree.ts";
import type { UpdateView } from "../src/agent/view.ts";
import { ledgerOf } from "../src/owned-process.ts";
import type { Platform } from "../src/platforms.ts";
import { unusedClaudeSdk } from "./fake-engine.ts";
import { tempFolder } from "./temp-folder.ts";

const posix = process.platform !== "win32";
/** An engine's program at `path` that says `version`, notes how it was asked
 * anything else in `<path>.asked`, and runs `onUpdate` (shell) when asked
 * `update` alone. `<path>.next` is the version an update puts in its place. */
async function program(path: string, version: string, onUpdate: string) {
  await mkdir(join(path, ".."), { recursive: true });
  const body = (said: string, update: string) =>
    [
      "#!/bin/sh",
      `if [ "$1" = --version ]; then echo "${said}"; exit 0; fi`,
      `echo "$#:$*" >> "$0.asked"`,
      `if [ "$#" = 1 ] && [ "$1" = update ]; then ${update}; exit $?; fi`,
      "exit 2",
    ].join("\n");
  await writeFile(path, body(`${version} (Claude Code)`, onUpdate));
  await writeFile(`${path}.next`, body("2.1.400 (Claude Code)", "exit 0"));
  await chmod(path, 0o755);
  await chmod(`${path}.next`, 0o755);
}

/** Matter's updates, on a computer whose person keeps `engine` at `at` under
 * their home folder (its installer's place by default), at an older
 * version, and whose PATH has none of the four. */
const updating = Effect.fn("EngineUpdateTest.updating")(function* (
  onUpdate: string,
  where: { engine?: EngineId; at?: string; onPath?: true } = {},
) {
  const engine = where.engine ?? "claude";
  const root = yield* Effect.promise(() => tempFolder("engine-update"));
  const home = join(root, "home");
  const tools = join(root, "tools");
  const path = where.onPath ? join(tools, engine) : join(home, where.at ?? ".local/bin/claude");
  yield* Effect.promise(() => program(path, engine === "pi" ? "1.0.0" : "2.1.0", onUpdate));
  const owned: ProcessIdentity[] = [];
  const released: ProcessIdentity[] = [];
  const runtime = yield* makeEngineRuntime({
    home: join(root, "matter"),
    userHome: home,
    platform: `${process.platform}-${process.arch}` as Platform,
    env: { PATH: tools },
    pathUnread: false,
    fetch: () => Promise.reject(new Error("No network in a test")),
    claudeSdk: unusedClaudeSdk,
    launch: {
      env: {},
      owned: (identity) => owned.push(identity),
      released: (identities) => released.push(...identities),
    },
    ledger: ledgerOf(() => () => {}),
    log: () => {},
  });
  const changes = yield* Queue.unbounded<void>();
  const lookFor = (id: EngineId) =>
    runtime.installation(id).pipe(Effect.map(({ program }) => program));
  const updates = yield* makeUpdates({
    program: lookFor,
    lookAgain: lookFor,
    run: (binary, args, heard) =>
      commandToEnd(
        {
          binary,
          args,
          // The fake's own shell tools.
          env: { PATH: process.env.PATH ?? "" },
          input: "",
          owned: (identity) => owned.push(identity),
          released: (identities) => released.push(...identities),
        },
        heard,
      ),
    changed: () => Queue.offerUnsafe(changes, undefined),
    log: () => {},
  });
  /** The update's view once `done` says it is, as it changes. */
  const until = (done: (view: UpdateView | undefined) => boolean) =>
    Effect.gen(function* () {
      while (!done(updates.view(engine))) yield* Queue.take(changes);
      return updates.view(engine);
    });
  const asked = Effect.promise(() =>
    readFile(`${path}.asked`, "utf8").then(
      (text) => text.split("\n").filter(Boolean),
      () => [],
    ),
  );
  /** The person's press of Update in the row as it shows the program now. */
  const press = (id: EngineId = engine) =>
    runtime
      .installation(id)
      .pipe(
        Effect.flatMap(({ shown }) =>
          shown.by === "person"
            ? updates.update(id, { path: shown.path, version: shown.version })
            : Effect.void,
        ),
      );
  return { engine, path, runtime, updates, until, asked, owned, released, press };
});

const ended = (view: UpdateView | undefined) => view?.state !== "running";
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

it.live.runIf(posix)(
  "Update runs the program's own update command with nothing else on its line, and Matter then finds the new version, older no more",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { until, asked, runtime, press } = yield* updating(
          `echo "Updating to 2.1.400"; mv "$0.next" "$0"`,
        );
        expect((yield* runtime.installation("claude")).shown).toMatchObject({
          older: { update: true },
        });
        yield* press();
        expect(yield* until(ended)).toBeUndefined();
        expect(yield* asked).toEqual(["1:update"]);
        const { shown } = yield* runtime.installation("claude");
        expect(shown).toEqual({ by: "person", version: "2.1.400", path: expect.any(String) });
      }),
    ),
);

it.live.runIf(posix)(
  "a program anywhere but its installer's place, or Pi, is never updated by Matter",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const where of [{ onPath: true }, { engine: "pi", onPath: true }] as const) {
          const { engine, until, asked, runtime, press } = yield* updating(
            `mv "$0.next" "$0"`,
            where,
          );
          expect((yield* runtime.installation(engine)).shown).toMatchObject({
            older: { update: false },
          });
          yield* press(engine);
          expect(yield* until(ended)).toBeUndefined();
          expect(yield* asked).toEqual([]);
        }
      }),
    ),
);

it.live.runIf(posix)("a second press while one runs starts nothing", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { path, until, asked, press } = yield* updating(
        `while [ ! -e "$0.go" ]; do sleep 0.05; done; mv "$0.next" "$0"`,
      );
      yield* press();
      yield* press();
      yield* Effect.promise(() => writeFile(`${path}.go`, ""));
      expect(yield* until(ended)).toBeUndefined();
      expect(yield* asked).toEqual(["1:update"]);
    }),
  ),
);

it.live.runIf(posix)(
  "Cancel ends the update's group, what it started included, and the program stays as it was",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { updates, until, runtime, owned, released, press } = yield* updating(
          `sleep 300 & echo "Downloading, helper $!"; wait`,
        );
        yield* press();
        const running = yield* until((view) => /helper \d+/.test(view?.line ?? ""));
        expect(running).toMatchObject({ state: "running" });
        const helper = Number(/helper (\d+)/.exec(running?.line ?? "")?.[1]);
        // It runs as every process Matter starts: recorded while it runs.
        expect(owned).toHaveLength(1);
        const [leader] = owned;
        expect(alive(helper)).toBe(true);
        yield* updates.cancel("claude");
        expect(updates.view("claude")).toBeUndefined();
        expect(alive(helper)).toBe(false);
        expect(leader && alive(leader.pid)).toBe(false);
        expect(released).toEqual(owned);
        expect((yield* runtime.installation("claude")).program).toMatchObject({ version: "2.1.0" });
      }),
    ),
);

it.live.runIf(posix)(
  "a failed update shows its last line, with nothing like a token, and isn't run again by a press",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { updates, until, asked, press } = yield* updating(
          `echo "Checking for updates" >&2; echo "Error: key sk-ant-api03-abcdefghijklmnopqrstuvwxyz rejected" >&2; exit 1`,
        );
        yield* press();
        const failed = yield* until(ended);
        expect(failed).toEqual({ state: "failed", line: "Error: key … rejected" });
        yield* press();
        expect(updates.view("claude")).toEqual(failed);
        expect(yield* asked).toEqual(["1:update"]);
      }),
    ),
);

it.live.runIf(posix)(
  "an update that ends well but leaves the program older says what it said",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { until, press } = yield* updating(`echo "Claude Code is up to date (2.1.0)"`);
        yield* press();
        expect(yield* until(ended)).toEqual({
          state: "failed",
          line: "Claude Code is up to date (2.1.0)",
        });
      }),
    ),
);

it.live.runIf(posix)(
  "an update and a sign-in or download of the same engine never run together, whichever starts first",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { path, updates, until, asked, press } = yield* updating(
          `while [ ! -e "$0.go" ]; do sleep 0.05; done; mv "$0.next" "$0"`,
        );
        // A sign-in holds the engine: Update starts nothing.
        const signingIn = yield* Deferred.make<void>();
        const signIn = yield* updates
          .admitted("claude", Deferred.await(signingIn))
          .pipe(Effect.forkScoped);
        yield* press();
        expect(updates.view("claude")).toBeUndefined();
        yield* Deferred.succeed(signingIn, undefined);
        yield* Fiber.join(signIn);
        // An update holds it: a sign-in or download starts nothing.
        yield* press();
        let ran = false;
        expect(
          yield* updates.admitted(
            "claude",
            Effect.sync(() => {
              ran = true;
            }),
          ),
        ).toBeUndefined();
        expect(ran).toBe(false);
        yield* Effect.promise(() => writeFile(`${path}.go`, ""));
        expect(yield* until(ended)).toBeUndefined();
        expect(yield* asked).toEqual(["1:update"]);
      }),
    ),
);

it.live.runIf(posix)(
  "Update runs the program the row showed, or none: one found in its place since starts nothing",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { path, updates, until, asked, runtime } = yield* updating(`mv "$0.next" "$0"`);
        const { shown } = yield* runtime.installation("claude");
        // Another older Claude in the same place, as the row still shows the first.
        yield* Effect.promise(() => program(path, "2.1.1", `mv "$0.next" "$0"`));
        if (shown.by !== "person") throw new Error("Claude is the person's");
        yield* updates.update("claude", { path: shown.path, version: shown.version });
        expect(yield* until(ended)).toBeUndefined();
        expect(yield* asked).toEqual([]);
        expect((yield* runtime.installation("claude")).shown).toMatchObject({ version: "2.1.1" });
      }),
    ),
);

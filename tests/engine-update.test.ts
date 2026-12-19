import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { commandToEnd } from "../src/agent/engine-command.ts";
import { makeReleases } from "../src/agent/engine-releases.ts";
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

/** Matter's updates, on a computer whose person keeps Claude at its installer's
 * place under their home folder, at an older version, and whose PATH has none
 * of the four. */
const updating = Effect.fn("EngineUpdateTest.updating")(function* (onUpdate: string) {
  const engine: EngineId = "claude";
  const root = yield* Effect.promise(() => tempFolder("engine-update"));
  const home = join(root, "home");
  const tools = join(root, "tools");
  const path = join(home, ".local/bin/claude");
  yield* Effect.promise(() => program(path, "2.1.0", onUpdate));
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
    release: () => ({ by: "native", latest: "2.1.400" }),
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
    runtime.installation(id).pipe(
      Effect.flatMap(({ shown }) =>
        shown.by === "person"
          ? updates.update(id, {
              path: shown.path,
              version: shown.version,
              latest: "2.1.400",
              by: "native",
            })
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
          manager: "native",
          older: { line: expect.any(String) },
        });
        yield* press();
        expect(yield* until(ended)).toBeUndefined();
        expect(yield* asked).toEqual(["1:update"]);
        const { shown } = yield* runtime.installation("claude");
        expect(shown).toEqual({
          by: "person",
          version: "2.1.400",
          path: expect.any(String),
          manager: "native",
        });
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
        const pending = yield* press().pipe(Effect.flip, Effect.forkScoped);
        const running = yield* until((view) => /helper \d+/.test(view?.line ?? ""));
        expect(running).toMatchObject({ state: "running" });
        const helper = Number(/helper (\d+)/.exec(running?.line ?? "")?.[1]);
        // It runs as every process Matter starts: recorded while it runs.
        expect(owned).toHaveLength(1);
        const [leader] = owned;
        expect(alive(helper)).toBe(true);
        yield* updates.cancel("claude");
        expect((yield* Fiber.join(pending))._tag).toBe("ENGINE_UPDATE_FAILED");
        expect(updates.view("claude")).toBeUndefined();
        expect(alive(helper)).toBe(false);
        expect(leader && alive(leader.pid)).toBe(false);
        expect(released).toEqual(owned);
        expect((yield* runtime.installation("claude")).program).toMatchObject({ version: "2.1.0" });
      }),
    ),
);

it.live.runIf(posix)(
  "a failed update shows its last line, with nothing like a token, and can be retried explicitly",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { updates, until, asked, press } = yield* updating(
          `echo "Checking for updates" >&2; echo "Error: key sk-ant-api03-abcdefghijklmnopqrstuvwxyz rejected" >&2; exit 1`,
        );
        yield* Effect.flip(press());
        const failed = yield* until(ended);
        expect(failed).toEqual({ state: "failed", line: "Error: key … rejected" });
        yield* Effect.flip(press());
        expect(updates.view("claude")).toEqual(failed);
        expect(yield* asked).toEqual(["1:update", "1:update"]);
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
        yield* Effect.flip(press());
        expect(updates.view("claude")).toBeUndefined();
        yield* Deferred.succeed(signingIn, undefined);
        yield* Fiber.join(signIn);
        // An update holds it: a sign-in or download starts nothing.
        const pending = yield* press().pipe(Effect.forkScoped);
        yield* until((view) => view?.state === "running");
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
        yield* Fiber.join(pending);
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
        yield* Effect.flip(
          updates.update("claude", {
            path: shown.path,
            version: shown.version,
            latest: "2.1.400",
            by: "native",
          }),
        );
        expect((yield* until(ended))?.state).toBe("failed");
        expect(yield* asked).toEqual([]);
        expect((yield* runtime.installation("claude")).shown).toMatchObject({ version: "2.1.1" });
      }),
    ),
);

it.effect(
  "offers only a newer stable release for this installation, and drops it when the manager changes",
  () =>
    Effect.gen(function* () {
      let codex: "npm" | "brew" = "npm";
      const seen = new Set<string>();
      let changes = 0;
      const releases = yield* makeReleases({
        platform: "darwin-arm64",
        program: (id) => {
          if (id === "codex")
            return { by: "person", manager: codex, path: "/codex", version: "0.301.0" };
          if (id === "pi") return { by: "person", manager: "brew", path: "/pi", version: "1.1.3" };
          if (id === "claude")
            return { by: "person", manager: "native", path: "/claude", version: "2.1.310" };
          return { by: "none" };
        },
        get: async (url) => {
          seen.add(String(url));
          if (String(url).endsWith("/@openai/codex/latest"))
            return Response.json({ name: "@openai/codex", version: "0.302.0" });
          if (String(url).endsWith("/cask/codex.json"))
            return Response.json({ token: "codex", version: "0.301.0" });
          if (String(url).endsWith("/formula/pi-coding-agent.json"))
            return Response.json({ name: "pi-coding-agent", versions: { stable: "1.3.0" } });
          return Response.json({ name: "@anthropic-ai/claude-code", version: "2.3.0-rc.2" });
        },
        changed: () => {
          changes++;
        },
      });
      yield* releases.check;
      expect(changes).toBe(3);
      yield* releases.check;
      expect(changes).toBe(3);
      expect(seen.size).toBe(3);
      expect(releases.view("codex")).toEqual({ by: "npm", latest: "0.302.0" });
      expect(releases.view("claude")).toEqual({ problem: expect.any(String) });
      expect(releases.view("pi")).toEqual({ by: "brew", latest: "1.3.0" });
      codex = "brew";
      expect(releases.view("codex")).toBeUndefined();
      yield* releases.check;
      expect(releases.view("codex")?.latest).toBeUndefined();
      expect(releases.view("codex")?.problem).toBeUndefined();
    }),
);

it.effect(
  "npm updates only to the release reviewed by the person and verifies the new version before answering",
  () =>
    Effect.gen(function* () {
      const commands: string[][] = [];
      const seen = {
        path: "/bin/codex",
        version: "0.301.0",
        by: "npm" as const,
        latest: "0.302.0",
      };
      const installed = { by: "person" as const, version: seen.version, path: seen.path };
      const updates = yield* makeUpdates({
        release: () => ({ by: "npm", latest: seen.latest }),
        program: () =>
          Effect.succeed({
            ...installed,
            version: seen.version,
            update: { by: "npm", path: "/bin/npm", args: ["install", "-g", "@openai/codex"] },
          }),
        lookAgain: () => Effect.succeed({ ...installed }),
        run: (path, args) => {
          commands.push([path, ...args]);
          return Effect.succeed({ code: 0 });
        },
        changed: () => {},
        log: () => {},
      });
      yield* Effect.flip(updates.update("codex", { ...seen, by: "native" }));
      yield* Effect.flip(updates.update("codex", { ...seen, latest: "0.399.0" }));
      expect(commands).toEqual([]);
      yield* Effect.flip(updates.update("codex", seen));
      expect(updates.view("codex")?.state).toBe("failed");
      expect(commands).toEqual([["/bin/npm", "install", "-g", "@openai/codex@0.302.0"]]);
      installed.version = seen.latest;
      yield* updates.update("codex", seen);
      expect(updates.view("codex")).toBeUndefined();
    }),
);

it.effect(
  "concurrent npm updates serialize in the agent service and brew updates disable automatic dependent upgrades",
  () =>
    Effect.gen(function* () {
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      let activeNpm = 0;
      let peakNpm = 0;
      const brewEnvs: (Readonly<Record<string, string>> | undefined)[] = [];
      const versions: Record<string, string> = { codex: "0.301.0", pi: "1.8.0", opencode: "2.4.0" };
      const updates = yield* makeUpdates({
        release: (id) =>
          id === "codex"
            ? { by: "npm", latest: "0.302.0" }
            : id === "pi"
              ? { by: "npm", latest: "1.10.0" }
              : id === "opencode"
                ? { by: "brew", latest: "2.6.0" }
                : undefined,
        program: (id) =>
          Effect.succeed({
            by: "person" as const,
            version: versions[id] ?? "1.0.0",
            path: `/bin/${id}`,
            update:
              id === "opencode"
                ? {
                    by: "brew" as const,
                    path: "/opt/homebrew/bin/brew",
                    args: ["upgrade", "opencode"],
                  }
                : {
                    by: "npm" as const,
                    path: "/bin/npm",
                    args: [
                      "install",
                      "-g",
                      "--registry=https://registry.npmjs.org/",
                      id === "codex" ? "@openai/codex" : "@earendil-works/pi-coding-agent",
                    ],
                  },
          }),
        lookAgain: (id) =>
          Effect.succeed({
            by: "person" as const,
            version: id === "codex" ? "0.302.0" : id === "pi" ? "1.10.0" : "2.6.0",
            path: `/bin/${id}`,
          }),
        run: (path, args, _heard, extraEnv) => {
          if (path === "/opt/homebrew/bin/brew") {
            brewEnvs.push(extraEnv);
            return Effect.succeed({ code: 0 });
          }
          return Effect.gen(function* () {
            activeNpm++;
            peakNpm = Math.max(peakNpm, activeNpm);
            if (args.some((arg) => arg.includes("@openai/codex"))) {
              yield* Deferred.succeed(firstStarted, undefined);
              yield* Deferred.await(releaseFirst);
            }
            activeNpm--;
            return { code: 0 };
          });
        },
        changed: () => {},
        log: () => {},
      });

      const first = yield* Effect.forkChild(
        updates.update("codex", {
          path: "/bin/codex",
          version: "0.301.0",
          by: "npm",
          latest: "0.302.0",
        }),
      );
      yield* Deferred.await(firstStarted);
      const second = yield* Effect.forkChild(
        updates.update("pi", {
          path: "/bin/pi",
          version: "1.8.0",
          by: "npm",
          latest: "1.10.0",
        }),
      );
      const brew = yield* Effect.forkChild(
        updates.update("opencode", {
          path: "/bin/opencode",
          version: "2.4.0",
          by: "brew",
          latest: "2.6.0",
        }),
      );
      // Brew runs in its own lane while npm is busy.
      yield* Fiber.join(brew);
      expect(brewEnvs).toEqual([{ HOMEBREW_NO_INSTALLED_DEPENDENTS_CHECK: "1" }]);
      expect(peakNpm).toBe(1);
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      expect(peakNpm).toBe(1);
    }),
);

it.effect(
  "a queued npm update revalidates after acquiring its lane and refuses to downgrade a newer install",
  () =>
    Effect.gen(function* () {
      const firstStarted = yield* Deferred.make<void>();
      const releaseFirst = yield* Deferred.make<void>();
      const secondQueued = yield* Deferred.make<void>();
      const ran: string[] = [];
      let piProgramReads = 0;
      const versions: Record<string, string> = { codex: "0.301.0", pi: "1.8.0" };
      const updates = yield* makeUpdates({
        release: (id) =>
          id === "codex"
            ? { by: "npm", latest: "0.302.0" }
            : id === "pi"
              ? { by: "npm", latest: "1.10.0" }
              : undefined,
        program: (id) =>
          Effect.sync(() => {
            if (id === "pi") piProgramReads++;
            return {
              by: "person" as const,
              version: versions[id] ?? "1.0.0",
              path: `/bin/${id}`,
              update: {
                by: "npm" as const,
                path: "/bin/npm",
                args: [
                  "install",
                  "-g",
                  id === "codex" ? "@openai/codex" : "@earendil-works/pi-coding-agent",
                ],
              },
            };
          }),
        lookAgain: (id) =>
          Effect.succeed({
            by: "person" as const,
            version: id === "codex" ? "0.302.0" : (versions[id] ?? "1.0.0"),
            path: `/bin/${id}`,
          }),
        run: (_path, args) =>
          Effect.gen(function* () {
            const spec = args.at(-1) ?? "";
            ran.push(spec);
            if (spec.startsWith("@openai/codex")) {
              yield* Deferred.succeed(firstStarted, undefined);
              yield* Deferred.await(releaseFirst);
            }
            return { code: 0 };
          }),
        changed: () => {
          if (updates.view("pi")?.state === "running")
            Deferred.doneUnsafe(secondQueued, Effect.void);
        },
        log: () => {},
      });

      const first = yield* Effect.forkChild(
        updates.update("codex", {
          path: "/bin/codex",
          version: "0.301.0",
          by: "npm",
          latest: "0.302.0",
        }),
      );
      yield* Deferred.await(firstStarted);
      const second = yield* Effect.forkChild(
        Effect.flip(
          updates.update("pi", {
            path: "/bin/pi",
            version: "1.8.0",
            by: "npm",
            latest: "1.10.0",
          }),
        ),
      );
      yield* Deferred.await(secondQueued);
      yield* Effect.yieldNow;
      // Pi is parked on the npm lane and has not validated its binary yet.
      expect(piProgramReads).toBe(0);
      // Person upgrades Pi externally past the reviewed version while it waits on the npm lane.
      versions.pi = "1.12.0";
      yield* Deferred.succeed(releaseFirst, undefined);
      yield* Fiber.join(first);
      expect((yield* Fiber.join(second))._tag).toBe("ENGINE_UPDATE_FAILED");
      expect(piProgramReads).toBe(1);
      expect(ran).toEqual(["@openai/codex@0.302.0"]);
    }),
);

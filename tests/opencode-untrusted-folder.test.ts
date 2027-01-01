// OpenCode's server for a session that runs nothing its folder brings, as the
// driver starts it, with the stand-in for `opencode serve`
// (`fixtures/opencode/serve.mjs`), which echoes how it was started.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import {
  EngineLauncher,
  EngineStartFailed,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import {
  OpenCodeServer,
  type ServerOptions,
  serverLayer,
} from "../src/agent/drivers/opencode-server.ts";
import { engineLauncherLayer } from "../src/agent/engine-process.ts";
import { fakeHost } from "./fake-engine.ts";
import { tempFolder } from "./temp-folder.ts";

const serve = {
  command: process.execPath,
  args: [join(import.meta.dirname, "fixtures", "opencode", "serve.mjs")],
  version: "2.2.6",
};

/** How a server started with `options` under `env` says it was started. */
const startedWith = (env: NodeJS.ProcessEnv, options?: ServerOptions) =>
  Effect.gen(function* () {
    const layer = serverLayer(serve, env).pipe(
      Layer.provide(engineLauncherLayer({ owned: () => {}, released: () => {} })),
    );
    const scope = yield* Scope.make();
    const connection = yield* OpenCodeServer.use((server) =>
      server.start(process.cwd(), options),
    ).pipe(Effect.provide(layer), Scope.provide(scope));
    const { body } = yield* connection.request("GET", "/api/x");
    yield* Scope.close(scope, Exit.void);
    const { method: _method, url: _url, body: _body, ...rest } = body as Record<string, unknown>;
    return rest;
  });

// Only what the test names: none of the machine's own OPENCODE_ variables.
const PLAIN = { PATH: process.env.PATH };
/** Matter's schedules are the ones the person sees. */
const TIMERS_OFF = { automations: false };
const ARGS = ["serve", "--hostname=127.0.0.1", "--port=0"];

it.live(
  "a session's server that runs nothing its folder brings has OpenCode's own project configuration off, the person's own inline configuration as they wrote it, and every other session's starts as before",
  () =>
    Effect.gen(function* () {
      expect(yield* startedWith(PLAIN, { untrustedFolder: true })).toEqual({
        args: ARGS,
        env: ["OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_PROJECT_DISABLE"],
        config: JSON.stringify(TIMERS_OFF),
        projectConfigOff: "1",
      });
      const skills = ["/home/q/projects/skills"];
      const theirs = JSON.stringify({ model: "x", plugins: ["their-plugin"] });
      expect(
        yield* startedWith(
          { ...PLAIN, OPENCODE_CONFIG_CONTENT: theirs },
          { untrustedFolder: true, skills },
        ),
      ).toEqual({
        args: ARGS,
        env: ["OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_PROJECT_DISABLE"],
        config: JSON.stringify({ model: "x", plugins: ["their-plugin"], skills, ...TIMERS_OFF }),
        projectConfigOff: "1",
      });
      // The person's own switch for project configuration doesn't turn it on here.
      expect(
        (yield* startedWith(
          { ...PLAIN, OPENCODE_CONFIG_PROJECT_DISABLE: "0" },
          { untrustedFolder: true },
        )).projectConfigOff,
      ).toBe("1");
      expect(yield* startedWith(PLAIN)).toEqual({
        args: ARGS,
        env: ["OPENCODE_CONFIG_CONTENT"],
        config: JSON.stringify(TIMERS_OFF),
      });
      expect(yield* startedWith(PLAIN, { skills })).toEqual({
        args: ARGS,
        env: ["OPENCODE_CONFIG_CONTENT"],
        config: JSON.stringify({ skills, ...TIMERS_OFF }),
      });
    }),
);

it.effect(
  "the driver asks for a server that runs nothing its folder brings exactly for a session that says so, for a fork too",
  () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => tempFolder("opencode-skills"));
      const installed = join(base, "skills");
      const write = (path: string, text: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      };
      // One quark with operations, and one of skills alone.
      const themes = join(base, "themes", "skills");
      write(join(base, "quark.json"), '{"id":"draw","operations":[{}]}');
      write(join(base, "themes", "quark.json"), '{"id":"themes","operations":[]}');
      const front = "---\nname: draw\n---\n";
      write(join(installed, "draw", "SKILL.md"), `${front}\nRead first.\n`);
      write(join(themes, "colours", "SKILL.md"), `${front}\nPick two.\n`);
      const given: Record<string, string>[] = [];
      const asked: (ServerOptions | undefined)[] = [];
      // A server that records how it was asked for, and doesn't start.
      const recording = Layer.succeed(
        OpenCodeServer,
        OpenCodeServer.of({
          start: (_folder, options) =>
            Effect.suspend(() => {
              const [folder] = options?.skills ?? [];
              asked.push(folder ? { ...options, skills: ["copies"] } : options);
              if (folder)
                given.push(
                  Object.fromEntries(
                    ["matter-draw/draw", "matter-themes/colours"].map((skill) => [
                      skill,
                      readFileSync(join(folder, skill, "SKILL.md"), "utf8"),
                    ]),
                  ),
                );
              return Effect.fail(new EngineStartFailed({ message: "Not started" }));
            }),
        }),
      );
      const driver = yield* driverFromServer.pipe(Effect.provide(recording));
      const start: SessionStart = { folder: "/work", mode: "full-access", choices: {} };
      const skills = [installed, themes];
      for (const each of [
        { ...start, untrustedFolder: true as const },
        { ...start, untrustedFolder: true as const, skills },
        start,
        { ...start, skills },
      ])
        yield* Effect.flip(driver.open(each, fakeHost()));
      const from = { session: "ses_a", at: "1", folder: "/work" };
      yield* Effect.flip(driver.fork({ ...start, untrustedFolder: true, from }, fakeHost()));
      yield* Effect.flip(driver.fork({ ...start, from }, fakeHost()));
      expect(asked).toEqual([
        { untrustedFolder: true },
        { skills: ["copies"], untrustedFolder: true },
        {},
        { skills: ["copies"] },
        { untrustedFolder: true },
        {},
      ]);
      // Each a copy under its own name, a quark's with operations saying first how they are called: OpenCode lists none.
      const line =
        "Call this quark's tools through `matter_quark_call`, with quark `draw`; `operation` is the tool's name, without `matter_draw_`.";
      const copies = {
        "matter-draw/draw": `${front}${line}\n\nRead first.\n`,
        "matter-themes/colours": `${front}\nPick two.\n`,
      };
      expect(given).toEqual([copies, copies]);
    }).pipe(Effect.scoped),
);

it.effect(
  "an OpenCode older than 2.0.0, which reads neither the switch nor speaks as this driver reads, is refused before anything of it starts, in any folder",
  () =>
    Effect.gen(function* () {
      const launched: string[] = [];
      const recording = Layer.succeed(
        EngineLauncher,
        EngineLauncher.of({
          launch: (launch) =>
            Effect.suspend(() => {
              launched.push(launch.cwd);
              return Effect.die(new Error("Nothing should start"));
            }),
        }),
      );
      for (const options of [{ untrustedFolder: true as const }, {}]) {
        const failure = yield* OpenCodeServer.use((server) =>
          server.start("/checkout", options),
        ).pipe(
          Effect.provide(
            serverLayer({ ...serve, version: "1.2.27" }, PLAIN).pipe(Layer.provide(recording)),
          ),
          Effect.flip,
        );
        expect(failure).toMatchObject({
          _tag: "ENGINE_TOO_OLD",
          message: "OpenCode 1.2.27 is older than 2.0.0, the oldest Matter runs",
          guidance: "Update it in Settings → Providers.",
        });
      }
      expect(launched).toEqual([]);
    }).pipe(Effect.scoped),
);

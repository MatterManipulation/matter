// Which program each engine runs on: the person's own, or none.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { ENGINES } from "../src/agent/engines.ts";
import { computer } from "./engine-computer.ts";
import { fakeHost } from "./fake-engine.ts";

const posix = process.platform !== "win32";

it.effect.runIf(posix)(
  "a failed start keeps its own diagnosis on both newer and older programs",
  () =>
    Effect.gen(function* () {
      for (const version of ["99.0.0", "0.173.0"]) {
        const { open } = yield* computer({ programs: { codex: `echo "codex-cli ${version}"` } });
        const failure = yield* open("codex");
        expect(failure.message).toBe("The agent didn't start");
        expect(failure.guidance).toBeUndefined();
      }
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "the person's own program on their PATH is the one started, never one in Matter's home",
  () =>
    Effect.gen(function* () {
      const { tools, runtime, started, open } = yield* computer({
        programs: { codex: 'echo "codex-cli 0.174.0"' },
      });
      const installation = yield* runtime.installation("codex");
      expect(installation).toMatchObject({
        version: "0.174.0",
        program: { by: "person", path: join(tools, "codex"), version: "0.174.0" },
      });
      yield* open("codex");
      expect(started.map((each) => each.command)).toEqual([join(tools, "codex")]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "on Windows, Claude is the person's own claude.exe on their Path, never npm's shim before it",
  () =>
    Effect.gen(function* () {
      const windows = { platform: "win32-x64", pathName: "Path" } as const;
      const claude = 'echo "2.1.330 (Claude Code)"';
      const shimOnly = yield* computer({
        ...windows,
        programs: { "claude.cmd": claude, claude },
      });
      expect((yield* shimOnly.runtime.installation("claude")).shown).toEqual({ by: "none" });
      const exe = yield* computer({
        ...windows,
        programs: { "claude.cmd": claude, "claude.exe": claude },
      });
      expect((yield* exe.runtime.installation("claude")).program).toEqual({
        by: "person",
        path: join(exe.tools, "claude.exe"),
        version: "2.1.330",
      });
      yield* exe.open("claude");
      // Each of its starts is claude.exe.
      expect(new Set(exe.started.map((each) => each.command))).toEqual(
        new Set([join(exe.tools, "claude.exe")]),
      );
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "on Windows, Antigravity offers its PowerShell installer and runs agy.exe (never a .cmd shim)",
  () =>
    Effect.gen(function* () {
      const windows = { platform: "win32-x64", pathName: "Path" } as const;
      const greet =
        'read line; echo \'{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,"agentInfo":{"name":"Antigravity ACP Server","version":"1.5.27"}}}\'';
      const shimOnly = yield* computer({
        ...windows,
        programs: { "agy.cmd": greet, agy: greet },
      });
      const absent = yield* shimOnly.runtime.installation("antigravity");
      expect(absent.shown).toEqual({ by: "none" });
      expect(absent.get).toEqual({
        by: "installer",
        command: "irm https://antigravity.google/cli/install.ps1 | iex",
      });
      const exe = yield* computer({
        ...windows,
        programs: { "agy.cmd": greet, "agy.exe": greet },
      });
      expect((yield* exe.runtime.installation("antigravity")).program).toEqual({
        by: "person",
        path: join(exe.tools, "agy.exe"),
        version: "1.5.27",
      });
      yield* exe.open("antigravity");
      expect(new Set(exe.started.map((each) => each.command))).toEqual(
        new Set([join(exe.tools, "agy.exe")]),
      );
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "a program of theirs that doesn't start runs nothing, with its last line",
  () =>
    Effect.gen(function* () {
      const broken = 'echo "mise ERROR No version is set for shim" >&2; exit 1';
      const { tools, runtime, started, open } = yield* computer({
        programs: { codex: broken, claude: broken },
      });
      for (const engine of ["codex", "claude"] as const)
        expect((yield* runtime.installation(engine)).program).toEqual({
          by: "none",
          passed: { path: join(tools, engine), line: "mise ERROR No version is set for shim" },
        });
      yield* open("codex");
      yield* open("claude");
      expect(started).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "Check again reads the version anew, though the file is the same: a shim whose program changed",
  () =>
    Effect.gen(function* () {
      const { tools, runtime } = yield* computer({
        programs: { pi: 'cat "$(dirname "$0")/pi-version"' },
      });
      const said = join(tools, "pi-version");
      yield* Effect.promise(() => writeFile(said, "1.5.0\n"));
      expect((yield* runtime.installation("pi")).program).toMatchObject({ version: "1.5.0" });
      yield* Effect.promise(() => writeFile(said, "1.6.0\n"));
      // The shim itself didn't change: its version is the one kept.
      expect((yield* runtime.installation("pi")).program).toMatchObject({ version: "1.5.0" });
      expect((yield* runtime.installation("pi", true)).program).toMatchObject({
        by: "person",
        path: join(tools, "pi"),
        version: "1.6.0",
      });
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "a conversation made while its engine was missing runs the program installed since",
  () =>
    Effect.gen(function* () {
      const { root, tools, started, made } = yield* computer();
      const driver = yield* made("codex");
      yield* Effect.promise(async () => {
        await writeFile(join(tools, "codex"), '#!/bin/sh\necho "codex-cli 0.174.0"\n');
        await chmod(join(tools, "codex"), 0o755);
      });
      yield* Effect.flip(
        driver.open({ folder: root, mode: ENGINES.codex.modes.asks, choices: {} }, fakeHost()),
      );
      expect(started.map((each) => each.command)).toEqual([join(tools, "codex")]);
    }).pipe(Effect.scoped),
);

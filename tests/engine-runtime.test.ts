// Which program each engine runs on: the person's own, or none.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { expect } from "vitest";
import { ENGINES } from "../src/agent/engines.ts";
import { computer } from "./engine-computer.ts";
import { fakeHost } from "./fake-engine.ts";

const posix = process.platform !== "win32";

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
  "with none found, nothing starts, and each says how a person gets it: its own installer, or Pi's command",
  () =>
    Effect.gen(function* () {
      const { runtime, started, open, build } = yield* computer();
      const shown = (engine: "claude" | "codex" | "opencode" | "pi") =>
        runtime.installation(engine).pipe(Effect.map(({ shown, get }) => ({ shown, get })));
      expect(yield* shown("claude")).toEqual({
        shown: { by: "none" },
        get: { by: "installer", command: "curl -fsSL https://claude.ai/install.sh | bash" },
      });
      expect((yield* shown("opencode")).get).toEqual({
        by: "installer",
        command: "curl -fsSL https://opencode.ai/v2/install | bash",
      });
      expect((yield* shown("codex")).get).toEqual({
        by: "installer",
        command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
      });
      expect((yield* shown("pi")).get).toEqual({
        by: "hand",
        command: "curl -fsSL https://pi.dev/install.sh | sh",
      });
      expect((yield* runtime.installation("pi")).install).toBeUndefined();
      // Its driver is built, so a conversation can wait on it for Install; every act fails.
      expect(Exit.isSuccess(yield* build("claude"))).toBe(true);
      expect((yield* open("claude")).message).toBe("Claude isn't on this computer");
      expect(started).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "on Windows, Claude is the person's own claude.exe on their Path, never npm's shim before it; with none, Anthropic's PowerShell installer, and OpenAI's for Codex; OpenCode and Pi run on macOS and Linux only",
  () =>
    Effect.gen(function* () {
      const windows = { platform: "win32-x64", pathName: "Path" } as const;
      const claude = 'echo "2.1.330 (Claude Code)"';
      const shimOnly = yield* computer({
        ...windows,
        programs: { "claude.cmd": claude, claude, "opencode.exe": 'echo "opencode v2.3.0"' },
      });
      expect(yield* shimOnly.runtime.installation("claude")).toMatchObject({
        shown: { by: "none" },
        get: { by: "installer", command: "irm https://claude.ai/install.ps1 | iex" },
      });
      for (const engine of ["opencode", "pi"] as const)
        expect(yield* shimOnly.runtime.installation(engine)).toMatchObject({
          shown: { by: "none" },
          get: { by: "none" },
        });
      expect((yield* shimOnly.runtime.installation("opencode")).install).toBeUndefined();
      expect((yield* shimOnly.runtime.installation("codex")).get).toEqual({
        by: "installer",
        command: "irm https://chatgpt.com/codex/install.ps1 | iex",
      });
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
  "a start that fails on a newer or older program names its version and gives the right recovery",
  () =>
    Effect.gen(function* () {
      const newer = yield* computer({ programs: { codex: 'echo "codex-cli 0.175.0"' } });
      yield* newer.runtime.installation("codex");
      expect((yield* newer.open("codex")).message).toBe(
        "The agent didn't start. Codex 0.175.0 is newer than this Matter has been tried with (0.174.0).",
      );
      const older = yield* computer({ programs: { codex: 'echo "codex-cli 0.150.0"' } });
      yield* older.runtime.installation("codex");
      expect(yield* older.open("codex")).toMatchObject({
        message:
          "The agent didn't start. Codex 0.150.0 is older than this Matter was tried with (0.174.0).",
        guidance: "Update it the way you installed it.",
      });
      expect(older.started.map((each) => each.command)).toEqual([join(older.tools, "codex")]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "with the terminal's PATH unread, an engine Matter didn't find says it may be where Matter didn't look; one it found says nothing of it",
  () =>
    Effect.gen(function* () {
      const { runtime } = yield* computer({
        programs: { opencode: 'echo "opencode v2.3.0"' },
        pathUnread: true,
      });
      expect((yield* runtime.installation("claude")).shown).toEqual({ by: "none", unread: true });
      expect((yield* runtime.installation("opencode")).shown).toMatchObject({ by: "person" });
      expect((yield* runtime.installation("opencode")).shown).not.toHaveProperty("unread");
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

it.effect.runIf(posix)(
  "a program the person installs while Matter runs is the one the next launch starts",
  () =>
    Effect.gen(function* () {
      const { tools, runtime, started, open } = yield* computer({});
      expect((yield* runtime.installation("codex")).program.by).toBe("none");
      // Installed since Matter last looked, with no conversation started.
      yield* Effect.promise(async () => {
        await writeFile(join(tools, "codex"), '#!/bin/sh\necho "codex-cli 0.174.0"\n');
        await chmod(join(tools, "codex"), 0o755);
      });
      yield* open("codex");
      expect(started.map((each) => each.command)).toEqual([join(tools, "codex")]);
    }).pipe(Effect.scoped),
);

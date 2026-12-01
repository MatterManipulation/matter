// An engine's own installer, run by Install when its program isn't on this
// computer: fake installers served in place of the vendors', never the network.
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { makeEngine } from "../src/agent/engine.ts";
import { bashShell, installerLine, runInstaller } from "../src/agent/installer.ts";
import type { EngineView } from "../src/agent/view.ts";
import { computer } from "./engine-computer.ts";

const posix = process.platform !== "win32";

/** Claude Code's installer as a fake: it says where it is, does `body`, and
 * ends as `body` does. */
const installer = (body: string) => async () =>
  new Response(`#!/bin/bash\necho "Setting up Claude Code..."\n${body}\n`);

/** What Anthropic's installer leaves: `claude` where its installer puts it. */
const INSTALLS = [
  'mkdir -p "$HOME/.local/bin"',
  `printf '#!/bin/sh\\necho "2.1.400 (Claude Code)"\\n' > "$HOME/.local/bin/claude"`,
  'chmod +x "$HOME/.local/bin/claude"',
  'echo "Installation complete!"',
].join("\n");

/** Claude, missing, as Settings → Agent drives it, on a computer whose
 * installer is `body`; each view as it changes. */
const missingClaude = Effect.fn("InstallerTest.missingClaude")(function* (
  body: string,
  on: Omit<Parameters<typeof computer>[0] & {}, "fetch"> = {},
) {
  const made = yield* computer({ ...on, fetch: installer(body) });
  const installation = yield* made.runtime.installation("claude");
  const views = yield* Queue.unbounded<EngineView>();
  const engine = yield* makeEngine({
    engine: "claude",
    shown: installation.shown,
    get: installation.get,
    ...(installation.install ? { install: installation.install } : {}),
    identity: Effect.succeed({ signedIn: false }),
    changed: () => Queue.offerUnsafe(views, engine.view),
    reconnect: Effect.void,
    log: () => {},
  });
  /** Waits for the view to come to `wanted`. */
  const until = (wanted: (view: EngineView) => boolean) =>
    Queue.take(views).pipe(Effect.repeat({ until: wanted }));
  return { ...made, engine, until };
});

it.effect.runIf(posix)(
  "a missing Claude's Install runs its installer, fetched from Anthropic's address, recorded in a group of its own, and then finds the program",
  () =>
    Effect.gen(function* () {
      const { engine, runtime, asked, owned, released, userHome } = yield* missingClaude(INSTALLS);
      expect(engine.view.install).toEqual({ state: "absent" });
      const installing = yield* engine.installEngine().pipe(Effect.forkScoped);
      yield* Fiber.join(installing);
      expect(asked).toEqual(["https://claude.ai/install.sh"]);
      expect(engine.view.install).toEqual({ state: "installed", version: "2.1.400" });
      // Where its installer put it, so its own update command updates it.
      expect((yield* runtime.installation("claude")).program).toEqual({
        by: "person",
        path: join(userHome, ".local", "bin", "claude"),
        version: "2.1.400",
        update: ["update"],
      });
      expect(owned).toHaveLength(1);
      expect(released).toEqual(owned);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "on Windows, Install runs Anthropic's PowerShell installer in powershell.exe, then finds claude.exe at its place, which its own command updates",
  () =>
    Effect.gen(function* () {
      // A stand-in for powershell.exe that runs the script on its stdin.
      const { engine, runtime, asked, userHome } = yield* missingClaude(
        INSTALLS.replaceAll(".local/bin/claude", ".local/bin/claude.exe"),
        {
          platform: "win32-x64",
          pathName: "Path",
          programs: { "powershell.exe": "exec /bin/bash" },
        },
      );
      yield* Fiber.join(yield* engine.installEngine().pipe(Effect.forkScoped));
      expect(asked).toEqual(["https://claude.ai/install.ps1"]);
      expect(engine.view.install).toEqual({ state: "installed", version: "2.1.400" });
      expect((yield* runtime.installation("claude")).program).toEqual({
        by: "person",
        path: join(userHome, ".local", "bin", "claude.exe"),
        version: "2.1.400",
        update: ["update"],
      });
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "on Windows with no PowerShell, Install says the installer needs it and fetches nothing",
  () =>
    Effect.gen(function* () {
      const { engine, asked } = yield* missingClaude(INSTALLS, {
        platform: "win32-x64",
        pathName: "Path",
      });
      yield* Fiber.join(yield* engine.installEngine().pipe(Effect.forkScoped));
      expect(engine.view.install).toMatchObject({
        state: "failed",
        problem: { message: "Claude's installer needs PowerShell, which isn't on this computer" },
      });
      expect(asked).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "while one runs, a second press starts nothing; Cancel ends its group and leaves it not on this computer",
  () =>
    Effect.gen(function* () {
      const { engine, until, asked, owned, released } = yield* missingClaude(
        'echo "Downloading"\nsleep 30 &\nwait',
      );
      const first = yield* engine.installEngine().pipe(Effect.forkScoped);
      yield* until(
        (view) => view.install.state === "installing" && view.install.line === "Downloading",
      );
      const second = yield* engine.installEngine().pipe(Effect.forkScoped);
      yield* engine.cancelInstall();
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      expect(asked).toHaveLength(1);
      expect(owned).toHaveLength(1);
      // Its group ended with the Cancel: Matter's record of it is let go.
      expect(released).toEqual(owned);
      expect(engine.view.install).toEqual({ state: "absent" });
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "a failing installer shows its last line, with nothing like a token, and the command to run by hand",
  () =>
    Effect.gen(function* () {
      const { engine } = yield* missingClaude(
        [
          'echo "Error: the key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 was refused" >&2',
          "exit 1",
        ].join("\n"),
      );
      yield* engine.installEngine();
      const { install, get } = engine.view;
      expect(install).toMatchObject({
        state: "failed",
        problem: { message: "Error: the key … was refused" },
      });
      expect(JSON.stringify(engine.view)).not.toContain("sk-ant");
      expect(get).toEqual({
        by: "installer",
        command: "curl -fsSL https://claude.ai/install.sh | bash",
      });
    }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "an installer that ends well but leaves no program says Matter didn't find it",
  () =>
    Effect.gen(function* () {
      const { engine } = yield* missingClaude('echo "Done"');
      yield* engine.installEngine();
      expect(engine.view.install).toMatchObject({
        state: "failed",
        problem: { message: "Claude's installer finished, but Matter didn't find claude" },
      });
    }).pipe(Effect.scoped),
);

it("an installer's lines read as it printed them, but curl's progress bar, which reads as words", () => {
  // As the two installers printed them on the Studio (2026-11-15), each a last line in turn.
  const lines = {
    "Setting up Claude Code...": "Setting up Claude Code...",
    "Installing Claude Code native build latest...":
      "Installing Claude Code native build latest...",
    "✅ Installation complete!": "✅ Installation complete!",
    "Installing opencode version: 2.3.0": "Installing opencode version: 2.3.0",
    "#=#=#": "Downloading",
    "##O=#  #": "Downloading",
    "### 4.2%": "Downloading 4.2%",
    "################### 26.6%": "Downloading 26.6%",
    "######################################################################## 100.0%":
      "Downloading 100.0%",
    "For more information visit …": "For more information visit …",
  };
  expect(Object.fromEntries(Object.keys(lines).map((line) => [line, installerLine(line)]))).toEqual(
    lines,
  );
});

it.effect("an offline installer names the vendor host and asks to check the connection", () =>
  Effect.gen(function* () {
    const problem = yield* Effect.flip(
      runInstaller({
        title: "Claude",
        url: "https://claude.ai/install.sh",
        fetch: async () => {
          throw new TypeError("fetch failed");
        },
        shell: bashShell("/bin/bash"),
        launch: { env: {}, owned: () => {}, released: () => {} },
        line: () => {},
      }),
    );
    expect(problem.message).toBe(
      "Couldn't reach claude.ai. Check your connection, then Try again.",
    );
  }).pipe(Effect.scoped),
);

it.effect.runIf(posix)(
  "a missing Antigravity's Install runs Google's installer, then finds agy where it puts it by its greeting, with no restart",
  () =>
    Effect.gen(function* () {
      // What Google's installer leaves: `agy` in ~/.local/bin, which answers
      // the protocol's greeting with its version, as `agy acp` does.
      const greeting = JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { protocolVersion: 1, agentInfo: { name: "agy", version: "1.5.20" } },
      });
      const body = [
        'mkdir -p "$HOME/.local/bin"',
        `cat > "$HOME/.local/bin/agy" <<'AGY'\n#!/bin/sh\nread line\necho '${greeting}'\nAGY`,
        'chmod +x "$HOME/.local/bin/agy"',
      ].join("\n");
      const made = yield* computer({
        fetch: async () => new Response(`#!/bin/bash\n${body}\n`),
      });
      const installation = yield* made.runtime.installation("antigravity");
      expect(installation.get).toEqual({
        by: "installer",
        command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      });
      const views: EngineView[] = [];
      const engine = yield* makeEngine({
        engine: "antigravity",
        shown: installation.shown,
        get: installation.get,
        ...(installation.install ? { install: installation.install } : {}),
        identity: Effect.succeed({ signedIn: false }),
        changed: () => void views.push(engine.view),
        reconnect: Effect.void,
        log: () => {},
      });
      yield* engine.installEngine();
      expect(made.asked).toEqual(["https://antigravity.google/cli/install.sh"]);
      expect(views.map((view) => view.install.state)).toContain("installing");
      expect(engine.view.install).toEqual({ state: "installed", version: "1.5.20" });
      // No update of Matter's: agy updates itself.
      expect((yield* made.runtime.installation("antigravity")).program).toEqual({
        by: "person",
        path: join(made.userHome, ".local", "bin", "agy"),
        version: "1.5.20",
      });
    }).pipe(Effect.scoped),
);

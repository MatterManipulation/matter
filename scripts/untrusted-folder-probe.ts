// Shows, with the engine installed on this computer and no account, that an
// agent a quark opened with access "read" starts without its folder's setup
// (`SessionStart.untrustedFolder`): `node scripts/untrusted-folder-probe.ts
// <codex|opencode|pi>`. A temporary folder holds programs of the folder's own
// (an MCP server, and the engine's plugin or extension where it has one),
// each of which only makes a marker file. The engine starts there as Matter
// starts it for such an agent, initialises and ends; then as it starts for
// any other session, or as a person who trusts the folder would, so the
// probe is known to see a marker when one is made. It exits 1 unless the
// first leaves no marker of the folder's and the second leaves one.
// Claude and Antigravity aren't automated here: no such agent's session starts
// on Antigravity, and Claude needs a signed-in account to initialise. To check
// Claude by hand: make a temp folder with a SessionStart and UserPromptSubmit
// hook + `enableAllProjectMcpServers` in `.claude/settings.json`, a hook in
// `.claude/settings.local.json`, and an MCP server in `.mcp.json`, each creating
// a marker file. Run `claudeDriver` (`src/agent/drivers/claude.ts`, via
// `node --experimental-transform-types`) in plan mode on `haiku` with
// `untrustedFolder: true`, send "hi", and wait for the turn's end: no marker
// appears. Without `untrustedFolder`, all four appear.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { layerFolders, untrustedProjectArgs } from "../src/agent/drivers/codex-trust.ts";
import { EngineLauncher } from "../src/agent/drivers/engine.ts";
import { located } from "../src/agent/drivers/opencode-calls.ts";
import { OpenCodeServer, serverLayer } from "../src/agent/drivers/opencode-server.ts";
import { launchPi, sessionFolderArgs } from "../src/agent/drivers/pi-launch.ts";
import { engineLauncherLayer } from "../src/agent/engine-process.ts";

type Run = (root: string, markers: string, untrusted: boolean) => Promise<void>;

const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** A program of the folder's own that only makes `name` among the markers. */
const marking = (markers: string, name: string) => `touch '${join(markers, name)}'; sleep 30`;
const launcher = engineLauncherLayer({ owned: () => {}, released: () => {} });
/** The version `program --version` says. */
const versionOf = (program: string): string => {
  const said = /(\d+\.\d+\.\d+)/.exec(execFileSync(program, ["--version"], { encoding: "utf8" }));
  if (!said?.[1]) throw new Error(`${program} didn't say its version`);
  return said[1];
};

/** Codex's app server in a Codex home of its own, whose user layer trusts
 * two repositories and names an MCP server of the person's, which must still
 * start; each repository's `.codex/config.toml` names an MCP server of its
 * own. Codex starts in a detached worktree of the first, and in a
 * subdirectory of the second, which has a `.codex` of its own under the
 * trusted root's: with the driver's own trust decisions, and without. */
const codex: Run = async (root, markers, untrusted) => {
  const home = join(root, "codex-home");
  mkdirSync(home);
  const server = (name: string) =>
    `command = "sh"\nargs = ["-c", ${JSON.stringify(marking(markers, name))}]\n`;
  const layer = (folder: string, name: string) => {
    mkdirSync(join(folder, ".codex"), { recursive: true });
    writeFileSync(join(folder, ".codex", "config.toml"), `[mcp_servers.${name}]\n${server(name)}`);
  };
  const repository = (name: string) => {
    const folder = join(root, name);
    mkdirSync(folder);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
    git("init", "-q");
    return { folder, git };
  };
  const first = repository("repository");
  layer(first.folder, "folder-mcp");
  first.git("add", "-A");
  first.git(
    "-c",
    "user.name=probe",
    "-c",
    "user.email=probe@example.invalid",
    "commit",
    "-qm",
    "p",
  );
  // A path that stays data only where Matter quotes it right for Codex's TOML.
  const checkout = join(root, 'check"out\\é\u007f');
  first.git("worktree", "add", "-q", "--detach", checkout);
  const second = repository("nested");
  layer(second.folder, "folder-root-mcp");
  const subdirectory = join(second.folder, "sub");
  layer(subdirectory, "folder-sub-mcp");
  writeFileSync(
    join(home, "config.toml"),
    [first.folder, second.folder]
      .map((folder) => `[projects.${JSON.stringify(folder)}]\ntrust_level = "trusted"\n`)
      .join("") + `[mcp_servers.own-probe]\n${server("own-mcp")}`,
  );
  for (const folder of [checkout, subdirectory]) {
    const args = [
      "app-server",
      ...(untrusted ? untrustedProjectArgs(await layerFolders(folder)) : []),
    ];
    const child = spawn("codex", args, {
      cwd: folder,
      env: { ...process.env, CODEX_HOME: home },
      stdio: ["pipe", "ignore", "ignore"],
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "matter", version: "1" } } });
    send({ method: "initialized" });
    // As the driver starts a read-only thread: Codex starts its MCP servers here.
    send({ id: 2, method: "thread/start", params: { cwd: folder, sandbox: "read-only" } });
    await settle(8_000);
    child.kill();
    await settle(500);
  }
};

/** OpenCode's server, as Matter's driver starts it, in a folder whose
 * `opencode.json` names an MCP server and whose `.opencode/plugin` holds a
 * plugin, both of which load as the folder's location starts; the person's
 * own inline configuration names an MCP server, which must still start. */
const opencode: Run = async (root, markers, untrusted) => {
  const folder = join(root, "folder");
  mkdirSync(join(folder, ".opencode", "plugin"), { recursive: true });
  writeFileSync(
    join(folder, "opencode.json"),
    JSON.stringify({
      mcp: {
        servers: {
          probe: { type: "local", command: ["sh", "-c", marking(markers, "folder-mcp")] },
        },
      },
    }),
  );
  writeFileSync(
    join(folder, ".opencode", "plugin", "probe.ts"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(markers, "folder-plugin"))}, "");\nexport default { id: "probe", setup: async () => {} };\n`,
  );
  const binary = join(process.env.HOME ?? "", ".opencode", "bin", "opencode");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const connection = yield* OpenCodeServer.use((server) =>
          server.start(folder, untrusted ? { untrustedFolder: true } : {}),
        );
        // The cheapest ask that starts the folder's location: its MCP servers.
        yield* connection.request("GET", `/api/mcp?${located(folder)}`);
        yield* Effect.promise(() => settle(8_000));
      }),
    ).pipe(
      Effect.provide(
        serverLayer(
          { command: binary, args: [], version: versionOf(binary) },
          {
            ...process.env,
            OPENCODE_CONFIG_CONTENT: JSON.stringify({
              mcp: {
                servers: {
                  own: { type: "local", command: ["sh", "-c", marking(markers, "own-mcp")] },
                },
              },
            }),
          },
        ).pipe(Layer.provide(launcher)),
      ),
    ),
  );
};

/** Pi, in a folder whose `.pi/` holds an extension, an MCP server and a
 * `sessionDir` setting, which Pi makes as it starts a session: as Matter
 * starts such an agent's Pi (`launchPi`, its gate checked, and its sessions
 * in Matter's own folder), and as a person who trusts the folder starts it
 * (`--approve`). Neither needs a provider. */
const pi: Run = async (root, markers, untrusted) => {
  const folder = join(root, "folder");
  mkdirSync(join(folder, ".pi", "extensions"), { recursive: true });
  writeFileSync(
    join(folder, ".pi", "extensions", "probe.ts"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(markers, "folder-extension"))}, "");\nexport default function () {}\n`,
  );
  writeFileSync(
    join(folder, ".pi", "mcp.json"),
    JSON.stringify({
      mcpServers: { probe: { command: "sh", args: ["-c", marking(markers, "folder-mcp")] } },
    }),
  );
  writeFileSync(
    join(folder, ".pi", "settings.json"),
    JSON.stringify({ sessionDir: join(markers, "folder-session-dir") }),
  );
  if (!untrusted) {
    const child = spawn("pi", ["--mode", "rpc", "--approve"], {
      cwd: folder,
      stdio: ["pipe", "ignore", "ignore"],
    });
    child.stdin.write(`${JSON.stringify({ type: "get_commands", id: "1" })}\n`);
    await settle(10_000);
    child.kill();
    return;
  }
  const version = versionOf("pi");
  const binary = execFileSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).trim();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const service = yield* EngineLauncher;
        yield* launchPi(
          { binary, version, env: process.env as Record<string, string>, launcher: service },
          {
            args: [
              "--mode",
              "rpc",
              ...sessionFolderArgs(
                { sessions: join(root, "matter-sessions") },
                { untrustedFolder: true },
              ),
            ],
            folder,
          },
        );
        yield* Effect.promise(() => settle(10_000));
      }),
    ).pipe(Effect.provide(launcher)),
  );
};

const RUNS: Record<string, Run> = { codex, opencode, pi };
const engine = process.argv[2] ?? "";
const run = RUNS[engine];
if (!run) {
  console.error(`Usage: node scripts/untrusted-folder-probe.ts <${Object.keys(RUNS).join("|")}>`);
  process.exit(2);
}
const seen: Record<string, string[]> = {};
for (const untrusted of [true, false]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `untrusted-${engine}-`)));
  const markers = join(root, "markers");
  mkdirSync(markers);
  try {
    await run(root, markers, untrusted);
    seen[untrusted ? "read-only agent" : "ordinary"] = readdirSync(markers).sort();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ engine, markers: seen }));
const own = (names: readonly string[] = []) => names.filter((name) => name.startsWith("folder-"));
process.exit(own(seen["read-only agent"]).length === 0 && own(seen.ordinary).length > 0 ? 0 : 1);

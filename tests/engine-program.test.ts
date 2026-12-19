import { chmod, mkdir, readFile, rename, symlink, utimes, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import {
  findProgram,
  makeVersions,
  olderNotice,
  ownUpdate,
  programView,
  readVersion,
} from "../src/agent/engine-program.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { tempFolder } from "./temp-folder.ts";

const posix = process.platform !== "win32";

/** An executable shell script at `path`. */
async function script(path: string, body: string) {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

const run = <A>(effect: Effect.Effect<A, never, ProcessLedger>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );

test.runIf(posix)(
  "the person's own program is the first on their PATH, never Matter's home, never a relative folder",
  async () => {
    const root = await tempFolder("engine-program");
    const matterHome = join(root, "matter");
    const theirs = await script(join(root, "tools", "codex"), "");
    await script(join(matterHome, "bin", "codex"), "");
    await script(join(root, "codex"), "");
    const look = (path: string) =>
      findProgram({ command: "codex", path, matterHome, home: join(root, "home") });
    // Matter's own folder first on the PATH, as Matter puts it, is passed over.
    expect(look([join(matterHome, "bin"), join(root, "tools")].join(delimiter))).toBe(theirs);
    expect(look([join(matterHome, "bin"), ".", ""].join(delimiter))).toBeUndefined();
  },
);

test.runIf(posix)(
  "a program whose real file is in Matter's home is never the person's, however a folder or a link reaches it",
  async () => {
    const root = await tempFolder("engine-program");
    const matterHome = join(root, "matter");
    await script(join(matterHome, "bin", "codex"), "");
    // A folder on the PATH that is Matter's own bin under another name.
    await symlink(join(matterHome, "bin"), join(root, "alias"));
    // A link in the person's tools to Matter's program.
    await mkdir(join(root, "tools"));
    await symlink(join(matterHome, "bin", "codex"), join(root, "tools", "codex"));
    // The installer's place, linked to Matter's program too.
    await mkdir(join(root, "home", ".local", "bin"), { recursive: true });
    await symlink(join(matterHome, "bin", "codex"), join(root, "home", ".local", "bin", "codex"));
    const look = (path: string) =>
      findProgram({
        command: "codex",
        path,
        matterHome,
        home: join(root, "home"),
        installed: ".local/bin/codex",
      });
    expect(look([join(root, "alias"), join(root, "tools")].join(delimiter))).toBeUndefined();
    // Past them, the person's own is still found, by the path their PATH names.
    const theirs = await script(join(root, "later", "codex"), "");
    await mkdir(join(root, "named"));
    await symlink(theirs, join(root, "named", "codex"));
    expect(look([join(root, "alias"), join(root, "named")].join(delimiter))).toBe(
      join(root, "named", "codex"),
    );
  },
);

test.runIf(posix)("off the PATH, it is where the engine's own installer puts it", async () => {
  const root = await tempFolder("engine-program");
  const installed = await script(join(root, "home", ".opencode", "bin", "opencode"), "");
  const look = (path: string) =>
    findProgram({
      command: "opencode",
      path,
      matterHome: join(root, "matter"),
      home: join(root, "home"),
      installed: ".opencode/bin/opencode",
    });
  expect(look("/nowhere")).toBe(installed);
  const onPath = await script(join(root, "bin", "opencode"), "");
  expect(look(join(root, "bin"))).toBe(onPath);
});

test.runIf(posix)("its version is what --version says", async () => {
  const root = await tempFolder("engine-program");
  const claude = await script(join(root, "claude"), 'echo "2.1.331 (Claude Code)"');
  const codex = await script(join(root, "codex"), 'echo "codex-cli 0.170.0"');
  const opencode = await script(join(root, "opencode"), 'echo "opencode v2.3.0"');
  const shim = await script(
    join(root, "shim"),
    'echo "listening on 127.0.0.1"\necho "codex-cli 0.170.0"',
  );
  expect(await run(readVersion(claude, {}))).toEqual({ version: "2.1.331" });
  expect(await run(readVersion(codex, {}))).toEqual({ version: "0.170.0" });
  expect(await run(readVersion(opencode, {}))).toEqual({ version: "2.3.0" });
  // A whole token: an address before the version holds none.
  expect(await run(readVersion(shim, {}))).toEqual({ version: "0.170.0" });
});

test.runIf(posix)("a --version that hangs or floods is cut", async () => {
  const root = await tempFolder("engine-program");
  const hangs = await script(join(root, "hangs"), "echo starting\nexec sleep 60");
  const floods = await script(join(root, "floods"), "exec yes 1.2.3");
  expect(await run(readVersion(hangs, {}, 200))).toEqual({ line: "starting" });
  expect(await run(readVersion(floods, {}))).toEqual({ line: "It printed too much for a version" });
});

test.runIf(posix)("a version is read once per file, and again when the file changes", async () => {
  const root = await tempFolder("engine-program");
  const asked = join(root, "asked");
  const program = join(root, "claude");
  const at = (version: string) =>
    script(program, `echo once >> "${asked}"\necho "${version} (Claude Code)"`);
  const versionOf = makeVersions((path) =>
    readVersion(path, {}).pipe(
      Effect.provideService(
        ProcessLedger,
        ledgerOf(() => () => {}),
      ),
    ),
  );
  await at("2.1.319");
  expect(await Effect.runPromise(versionOf(program))).toEqual({ version: "2.1.319" });
  expect(await Effect.runPromise(versionOf(program))).toEqual({ version: "2.1.319" });
  expect((await readFile(asked, "utf8")).split("\n").filter(Boolean)).toHaveLength(1);
  // An update writes another file in its place.
  await at("2.1.331  ");
  expect(await Effect.runPromise(versionOf(program))).toEqual({ version: "2.1.331" });
  expect((await readFile(asked, "utf8")).split("\n").filter(Boolean)).toHaveLength(2);
});

test.runIf(posix)(
  "a link pointed at another file is read again, even one of the same size and time",
  async () => {
    const root = await tempFolder("engine-program");
    // Two programs of one size and one modified time.
    const at = async (name: string, version: string) => {
      const file = await script(join(root, name), `echo "${version}"`);
      await utimes(file, 1_700_000_000, 1_700_000_000);
      return file;
    };
    const first = await at("first", "2.1.319");
    const second = await at("second", "2.1.331");
    const link = join(root, "claude");
    await symlink(first, link);
    const versionOf = makeVersions((path) =>
      readVersion(path, {}).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    expect(await Effect.runPromise(versionOf(link))).toEqual({ version: "2.1.319" });
    // Pointed at the other file, as a version manager or an update does.
    await symlink(second, join(root, "next"));
    await rename(join(root, "next"), link);
    expect(await Effect.runPromise(versionOf(link))).toEqual({ version: "2.1.331" });
  },
);

test.runIf(posix)(
  "two engines whose links lead to one program that answers by the name it was run as each say their own version",
  async () => {
    const root = await tempFolder("engine-program");
    // As a version manager's one shim behind every command's link.
    const shim = await script(
      join(root, "shim"),
      'case "$(basename "$0")" in claude) echo "2.1.331 (Claude Code)";; *) echo "codex-cli 0.170.0";; esac',
    );
    const claude = join(root, "claude");
    const codex = join(root, "codex");
    await symlink(shim, claude);
    await symlink(shim, codex);
    const versionOf = makeVersions((path) =>
      readVersion(path, {}).pipe(
        Effect.provideService(
          ProcessLedger,
          ledgerOf(() => () => {}),
        ),
      ),
    );
    expect(await Effect.runPromise(versionOf(claude))).toEqual({ version: "2.1.331" });
    expect(await Effect.runPromise(versionOf(codex))).toEqual({ version: "0.170.0" });
  },
);

test("Pi's too-old and untried-older messages agree without contradicting each other", () => {
  const path = "/usr/local/bin/pi";
  // Below PI_OLDEST (1.1.0): refused rather than run with an untried-version info note.
  const tooOld = { by: "person", path, version: "1.0.4" } as const;
  expect(olderNotice("pi", tooOld)).toBeUndefined();
  expect(programView("pi", tooOld, { unread: false })).toEqual({
    by: "person",
    version: "1.0.4",
    path,
    older: {
      line: "Pi 1.0.4 is older than 1.1.0, the oldest Matter runs",
      tooOld: true,
    },
  });
  // At or above PI_OLDEST and below PI_VERSION (1.5.0): runs with the untried-version advisory only.
  const untried = { by: "person", path, version: "1.2.0" } as const;
  expect(olderNotice("pi", untried)).toBe(
    "Pi 1.2.0 is older than this Matter was tried with (1.5.0)",
  );
  expect(programView("pi", untried, { unread: false })).toEqual({
    by: "person",
    version: "1.2.0",
    path,
    older: {
      line: "Pi 1.2.0 is older than this Matter was tried with (1.5.0)",
    },
  });

  // Antigravity shares the same oldest floor (1.5.0) and untried advisory (1.5.0..1.5.24).
  const agyPath = "/usr/local/bin/agy";
  const agyTooOld = { by: "person", path: agyPath, version: "1.4.9" } as const;
  expect(olderNotice("antigravity", agyTooOld)).toBeUndefined();
  expect(programView("antigravity", agyTooOld, { unread: false })).toEqual({
    by: "person",
    version: "1.4.9",
    path: agyPath,
    older: {
      line: "Antigravity 1.4.9 is older than 1.5.0, the oldest Matter runs",
      tooOld: true,
    },
  });
  const agyUntried = { by: "person", path: agyPath, version: "1.5.0" } as const;
  expect(olderNotice("antigravity", agyUntried)).toBe(
    "Antigravity 1.5.0 is older than this Matter was tried with (1.5.24)",
  );
  expect(programView("antigravity", agyUntried, { unread: false })).toEqual({
    by: "person",
    version: "1.5.0",
    path: agyPath,
    older: {
      line: "Antigravity 1.5.0 is older than this Matter was tried with (1.5.24)",
    },
  });
});

test.runIf(posix)(
  "the native update command follows a link to the installer's file and ignores a copy elsewhere",
  async () => {
    const home = await tempFolder("engine-program");
    // Claude's installer puts a link in ~/.local/bin to the version it installed.
    const version = await script(join(home, ".local/share/claude/versions/2.1.0"), "echo 2.1.0");
    await mkdir(join(home, ".local/bin"), { recursive: true });
    await symlink(version, join(home, ".local/bin/claude"));
    // Another link to the same file, on the PATH.
    await mkdir(join(home, "bin"));
    await symlink(join(home, ".local/bin/claude"), join(home, "bin/claude"));
    const elsewhere = await script(join(home, "npm/bin/claude"), "echo 2.1.0");
    const codex = await script(join(home, ".local/bin/codex"), "echo 0.150.0");
    const pi = await script(join(home, ".local/bin/pi"), "echo 1.0.0");
    const update = (engine: "claude" | "codex" | "pi", found: string) =>
      Effect.runPromise(ownUpdate(engine, found, home, false, () => undefined));
    for (const path of [join(home, ".local/bin/claude"), join(home, "bin/claude")])
      expect(await update("claude", path)).toEqual({ by: "native", path, args: ["update"] });
    expect(await update("claude", elsewhere)).toBeUndefined();
    // Codex's file at Claude's place is not Codex's.
    expect(await update("codex", codex)).toEqual({ by: "native", path: codex, args: ["update"] });
    expect(await update("claude", codex)).toBeUndefined();
    expect(await update("pi", pi)).toBeUndefined();
  },
);

test.runIf(posix)(
  "npm updates the global prefix owning the link, even where a native install would sit",
  async () => {
    const home = await tempFolder("engine-program");
    const prefix = join(home, ".local");
    const npm = await script(join(home, "other/bin/npm"), "");
    const pkg = join(prefix, "lib/node_modules/@openai/codex");
    const target = await script(join(pkg, "bin/codex.js"), "");
    const executable = join(prefix, "bin/codex");
    await mkdir(join(prefix, "bin"));
    await symlink(target, executable);
    const read = (path = executable) =>
      Effect.runPromise(
        ownUpdate("codex", path, home, false, (name) => (name === "npm" ? npm : undefined)),
      );
    expect(await read()).toBeUndefined();
    const declare = (name: string, codex: string) =>
      writeFile(
        join(pkg, "package.json"),
        JSON.stringify({ name, bin: { codex }, version: "0.171.0" }),
      );
    await declare("@openai/codex", "bin/other.js");
    expect(await read()).toBeUndefined();
    await declare("local-copy", "bin/codex.js");
    expect(await read()).toBeUndefined();
    await declare("@openai/codex", "bin/codex.js");
    expect(await read()).toEqual({
      by: "npm",
      path: npm,
      args: [
        "install",
        "--global",
        "--prefix",
        prefix,
        "--registry=https://registry.npmjs.org/",
        "--@openai:registry=https://registry.npmjs.org/",
        "@openai/codex",
      ],
    });
    const alias = join(home, "other/bin/codex");
    await symlink(target, alias);
    expect(await read(alias)).toBeUndefined();
  },
);

test.runIf(posix)(
  "Homebrew requires the official receipt and the brew from the executable's prefix",
  async () => {
    const home = await tempFolder("engine-program");
    const brew = await script(join(home, "bin/brew"), "");
    const other = await script(join(home, "other/bin/brew"), "");
    for (const [engine, name, command, folder, tap, kind] of [
      ["codex", "codex", "codex", "Caskroom", "homebrew/cask", "--cask"],
      ["pi", "pi-coding-agent", "pi", "Cellar", "homebrew/core", "--formula"],
    ] as const) {
      const root = join(home, folder, name);
      const file = await script(join(root, "1.2.3/bin", command), "");
      const link = join(home, "bin", command);
      await symlink(file, link);
      const read = (manager: string) =>
        Effect.runPromise(
          ownUpdate(engine, link, home, false, (name) => (name === "brew" ? manager : undefined)),
        );
      const metadata = join(root, folder === "Cellar" ? "1.2.3" : ".metadata");
      await mkdir(metadata, { recursive: true });
      const receipt = (source: string) =>
        writeFile(
          join(metadata, "INSTALL_RECEIPT.json"),
          JSON.stringify({ source: { tap: source } }),
        );
      await receipt("elsewhere/tap");
      expect(await read(brew)).toBeUndefined();
      await receipt(tap);
      expect(await read(other)).toBeUndefined();
      expect(await read(brew)).toEqual({ by: "brew", path: brew, args: ["upgrade", kind, name] });
    }
  },
);

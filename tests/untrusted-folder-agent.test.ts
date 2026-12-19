import { randomUUID } from "node:crypto";
import { chmod, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { agentOn } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

/** A stand-in for the person's own Codex: it says its version, and every
 * other start of it writes its folder and arguments to `log`, then ends. */
async function standInCodex(bin: string, log: string) {
  const program = join(bin, "codex");
  await writeFile(
    program,
    [
      "#!/bin/sh",
      'if [ "$1" = "--version" ]; then echo "codex-cli 0.167.0"; exit 0; fi',
      `printf '%s\\n' "$PWD" "$@" > "${log}/$$.start"`,
      "exit 1",
    ].join("\n"),
  );
  await chmod(program, 0o755);
}

/** Matter's agent as main runs it: the real agent process, built, in `home`,
 * whose engines are the stand-ins in `bin` alone. */
async function realAgent(home: string, bin: string) {
  const folder = resolve("artifacts", `untrusted-folder-${randomUUID()}`);
  onTestFinished(() =>
    Effect.runPromise(
      removeTree(folder).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );
  await build({
    entryPoints: [resolve("src/agent/agent-process.ts")],
    outfile: join(folder, "agent-process.mjs"),
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    // The stand-in's public release check stays off the network too.
    banner: {
      js: 'globalThis.fetch = async () => Response.json({ name: "@openai/codex", version: "0.167.0" });',
    },
  });
  const { PATH, HOME } = process.env;
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = home;
  onTestFinished(() => {
    for (const [name, value] of Object.entries({ PATH, HOME }))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  const agent = await agentOn({ home, entry: join(folder, "agent-process.mjs") });
  onTestFinished(() => agent.close());
  return agent;
}

/** `folder` and every folder above it, up to the root of its file system. */
const upFrom = (folder: string): string[] =>
  dirname(folder) === folder ? [folder] : [folder, ...upFrom(dirname(folder))];

/** Each start of the stand-in in `folder`: its arguments. */
async function startsIn(log: string, folder: string) {
  const starts = await Promise.all(
    (await readdir(log)).map(async (name) =>
      (await readFile(join(log, name), "utf8")).split("\n").slice(0, -1),
    ),
  );
  return starts.filter(([cwd]) => cwd === folder).map(([, ...args]) => args);
}

test.skipIf(process.platform === "win32")(
  "an agent a quark opens with access read reaches its engine's start as one that runs nothing its folder brings, and one opened otherwise doesn't",
  async () => {
    const home = await tempFolder("untrusted-home");
    const bin = await tempFolder("untrusted-bin");
    const log = await tempFolder("untrusted-log");
    const checkout = await tempFolder("untrusted-checkout");
    const own = await tempFolder("untrusted-own");
    await standInCodex(bin, log);
    const agent = await realAgent(home, bin);
    // An agent with no mode of its own starts once the person chose how agents work.
    await agent.request({ type: "set-access", access: "asks" });
    const quark = { id: "code", title: "Code" };
    const open = async (key: string, folder: string, access?: "read") => {
      const owner = { installation: "inst-a", key, quark };
      await agent.quarkAgent(owner, {
        op: "get",
        descriptor: { name: key, engine: "codex", folder, ...(access ? { access } : {}) },
        token: "token-a",
      });
      await agent
        .quarkAgent(owner, {
          op: "send",
          message: { id: `${key}-m1`, text: "Go", from: { kind: "person" } },
        })
        .catch(() => {});
    };
    await open("reviewer", checkout, "read");
    await open("builder", own);
    await expect.poll(() => startsIn(log, checkout), { timeout: 30_000 }).not.toEqual([]);
    await expect.poll(() => startsIn(log, own), { timeout: 30_000 }).not.toEqual([]);
    // Codex's own untrusted decision for that folder and every one above it,
    // whatever the person trusted (`untrustedProjectArgs`); the other starts as always.
    for (const args of await startsIn(log, checkout))
      expect(args).toEqual([
        "app-server",
        "-c",
        `projects={${upFrom(checkout)
          .map((folder) => `${JSON.stringify(folder)}={trust_level="untrusted"}`)
          .join(",")}}`,
      ]);
    for (const args of await startsIn(log, own)) expect(args).toEqual(["app-server"]);
  },
  90_000,
);

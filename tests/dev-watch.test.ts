import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vitest";
import { TEST_KIT } from "../scripts/kit-paths.mjs";
import { endpointToken, saveEndpoint } from "../src/home/mcp.ts";
import type { PersonTurns } from "../src/quark-host/person-turns.ts";
import { watchFolder } from "../src/sdk/build/watch.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { searchKeysLabel } from "../src/sdk/search-keys.ts";
import { testEndpoint } from "./endpoint-on.ts";
import { pidOf } from "./pids.ts";
import { prepareKitAt } from "./prepared-kit.ts";
import { tempFolder } from "./temp-folder.ts";

/** The inotify watches process `pid` holds, on Linux, which counts them
 * against a per-user limit; elsewhere none are counted. */
async function inotifyWatches(pid: number) {
  if (process.platform !== "linux") return 0;
  let watches = 0;
  for (const fd of await readdir(`/proc/${pid}/fdinfo`)) {
    const info = await readFile(`/proc/${pid}/fdinfo/${fd}`, "utf8").catch(() => "");
    watches += info.split("\n").filter((line) => line.startsWith("inotify wd:")).length;
  }
  return watches;
}

/** A folder with its sources and a package folder of many files, none of
 * them its own, as npm leaves one. */
async function quarkFolder(name: string) {
  const folder = await tempFolder(name);
  await mkdir(join(folder, "src"));
  await writeFile(join(folder, "src", "index.ts"), "export {};\n");
  const dependency = join(folder, "node_modules", "dependency");
  for (let directory = 0; directory < 10; directory++) {
    await mkdir(join(dependency, `${directory}`), { recursive: true });
    for (let file = 0; file < 50; file++)
      await writeFile(join(dependency, `${directory}`, `${file}.js`), "");
  }
  return { folder, dependency };
}

/** A quark folder watched with its packages left out, and what the watch has heard. */
async function watched(start = watchFolder) {
  const { folder, dependency } = await quarkFolder("watch");
  const before = await inotifyWatches(process.pid);
  const heard: string[] = [];
  const watch = start(
    folder,
    (name) => name !== "node_modules",
    (path) => heard.push(path),
  );
  onTestFinished(() => watch.close());
  /** Writes `path` until the watch hears it: a watch that starts as a
   * folder appears may miss a write made at once. */
  const heardWrite = (path: string) => {
    const from = heard.length;
    return vi.waitFor(async () => {
      await writeFile(path, `${Date.now()}`);
      expect(heard.slice(from)).toContain(path);
    });
  };
  const watches = async () => (await inotifyWatches(process.pid)) - before;
  return { folder, dependency, watch, heard, heardWrite, watches };
}

test("a folder's watch hears its own entries and the folders it watches whole, and costs nothing for the rest", async () => {
  const { folder, dependency, heard, heardWrite, watches } = await watched();
  expect(await watches()).toBeLessThan(20);
  // A package's file, then a source: once the source is heard, the package's
  // file would have been, in the order they changed.
  await writeFile(join(dependency, "0", "0.js"), "changed");
  await heardWrite(join(folder, "src", "index.ts"));
  expect(heard).not.toContain(join(dependency, "0", "0.js"));
  await heardWrite(join(folder, "package.json"));
  // A folder made after the watch started is watched whole too.
  await mkdir(join(folder, "ui", "views"), { recursive: true });
  await heardWrite(join(folder, "ui", "views", "index.tsx"));
});

test("a folder watched whole is heard for what changes in it, not for its own times, as Windows tells its parent of a read in it", async () => {
  const { folder, heard, heardWrite } = await watched();
  await heardWrite(join(folder, "package.json"));
  // Its own times change, as reading its files changes them on Windows.
  // Later, not earlier: macOS takes a time before its birth as its new birth.
  const later = new Date(Date.now() + 60_000);
  await utimes(join(folder, "src"), later, later);
  await heardWrite(join(folder, "src", "index.ts"));
  expect(heard).not.toContain(join(folder, "src"));
});

test("a folder watched whole that is removed and made again is watched again", async () => {
  const { folder, heard, heardWrite } = await watched();
  // First observe the parent watch: an immediate child removal can be missed.
  await heardWrite(join(folder, "package.json"));
  await rm(join(folder, "src"), { recursive: true });
  await vi.waitFor(() => expect(heard).toContain(join(folder, "src")), { timeout: 5_000 });
  await mkdir(join(folder, "src"));
  await heardWrite(join(folder, "src", "index.ts"));
});

test("a folder watched alone is heard while it is on the list, without its subfolders", async () => {
  const { folder, dependency, watch, heard, heardWrite } = await watched();
  const alone = join(dependency, "0");
  watch.alone([dependency, alone]);
  await heardWrite(join(alone, "0.js"));
  await writeFile(join(dependency, "1", "0.js"), "changed");
  await heardWrite(join(folder, "src", "index.ts"));
  expect(heard).not.toContain(join(dependency, "1", "0.js"));

  watch.alone([dependency]);
  await writeFile(join(alone, "1.js"), "changed");
  await heardWrite(join(folder, "src", "index.ts"));
  expect(heard).not.toContain(join(alone, "1.js"));
});

test("a folder watched alone that is removed and made again is watched again once listed", async () => {
  const { dependency, watch, heardWrite } = await watched();
  const alone = join(dependency, "0");
  watch.alone([alone]);
  await heardWrite(join(alone, "0.js"));
  // As a reinstall replaces a package's folder, then a build lists it again.
  await rm(alone, { recursive: true });
  await mkdir(alone);
  watch.alone([alone]);
  await heardWrite(join(alone, "0.js"));
});

test("with no birth time, a folder made again in the removed one's inode is watched again", async () => {
  // A filesystem with no birth time reports 0, and a folder made again at
  // once may take the removed one's inode: nothing tells the two apart.
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const inodes = new Map<string, bigint>();
  vi.doMock("node:fs", () => ({
    ...fs,
    statSync: (path: string, options: { bigint: true; throwIfNoEntry: false }) => {
      const stats = fs.statSync(path, options);
      if (!stats) return stats;
      const ino = inodes.get(path) ?? stats.ino;
      inodes.set(path, ino);
      return Object.assign(Object.create(Object.getPrototypeOf(stats)), stats, {
        ino,
        birthtimeMs: 0n,
        birthtimeNs: 0n,
      });
    },
  }));
  vi.resetModules();
  onTestFinished(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });
  const { watchFolder } = await import("../src/sdk/build/watch.ts");
  const { folder, dependency, watch, heardWrite } = await watched(watchFolder);
  const alone = join(dependency, "0");
  watch.alone([alone]);
  await heardWrite(join(alone, "0.js"));
  await rm(alone, { recursive: true });
  await mkdir(alone);
  watch.alone([alone]);
  await heardWrite(join(alone, "0.js"));
  // A folder watched whole, made again before its removal is heard.
  await rm(join(folder, "src"), { recursive: true });
  await mkdir(join(folder, "src"));
  await heardWrite(join(folder, "src", "index.ts"));
});

describe("matter-quark dev", () => {
  // A home no Matter runs on: each install says so, which the test counts. Its
  // kit is prepared before the test's own clock starts: about a minute on
  // Windows, whose virus scanner reads every file the kit unpacks.
  let home = "";
  let packages = "";
  beforeAll(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "matter-dev-home-")));
    packages = await prepareKitAt(home, TEST_KIT);
  });
  afterAll(() =>
    Effect.runPromise(
      removeTree(home).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    ),
  );

  test("matter-quark dev installs again on a change to the quark's own files, and watches none of its packages", async () => {
    const { folder } = await quarkFolder("dev");
    // A quark's folder: the command refuses one that holds none.
    await writeFile(join(folder, "quark.json"), "{}");
    const dev = spawn(
      process.execPath,
      [join(packages, "@matter/sdk/dist/matter-quark.mjs"), "dev", folder],
      {
        env: { ...process.env, HOME: await tempFolder("unrelated-home"), MATTER_HOME: undefined },
      },
    );
    onTestFinished(() => {
      dev.kill();
    });
    let output = "";
    dev.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const installs = () =>
      output.split("\n").filter((line) => line.startsWith("Matter isn't running")).length;
    // Its first install comes once it watches: longer to start while the whole suite runs.
    await vi.waitFor(() => expect(installs()).toBe(1), { timeout: 15_000 });
    expect(await inotifyWatches(pidOf(dev))).toBeLessThan(50);

    await writeFile(join(folder, "src", "index.ts"), "export const edited = true;\n");
    await vi.waitFor(() => expect(installs()).toBe(2));
    // A folder made after it started is watched too.
    await mkdir(join(folder, "ui"));
    await writeFile(join(folder, "ui", "index.tsx"), "export {};\n");
    await vi.waitFor(() => expect(installs()).toBe(3));
    await writeFile(join(folder, "ui", "index.tsx"), "export const edited = true;\n");
    await vi.waitFor(() => expect(installs()).toBe(4));
  });

  test("a change made while an install runs is installed again once that install ends", async () => {
    const { folder } = await quarkFolder("dev-held");
    await writeFile(join(folder, "quark.json"), "{}");
    // Matter's endpoint as dev reaches it, holding each install until the
    // test ends it: dev asks for the next only once one ends.
    const held: (() => void)[] = [];
    let ask = () => {};
    let asked = new Promise<void>((resolve) => {
      ask = resolve;
    });
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      if (request.method === "DELETE") return response.end();
      const message = JSON.parse(body) as { id?: unknown; method: string };
      if (message.method === "initialize") {
        response.setHeader("mcp-session-id", randomUUID());
        return response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
      }
      if (message.id === undefined) {
        response.statusCode = 202;
        return response.end();
      }
      const text = JSON.stringify({ title: "Held", version: "1.0.0", running: true });
      held.push(() =>
        response.end(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } }),
        ),
      );
      const told = ask;
      asked = new Promise<void>((resolve) => {
        ask = resolve;
      });
      told();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test endpoint");
    await Effect.runPromise(endpointToken(home));
    await Effect.runPromise(saveEndpoint(home, { url: `http://127.0.0.1:${address.port}/mcp` }));
    const first = asked;
    const dev = spawn(
      process.execPath,
      [join(packages, "@matter/sdk/dist/matter-quark.mjs"), "dev", folder],
      { env: { ...process.env, MATTER_HOME: home } },
    );
    onTestFinished(async () => {
      dev.kill();
      for (const end of held) end();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });
    let output = "";
    dev.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    /** Resolves once dev has said `words`. */
    const said = (words: string) =>
      new Promise<void>((resolve) => {
        const hear = () => {
          if (!output.includes(words)) return;
          dev.stdout.off("data", hear);
          resolve();
        };
        dev.stdout.on("data", hear);
        hear();
      });

    await first;
    const second = asked;
    await writeFile(join(folder, "src", "index.ts"), "export const edited = true;\n");
    await said("Changed while installing");
    expect(held).toHaveLength(1);
    held[0]?.();
    await said("Installed Held 1.0.0");
    await second;
    expect(held).toHaveLength(2);
  });

  test("matter-quark dev started before Matter answers waits for it, saying so, then installs", async () => {
    const { folder } = await quarkFolder("dev-waits");
    await writeFile(join(folder, "quark.json"), "{}");
    // A Matter ran on this home and recorded its address; nothing listens there yet.
    onTestFinished(() => rm(join(home, "mcp.json"), { force: true }));
    const free = createServer();
    await new Promise<void>((listening) => free.listen(0, "127.0.0.1", listening));
    const { port } = free.address() as AddressInfo;
    await new Promise((closed) => free.close(closed));
    await Effect.runPromise(endpointToken(home));
    await Effect.runPromise(saveEndpoint(home, { url: `http://127.0.0.1:${port}/mcp` }));
    const dev = spawn(
      process.execPath,
      [join(packages, "@matter/sdk/dist/matter-quark.mjs"), "dev", folder],
      { env: { ...process.env, HOME: await tempFolder("unrelated-home"), MATTER_HOME: home } },
    );
    onTestFinished(() => {
      dev.kill();
    });
    let output = "";
    dev.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    await vi.waitFor(() => expect(output).toContain(`Waiting for Matter on ${home} to start`), {
      timeout: 15_000,
    });
    // Matter starts: its endpoint takes the address it recorded.
    const asked: unknown[] = [];
    const endpoint = await testEndpoint(undefined, home, {
      matter: true,
      main: {
        installs: async (request) => {
          asked.push(request);
          return {
            ok: true,
            quark: {
              id: "dev",
              title: "Dev",
              version: "1.0.0",
              source: {},
              views: {},
              tools: [],
              running: true,
            },
          };
        },
      },
    });
    onTestFinished(() => endpoint.close());
    expect(endpoint.url).toBe(`http://127.0.0.1:${port}/mcp`);
    await vi.waitFor(() => expect(output).toContain("Installed Dev 1.0.0; it runs."), {
      timeout: 15_000,
    });
    expect(asked).toEqual([expect.objectContaining({ folder })]);
    expect(output).not.toContain("Matter didn't answer");
  });

  /** A dev run of `folder` with `flags` against a Matter on the test's home
   * whose installs each take the next of `answers` (a reply, or one made from
   * the call's turns with the person): the requests it was asked, each heard
   * as it comes, and what dev said, heard as it says it. */
  async function devAgainst(
    folder: string,
    flags: string[],
    answers: (unknown | ((turns?: PersonTurns) => Promise<unknown>))[],
  ) {
    onTestFinished(() => rm(join(home, "mcp.json"), { force: true }));
    const requests: unknown[] = [];
    const waiting: ((request: unknown) => void)[] = [];
    const endpoint = await testEndpoint(undefined, home, {
      matter: true,
      main: {
        installs: async (request, _signal, turns) => {
          requests.push(request);
          waiting.shift()?.(request);
          const next = answers.shift() ?? installed;
          return typeof next === "function" ? next(turns) : next;
        },
      },
    });
    onTestFinished(() => endpoint.close());
    const dev = spawn(
      process.execPath,
      [join(packages, "@matter/sdk/dist/matter-quark.mjs"), "dev", folder, ...flags],
      { env: { ...process.env, HOME: await tempFolder("unrelated-home"), MATTER_HOME: home } },
    );
    onTestFinished(() => {
      dev.kill();
    });
    let output = "";
    dev.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    let heard = 0;
    return {
      /** The next install request dev makes. */
      request: () =>
        heard < requests.length
          ? Promise.resolve(requests[heard++])
          : new Promise<unknown>((resolve) => {
              heard++;
              waiting.push(resolve);
            }),
      /** Resolves once dev has said `words`, with all it said. */
      said: (words: string) =>
        new Promise<string>((resolve) => {
          const hear = () => {
            if (!output.includes(words)) return;
            dev.stdout.off("data", hear);
            resolve(output);
          };
          dev.stdout.on("data", hear);
          hear();
        }),
    };
  }
  const installed = {
    ok: true,
    quark: {
      id: "dev",
      title: "Dev",
      version: "1.0.0",
      source: {},
      views: {},
      tools: [],
      running: true,
    },
  };
  const edit = (folder: string, text: string) =>
    writeFile(join(folder, "src", "index.ts"), `export const edited = ${JSON.stringify(text)};\n`);
  /** An install Matter puts to the person, as it does before building: the
   * call asks, they answer `decision` once the test calls `decide`, and the
   * install then ends with `reply`. */
  function putToPerson(decision: Exclude<Parameters<PersonTurns>[0], "asking">, reply: unknown) {
    const { promise, resolve } = Promise.withResolvers<void>();
    return {
      decide: () => resolve(),
      answer: async (turns?: PersonTurns) => {
        turns?.("asking");
        await promise;
        turns?.(decision);
        return reply;
      },
    };
  }

  test("dev --replace asks to replace at the run's first install, until Matter has put it to the person; an install refused before asking keeps it", async () => {
    const { folder } = await quarkFolder("dev-replace");
    await writeFile(join(folder, "quark.json"), "{}");
    const run = await devAgainst(
      folder,
      ["--replace"],
      [
        { ok: false, code: "QUARK_MANIFEST_INVALID", message: "quark.json has no id" },
        installed,
        installed,
      ],
    );
    expect(await run.request()).toMatchObject({ folder, replace: true });
    await run.said("Not installed: quark.json has no id");
    // Refused before Matter asked anything: the next install still replaces.
    await edit(folder, "fixed");
    expect(await run.request()).toMatchObject({ folder, replace: true });
    await run.said("Installed Dev 1.0.0");
    // Installed from this folder now: each change updates it, asking nothing.
    await edit(folder, "changed");
    expect(await run.request()).not.toMatchObject({ replace: true });
  });

  test("dev --replace asks once: a person's no ends it for the run, and the failure after says the flag", async () => {
    const { folder } = await quarkFolder("dev-declined");
    await writeFile(join(folder, "quark.json"), "{}");
    const kept = {
      ok: false,
      code: "QUARK_DATA_KEPT",
      message: "A removed quark left data under the ID dev, which this quark would use",
      guidance:
        "To use it, install with replace: true, which Matter puts to the person. For a new quark, give it another ID.",
    };
    const person = putToPerson("cancelled", {
      ok: false,
      code: "DECLINED",
      message: "The person declined replacing Dev.",
    });
    const run = await devAgainst(folder, ["--replace"], [person.answer, kept]);
    expect(await run.request()).toMatchObject({ replace: true });
    await run.said("Matter asks you in its window; waiting.");
    person.decide();
    await run.said("Not installed: The person declined");
    await edit(folder, "again");
    expect(await run.request()).not.toMatchObject({ replace: true });
    const output = await run.said("which this quark would use");
    expect(output).toContain(
      "To install this folder in its place, run matter-quark dev --replace: Matter asks you in its window first.",
    );
  });

  test("dev --replace asks once: a yes whose build then fails spends it, and the rebuild asks nothing", async () => {
    const { folder } = await quarkFolder("dev-confirmed");
    await writeFile(join(folder, "quark.json"), "{}");
    const person = putToPerson("confirmed", {
      ok: false,
      code: "QUARK_BUILD_FAILED",
      message: "Dev doesn't build",
    });
    const run = await devAgainst(folder, ["--replace"], [person.answer]);
    expect(await run.request()).toMatchObject({ replace: true });
    await run.said("Matter asks you in its window; waiting.");
    person.decide();
    await run.said("Not installed: Dev doesn't build");
    await edit(folder, "fixed");
    expect(await run.request()).not.toMatchObject({ replace: true });
  });

  test("dev without --replace asks to replace nothing, and an ID taken by another source says the flag", async () => {
    const { folder } = await quarkFolder("dev-taken");
    await writeFile(join(folder, "quark.json"), "{}");
    const run = await devAgainst(
      folder,
      [],
      [{ ok: false, code: "QUARK_ID_TAKEN", message: "Dev is installed from another folder" }],
    );
    expect(await run.request()).not.toMatchObject({ replace: true });
    const output = await run.said("Not installed: Dev is installed from another folder");
    await run.said("matter-quark dev --replace");
    expect(output.split("\n").filter((line) => line.includes("--replace"))).toHaveLength(1);
  });

  test("dev says where a quark with a window opens at its first install in the run alone", async () => {
    const { folder } = await quarkFolder("dev-opens");
    await writeFile(
      join(folder, "quark.json"),
      JSON.stringify({ window: { width: 400, height: 300 } }),
    );
    const run = await devAgainst(folder, [], [installed, installed]);
    await run.request();
    const first = `Installed Dev 1.0.0; it runs. Open it from Matter's search: press ${searchKeysLabel(process.platform)} and type Dev.\n`;
    await run.said(first);
    await edit(folder, "changed");
    await run.request();
    const output = await vi.waitFor(async () => {
      const said = await run.said("Installed Dev 1.0.0");
      expect(said.split("Installed Dev 1.0.0")).toHaveLength(3);
      return said;
    });
    expect(output.split(first)).toHaveLength(2);
    expect(output).toContain("Installed Dev 1.0.0; it runs.\n");
  });

  test("dev says nothing of where a windowless quark opens", async () => {
    const { folder } = await quarkFolder("dev-windowless");
    await writeFile(join(folder, "quark.json"), "{}");
    const run = await devAgainst(folder, [], [installed]);
    await run.request();
    const output = await run.said("Installed Dev 1.0.0; it runs.\n");
    expect(output).not.toContain("Open it from");
  });

  /** `matter-quark` run with `args`, to its end: its exit code and what it said. */
  async function ran(args: string[]) {
    const run = spawn(process.execPath, [
      join(packages, "@matter/sdk/dist/matter-quark.mjs"),
      ...args,
    ]);
    let output = "";
    run.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const code = await new Promise((resolve) => run.once("close", resolve));
    return { code, output };
  }

  test("dev --help says what --replace does, and installs nothing", async () => {
    const { code, output } = await ran(["dev", "--help"]);
    expect(code).toBe(0);
    expect(output).toContain("--replace");
    expect(output).toContain("asks you in its window");
    expect(output).not.toContain("Watching");
  });

  test("--help says the usage and succeeds; no command, or one it doesn't know, fails with it", async () => {
    const asked = await ran(["--help"]);
    expect(asked.code).toBe(0);
    expect(asked.output).toContain("Usage: matter-quark");
    for (const args of [[], ["nope"]]) {
      const { code, output } = await ran(args);
      expect(code).toBe(1);
      expect(output).toContain("Usage: matter-quark");
    }
  });
});

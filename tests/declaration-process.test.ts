import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test, vi } from "vitest";
import { endpointToken, saveEndpoint } from "../src/home/mcp.ts";
import { KIT_PACKAGES } from "../src/sdk/build/kit-packages.ts";
import { linkKit } from "../src/sdk/build/links.ts";
import { buildQuarkPackage } from "../src/sdk/build/quark-build.ts";
import { readyFor, SNAPSHOT_READY } from "../src/sdk/build/snapshot-path.ts";
import { KIT_COMMAND } from "./host-fixture.ts";
import { isSignallable } from "./pids.ts";
import { tempFolder } from "./temp-folder.ts";

const run = promisify(execFile);

function alive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function fixture(work: string | ((pids: string) => string)) {
  const root = await tempFolder("declaration-process");
  const folder = join(root, "quark");
  await mkdir(join(folder, "src"), { recursive: true });
  const pids = join(root, "pids");
  const recorded = async (): Promise<number[]> =>
    (await readFile(pids, "utf8").catch(() => ""))
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter(isSignallable);
  onTestFinished(async () => {
    for (const pid of await recorded())
      if (pid !== process.pid && alive(pid)) process.kill(pid, "SIGKILL");
  });
  await writeFile(
    join(folder, "quark.json"),
    JSON.stringify({
      id: "read-probe",
      title: "Read probe",
      description: "Reads declarations.",
      version: "1.0.0",
      kit: "2026.11.30.05",
    }),
  );
  await writeFile(
    join(folder, "src/index.ts"),
    `import * as Effect from "effect/Effect";
import {defineQuark, implement} from "@matter/sdk/backend";
import {Probe} from "./tools.js";
export default defineQuark({services: [Probe], start: Effect.sync(() => [implement(Probe, {read: () => Effect.succeed("read")})])});`,
  );
  const tools = join(folder, "src/tools.ts");
  await writeFile(
    tools,
    `import {appendFileSync} from "node:fs";
import * as Schema from "effect/Schema";
import {defineService} from "@matter/sdk";
appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");
${typeof work === "string" ? work : work(pids)}
export const Probe = defineService("probe", {read: {output: Schema.String, tool: {title: "Read", description: "Reads."}}});`,
  );
  return { root, folder, tools, recorded };
}

// A module that holds its process open, as a server it starts does; a timer
// would too, but the check refuses one in a quark's backend.
const held = `import Ajv from "ajv";
import {createServer} from "node:net";
const labels = new Set(["Read"]);
new Ajv().compile({type:"string"})([...labels][0]);
createServer().listen(0, "127.0.0.1");`;

test("a tools module holding its process open, ordinary imports and constants builds and the CLI exits", async () => {
  const w = await fixture(held);
  await run(process.execPath, [KIT_COMMAND, "build", w.folder], {
    env: { ...process.env, MATTER_HOME: undefined },
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  const manifest = JSON.parse(await readFile(join(w.folder, "dist/quark.json"), "utf8"));
  expect(manifest.operations.map((operation: { name: string }) => operation.name)).toEqual([
    "matter_read-probe_read",
  ]);
  const pids = await w.recorded();
  expect(pids).toHaveLength(1);
  expect(pids.every((pid) => !alive(pid))).toBe(true);
});

test("dev's first build and rebuild retire every declaration reader and its subprocesses", async () => {
  const w = await fixture(
    (pids) => `${held}
import {spawn} from "node:child_process";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {stdio:"ignore"});
appendFileSync(${JSON.stringify(pids)}, child.pid + "\\n");`,
  );
  const home = await tempFolder("declaration-dev-home");
  const snapshot = join(home, "kit", "test");
  const packages = join(snapshot, "node_modules");
  await mkdir(join(packages, "@matter/sdk/dist"), { recursive: true });
  await writeFile(join(snapshot, SNAPSHOT_READY), readyFor("kit"));
  await cp(KIT_COMMAND, join(packages, "@matter/sdk/dist/matter-quark.mjs"));
  await cp(
    resolve("node_modules/@matter/sdk/package.json"),
    join(packages, "@matter/sdk/package.json"),
  );
  for (const { name } of KIT_PACKAGES) {
    if (name === "@matter/sdk") continue;
    const target = join(packages, name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(
      resolve("node_modules", name),
      target,
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  const cli = join(packages, "@matter/sdk/dist/matter-quark.mjs");
  const built: string[][] = [];
  const failures: unknown[] = [];
  // Matter's endpoint as dev reaches it: a client is served only in a session
  // it began, which it ends.
  const sessions = new Set<string>();
  const server = createServer(async (request, response) => {
    try {
      let body = "";
      for await (const chunk of request) body += chunk;
      const session = request.headers["mcp-session-id"];
      if (request.method === "DELETE") {
        sessions.delete(String(session));
        response.end();
        return;
      }
      const message = JSON.parse(body) as { id?: unknown; method: string };
      if (message.method === "initialize") {
        const begun = randomUUID();
        sessions.add(begun);
        response.setHeader("mcp-session-id", begun);
        response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
        return;
      }
      if (typeof session !== "string" || !sessions.has(session)) {
        response.statusCode = 400;
        response.end("No session: initialize first");
        return;
      }
      if (message.id === undefined) {
        response.statusCode = 202;
        response.end();
        return;
      }
      await Effect.runPromise(linkKit(w.folder, resolve("node_modules")));
      const { manifest } = await Effect.runPromise(
        buildQuarkPackage({
          directory: w.folder,
          output: join(w.root, "built"),
        }),
      );
      built.push(manifest.operations.map(({ name }) => name));
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  title: manifest.title,
                  version: manifest.version,
                  running: true,
                }),
              },
            ],
          },
        }),
      );
    } catch (error) {
      failures.push(error);
      response.end(JSON.stringify({ error: { message: String(error) } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test endpoint");
  await Effect.runPromise(endpointToken(home));
  await Effect.runPromise(saveEndpoint(home, { url: `http://127.0.0.1:${address.port}/mcp` }));
  const dev = spawn(process.execPath, [cli, "dev", w.folder], {
    env: { ...process.env, MATTER_HOME: home },
    stdio: "pipe",
  });
  const exited = new Promise<void>((resolve, reject) => {
    dev.once("error", reject);
    dev.once("exit", () => resolve());
  });
  onTestFinished(async () => {
    dev.kill("SIGINT");
    await exited;
  });
  let output = "";
  dev.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  dev.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const source = await readFile(w.tools, "utf8");
  for (let read = 1; read <= 2; read++) {
    if (read > 1) await writeFile(w.tools, `${source}\n// rebuild ${read}\n`);
    await vi.waitFor(
      () => {
        expect(failures).toEqual([]);
        expect(built.length, output).toBe(read);
        expect(output.match(/^Installed /gm), output).toHaveLength(read);
        expect(sessions.size).toBe(0);
      },
      { timeout: 30_000 },
    );
    const pids = await w.recorded();
    expect(pids).toHaveLength(read * 2);
    await expect.poll(() => pids.every((pid) => pid !== process.pid && !alive(pid))).toBe(true);
    expect(built[read - 1]).toEqual(["matter_read-probe_read"]);
  }
});

test("a views file that never finishes loading fails the build with a deadline code", async () => {
  const w = await fixture("");
  await mkdir(join(w.folder, "ui"), { recursive: true });
  await writeFile(
    join(w.folder, "ui/views.ts"),
    "await new Promise(() => {});\nexport const views = undefined;\n",
  );
  await Effect.runPromise(
    linkKit(w.folder, fileURLToPath(new URL("../node_modules", import.meta.url))),
  );
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory: w.folder, output: join(w.root, "built") })),
  ).rejects.toMatchObject({ code: "QUARK_DECLARATION_TIMEOUT", guidance: expect.any(String) });
});

test("a hung tools import fails with a deadline code and its source file, then leaves no reader", async () => {
  const w = await fixture("await new Promise(() => {});");
  await Effect.runPromise(
    linkKit(w.folder, fileURLToPath(new URL("../node_modules", import.meta.url))),
  );
  await expect(
    Effect.runPromise(buildQuarkPackage({ directory: w.folder, output: join(w.root, "built") })),
  ).rejects.toMatchObject({
    code: "QUARK_DECLARATION_TIMEOUT",
    message: "The quark took too long to describe what it offers.",
    agentGuidance: expect.stringContaining("tools.ts"),
    detail: { file: expect.stringContaining("tools.ts") },
    guidance: expect.any(String),
  });
  const pids = await w.recorded();
  expect(pids).toHaveLength(1);
  expect(pids.every((pid) => pid !== process.pid && !alive(pid))).toBe(true);
});

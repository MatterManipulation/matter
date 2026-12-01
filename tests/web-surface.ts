// The harness of the web-surface window tests (tests/web-surface-*electron.test.ts):
// a server of pages and a WebSocket echo, the bundles Electron runs, and one
// Electron launch per scenario. Split into files so their launches run side
// by side; each file has its own server and bundles.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, onTestFinished } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { tempFolder } from "./temp-folder.ts";

/** Electron draws nothing on Linux without a display: there the test waits for one.
 * Each case is a launch of its own, so the display's server must outlive its
 * clients: Xvfb, by default, resets when its last client leaves, which drops
 * a launch that is connecting just then ("Missing X server or $DISPLAY").
 * Start it with `-noreset`: `xvfb-run -a -s "-screen 0 1280x1024x24 -noreset"`. */
export const drawable = process.platform !== "linux" || !!process.env.DISPLAY;
const electron = createRequire(import.meta.url)("electron") as string;
/** Where Ubuntu keeps Chromium's sandbox from an app no AppArmor profile names,
 * Electron starts only without it, as in the package check: these rules are
 * Matter's own and hold either way; the OS sandbox is checked on macOS and Windows. */
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];

let server: Server;
/** This file's bundles, apart from another file's run beside it. */
let bundles = "";
export let pageUrl = "";
let socketUrl = "";
export let otherSite = "";
let main = "";
let pageBundle = "";
let slotsBundle = "";
let placementBundle = "";
/** WebSockets pages opened to the server, each kept open. */
export let sockets = 0;
const upgraded = new Set<import("node:stream").Duplex>();

beforeAll(async () => {
  server = createServer((request, response) => {
    if (request.url === "/file")
      response
        .writeHead(200, {
          "content-type": "text/plain",
          "content-disposition": 'attachment; filename="report.txt"',
        })
        .end("staged bytes");
    else
      response
        .writeHead(200, { "content-type": "text/html" })
        .end("<!doctype html><title>Fixture</title><p>idle</p>");
  });
  // The guest must exchange fresh bytes after each move, not just report OPEN.
  server.on("upgrade", (request, socket) => {
    sockets++;
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let pending = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 6) {
        const length = pending.readUInt8(1) & 127;
        if (length > 125 || !(pending.readUInt8(1) & 128)) {
          socket.destroy();
          return;
        }
        if (pending.length < length + 6) return;
        const opcode = pending.readUInt8(0) & 15;
        const payload = Buffer.from(pending.subarray(6, length + 6));
        for (let i = 0; i < length; i++)
          payload[i] = payload.readUInt8(i) ^ pending.readUInt8(2 + (i % 4));
        pending = pending.subarray(length + 6);
        if (opcode === 8) {
          socket.end(Buffer.from([0x88, 0]));
          return;
        }
        if (opcode !== 1) {
          socket.destroy();
          return;
        }
        socket.write(Buffer.concat([Buffer.from([0x81, length]), payload]));
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => upgraded.delete(socket));
    upgraded.add(socket);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  pageUrl = `http://127.0.0.1:${port}/`;
  socketUrl = `ws://127.0.0.1:${port}/socket`;
  // The same server under another name is another site.
  otherSite = `http://localhost:${port}`;
  // The bundles, made again for each file's run in a folder of its own.
  bundles = await mkdtemp(join(tmpdir(), "matter-web-surface-"));
  main = join(bundles, "web-surface-main.cjs");
  await build({
    entryPoints: [resolve("tests/fixtures/web-surface/main.ts")],
    outfile: main,
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  // Matter's page with the real WebSurface, for the scenarios that need it.
  pageBundle = join(bundles, "web-surface-page.js");
  await build({
    entryPoints: [resolve("tests/fixtures/web-surface/page.tsx")],
    outfile: pageBundle,
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  slotsBundle = join(bundles, "web-surface-slots.js");
  await build({
    entryPoints: [resolve("tests/fixtures/web-surface/slots.tsx")],
    outfile: slotsBundle,
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  placementBundle = join(bundles, "web-surface-placement.js");
  await build({
    entryPoints: [resolve("tests/fixtures/web-surface/placement-slots.tsx")],
    outfile: placementBundle,
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
});
afterAll(async () => {
  for (const socket of upgraded) socket.destroy();
  await new Promise<void>((done) => server?.close(() => done()));
  if (bundles) await rm(bundles, { recursive: true, force: true });
});

/** One run of Matter's web surfaces in Electron, as `scenario` asks of them. */
export async function surface(
  scenario: string,
  embedder: "plain" | "component" | "slots" | "engine" = "plain",
  // biome-ignore lint/suspicious/noExplicitAny: each scenario answers its own shape.
): Promise<Record<string, any>> {
  const home = await tempFolder("web-surface-home");
  const child = spawn(electron, [main, ...sandbox, `--user-data-dir=${join(home, "electron")}`], {
    env: {
      ...process.env,
      HOME_DIR: home,
      PAGE_URL: pageUrl,
      OTHER_SITE: otherSite,
      SCENARIO: scenario,
      EMBEDDER: embedder,
      PAGE_BUNDLE:
        embedder === "engine" ? placementBundle : embedder === "slots" ? slotsBundle : pageBundle,
      SOCKET_URL: socketUrl,
      FONTS_DIR: resolve("src/renderer/assets/fonts"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (scenario === "moves")
    process.stdout.write(`moving-page Electron PID ${child.pid}; home ${home}\n`);
  const ended = new Promise<number | null>((done, reject) => {
    child.once("error", reject);
    child.once("close", done);
  });
  // Register immediately: a failed assertion or test deadline still ends this exact child.
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await ended;
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk: Buffer) => {
    out += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    err += chunk.toString();
  });
  const code = await ended;
  const line = out.split("\n").find((each) => each.startsWith("{"));
  if (code !== 0 || !line) throw new Error(`Electron ended ${code}: ${err.slice(-2000)}`);
  return JSON.parse(line);
}

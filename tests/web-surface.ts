// The harness of the web-surface window tests (tests/web-surface-*electron.test.ts):
// a server of pages and a WebSocket echo, the bundles Electron runs, and one
// Electron launch per scenario. Split into files so their launches run side
// by side; each file has its own server and bundles.
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { bundleMain, bundlePage, jsonLines, runElectron } from "./electron-page.ts";
import { tempFolder } from "./temp-folder.ts";

let server: Server;
/** This file's bundles, apart from another file's run beside it. */
let bundles = "";
export let pageUrl = "";
let socketUrl = "";
export let otherSite = "";
let main = "";
let pageBundle = "";
let placementBundle = "";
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
  await bundleMain("tests/fixtures/web-surface/main.ts", main);
  // Matter's page with the real WebSurface, for the scenarios that need it.
  pageBundle = join(bundles, "web-surface-page.js");
  await bundlePage("tests/fixtures/web-surface/page.tsx", pageBundle);
  placementBundle = join(bundles, "web-surface-placement.js");
  await bundlePage("tests/fixtures/web-surface/placement-slots.tsx", placementBundle);
});
afterAll(async () => {
  for (const socket of upgraded) socket.destroy();
  await new Promise<void>((done) => server?.close(() => done()));
  if (bundles) await rm(bundles, { recursive: true, force: true });
});

/** One run of Matter's web surfaces in Electron, as `scenario` asks of them. */
export async function surface(
  scenario: string,
  embedder: "plain" | "component" | "engine" = "plain",
  // biome-ignore lint/suspicious/noExplicitAny: each scenario answers its own shape.
): Promise<Record<string, any>> {
  const home = await tempFolder("web-surface-home");
  const args = [main, `--user-data-dir=${join(home, "electron")}`];
  const output = await runElectron(args, {
    HOME_DIR: home,
    PAGE_URL: pageUrl,
    OTHER_SITE: otherSite,
    SCENARIO: scenario,
    EMBEDDER: embedder,
    PAGE_BUNDLE: embedder === "engine" ? placementBundle : pageBundle,
    SOCKET_URL: socketUrl,
    FONTS_DIR: resolve("src/renderer/assets/fonts"),
  });
  return jsonLines(output)[0];
}

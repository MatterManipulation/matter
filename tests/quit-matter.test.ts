// How a script asks a Matter it started to quit (`scripts/quit-matter.ts`):
// over a stand-in of Chromium's DevTools endpoint, as Electron serves it, and
// the system's way where none answers.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { askMatterToQuit } from "../scripts/quit-matter.ts";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** The text of the first frame a client sends, masked as every client's is,
 * or "(closed)" when it closes the socket first. */
function firstText(socket: Socket): Promise<string> {
  return new Promise((read) => {
    let bytes = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      if (bytes.length < 2) return;
      const short = (bytes[1] ?? 0) & 0x7f;
      const header = short === 126 ? 4 : 2;
      const length = short === 126 ? bytes.readUInt16BE(2) : short;
      if (bytes.length < header + 4 + length) return;
      const mask = bytes.subarray(header, header + 4);
      const payload = bytes.subarray(header + 4, header + 4 + length);
      const closing = ((bytes[0] ?? 0) & 0x0f) === 0x8;
      read(
        closing
          ? "(closed)"
          : Buffer.from(payload.map((byte, at) => byte ^ (mask[at % 4] ?? 0))).toString("utf8"),
      );
    });
  });
}

/** A stand-in for Chromium's DevTools endpoint on 127.0.0.1: `/json/version`
 * names `socketUrl(port)`, and what a client sends on a socket is kept. */
async function devtools(socketUrl: (port: number) => string) {
  const server = createServer((request, response) => {
    if (request.url !== "/json/version") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ Browser: "Chrome", webSocketDebuggerUrl: socketUrl(port) }));
  });
  const sent: { path: string; text: Promise<string> }[] = [];
  const sockets = new Set<Socket>();
  server.on("upgrade", (request, socket: Socket) => {
    sockets.add(socket);
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"] ?? ""}${GUID}`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    sent.push({ path: request.url ?? "", text: firstText(socket) });
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const { port } = server.address() as AddressInfo;
  onTestFinished(
    () =>
      new Promise<void>((closed) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => closed());
      }),
  );
  return { port, sent };
}

/** A process standing in for Matter: it ends, code 0, on SIGTERM alone. */
async function stand(): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      "-e",
      "process.on('SIGTERM', () => process.exit(0)); console.log('ready'); setInterval(() => {}, 1000)",
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  await once(child.stdout as NodeJS.ReadableStream, "data");
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return child;
}

test("a Matter with a DevTools port is asked over the browser's own socket, with Browser.close and no signal", async () => {
  const { port, sent } = await devtools((at) => `ws://127.0.0.1:${at}/devtools/browser/stand-in`);
  const matter = await stand();
  expect(await askMatterToQuit({ pid: matter.pid ?? 0, port })).toBe("devtools");
  expect(sent.map((each) => each.path)).toEqual(["/devtools/browser/stand-in"]);
  expect(JSON.parse(await (sent[0]?.text ?? Promise.resolve("null")))).toEqual({
    id: 1,
    method: "Browser.close",
  });
  // Asked over DevTools alone: the process got no signal.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(matter.exitCode).toBeNull();
});

test.skipIf(process.platform === "win32")(
  "a Matter whose DevTools port answers nothing is asked the system's way, SIGTERM, never by force",
  async () => {
    const closed = createServer();
    await new Promise<void>((listening) => closed.listen(0, "127.0.0.1", listening));
    const { port } = closed.address() as AddressInfo;
    await new Promise<void>((done) => closed.close(() => done()));
    const matter = await stand();
    const ended = once(matter, "exit");
    expect(await askMatterToQuit({ pid: matter.pid ?? 0, port })).toBe("system");
    expect(await ended).toEqual([0, null]);
  },
);

test.skipIf(process.platform === "win32")(
  "a DevTools endpoint naming a socket anywhere but its own 127.0.0.1 port is not followed",
  async () => {
    const { port, sent } = await devtools(() => "ws://192.0.2.1:9222/devtools/browser/elsewhere");
    const matter = await stand();
    const ended = once(matter, "exit");
    expect(await askMatterToQuit({ pid: matter.pid ?? 0, port })).toBe("system");
    expect(await ended).toEqual([0, null]);
    expect(sent).toEqual([]);
  },
);

test.skipIf(process.platform === "win32")(
  "a Matter started without a DevTools port is asked the system's way",
  async () => {
    const matter = await stand();
    const ended = once(matter, "exit");
    expect(await askMatterToQuit({ pid: matter.pid ?? 0 })).toBe("system");
    expect(await ended).toEqual([0, null]);
  },
);

test("a Matter gone before its socket is asked is sent nothing, nor signalled", async () => {
  const { port, sent } = await devtools((at) => `ws://127.0.0.1:${at}/devtools/browser/stand-in`);
  const matter = await stand();
  const asked = await askMatterToQuit({ pid: matter.pid ?? 0, port, stillRunning: () => false });
  expect(asked).toBe("gone");
  expect(sent).toEqual([]);
  expect(matter.exitCode).toBeNull();
});

test("a Matter gone as its socket opens is sent nothing: the next one on that port never hears it", async () => {
  const { port, sent } = await devtools((at) => `ws://127.0.0.1:${at}/devtools/browser/stand-in`);
  const matter = await stand();
  // Running when the port is read, gone when the socket has opened.
  const answers = [true, false];
  const stillRunning = () => answers.shift() ?? false;
  expect(await askMatterToQuit({ pid: matter.pid ?? 0, port, stillRunning })).toBe("gone");
  expect(sent.map((each) => each.path)).toEqual(["/devtools/browser/stand-in"]);
  expect(await sent[0]?.text).toBe("(closed)");
  expect(matter.exitCode).toBeNull();
});

test("no script asks Windows to close a Matter's windows but quit-matter.ts, where no DevTools port answers", () => {
  // A session with no desktop, as over ssh, refuses `taskkill /PID` without
  // /F for every program: a script asks over DevTools first.
  const scripts = join(import.meta.dirname, "..", "scripts");
  const closing = readdirSync(scripts)
    .filter((name) => /\.(?:mjs|ts)$/.test(name))
    .filter((name) =>
      /"taskkill",\s*\[(?![^\]]*"\/F")/.test(readFileSync(join(scripts, name), "utf8")),
    );
  expect(closing).toEqual(["quit-matter.ts"]);
});

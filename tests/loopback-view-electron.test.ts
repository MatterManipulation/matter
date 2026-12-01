// A view of another computer's `localhost` in a real Electron: its page and
// the page's WebSocket reach that computer's loopback through the listener and
// the route, its credential answered from main alone, and it goes nowhere else.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { WebSocket } from "@effect/platform-node/NodeWS";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import type { Device, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { loopbackRoute } from "../src/door/loopback.ts";
import { leftOf, pairedBy, sessionCookieName } from "../src/door/session.ts";
import { listeners } from "../src/listeners.ts";
import { loopbackProxy } from "../src/server/loopback-proxy.ts";
import { served } from "./served-door.ts";
import { tempFolder } from "./temp-folder.ts";

/** Electron draws nothing on Linux without a display: there the test waits for one. */
const drawable = process.platform !== "linux" || !!process.env.DISPLAY;
const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];

const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
const ORIGIN = "https://studio.example.ts.net:4000";
const TOKEN = "mac-on-studio";
/** The Mac's own ID, which its device's record on studio carries. */
const MAC = "6b1f0e2a-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
/** This test's own credential: Matter's is made as it starts and goes to
 * the shell only over the server's channel. */
const CREDENTIAL = "this-tests-credential";

/** A public name, which the fixture's Chromium alone resolves to 127.0.0.1. */
const PUBLIC = "public.example";

/** Studio's dev page: its document, whose script opens a WebSocket to its own
 * address and writes what comes back, and `/away`, a redirect to the public
 * name; every request's headers kept. */
async function devPage() {
  const heard: IncomingHttpHeaders[] = [];
  const page = createServer((request, response) => {
    heard.push(request.headers);
    if (request.url === "/away") {
      const { port } = page.address() as { port: number };
      response.writeHead(302, { location: `http://${PUBLIC}:${port}/redirected` }).end();
      return;
    }
    response
      .writeHead(200, { "content-type": "text/html" })
      .end(
        `<!doctype html><title>studio's page</title><body><script>const s = new WebSocket("ws://" + location.host + "/hmr"); s.onopen = () => s.send("hello"); s.onmessage = (m) => { document.body.dataset.socket = m.data; }; const every = new WebSocket("ws://0.0.0.0:" + location.port + "/hmr"); every.onopen = () => every.send("every address"); every.onmessage = (m) => { document.body.dataset.unspecified = m.data; };</script></body>`,
      );
  });
  page.on("upgrade", (request, socket) => {
    heard.push(request.headers);
    const accept = createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    // The page's one masked frame, answered upper-cased.
    socket.once("data", (frame: Buffer) => {
      const length = (frame[1] ?? 0) & 127;
      const mask = frame.subarray(2, 6);
      const text = Buffer.from(
        frame.subarray(6, 6 + length).map((byte, at) => byte ^ (mask[at % 4] ?? 0)),
      )
        .toString()
        .toUpperCase();
      socket.write(Buffer.concat([Buffer.from([0x81, text.length]), Buffer.from(text)]));
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((done) => page.listen(0, "127.0.0.1", done));
  onTestFinished(() => void page.close());
  return { heard, port: (page.address() as { port: number }).port };
}

/** A loopback port no one listens on now: one listened on and closed. */
const closedPort = () =>
  new Promise<number>((found) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => found(port));
    });
  });

/** Studio's door with its real route, and the Mac's listener carried by it. */
async function carried() {
  const devices = {
    address: () => 4000,
    whose: (token: string) =>
      token === TOKEN
        ? ({ id: "mac", name: "Matter on mac", origin: ORIGIN, computer: MAC } as Device)
        : undefined,
    open: () => true,
    unpaired: listeners<string>().heard,
    off: listeners<void>().heard,
  } as unknown as Devices["Service"];
  const door = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      loopback: loopbackRoute({
        paired: (headers) => pairedBy(headers, devices),
        leaves: (paired) => leftOf(devices, paired),
        own: Effect.succeed(new Set<number>()),
        offered: () => Effect.succeed(undefined),
      }),
    },
  );
  let authorized = 0;
  const listener = loopbackProxy(
    Redacted.make(CREDENTIAL),
    (computer) => computer === STUDIO,
    (_computer, port) => {
      authorized++;
      return new WebSocket(`ws://127.0.0.1:${door.port}/computer/loopback?port=${port}`, {
        headers: { cookie: `${sessionCookieName(4000)}=${TOKEN}`, origin: ORIGIN },
      });
    },
  );
  await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
  onTestFinished(() => void listener.close());
  return { port: (listener.address() as { port: number }).port, authorized: () => authorized };
}

test.skipIf(!drawable)(
  "a view loads studio's page and its WebSocket through the carrier, and reaches nothing else",
  { timeout: 120_000 },
  async () => {
    const dev = await devPage();
    const mac = await carried();
    const main = resolve("artifacts", "test", "loopback-view-main.cjs");
    await build({
      entryPoints: [resolve("tests/fixtures/loopback-view/main.ts")],
      outfile: main,
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const userData = await tempFolder("loopback-view");
    const closed = await closedPort();
    const steps = new Map<string, unknown>();
    await new Promise<void>((done, failed) => {
      const child = spawn(electron, [...sandbox, main], {
        env: {
          ...process.env,
          LOOPBACK_COMPUTER: STUDIO,
          LOOPBACK_LISTENER: String(mac.port),
          LOOPBACK_PAGE: `http://localhost:${dev.port}/`,
          // As a dev server prints it: every address, read as localhost.
          LOOPBACK_FIRST: `http://0.0.0.0:${dev.port}/`,
          LOOPBACK_CLOSED: String(closed),
          LOOPBACK_PUBLIC: `http://${PUBLIC}:${dev.port}`,
          LOOPBACK_CREDENTIAL: CREDENTIAL,
          LOOPBACK_USER_DATA: join(userData, "electron"),
        },
        stdio: ["ignore", "pipe", "inherit"],
      });
      let text = "";
      child.stdout.on("data", (chunk) => {
        text += chunk;
        for (const line of text.split("\n").slice(0, -1)) {
          try {
            const { step, value } = JSON.parse(line) as { step: string; value: unknown };
            steps.set(step, value);
          } catch {
            // Electron's own lines.
          }
        }
        text = text.slice(text.lastIndexOf("\n") + 1);
      });
      child.once("exit", () =>
        steps.has("done") ? done() : failed(new Error("The fixture ended early")),
      );
    });

    expect(steps.get("socket")).toBe("HELLO");
    expect(steps.get("location")).toBe(`http://localhost:${dev.port}/`);
    expect(steps.get("unspecified socket")).toBe("EVERY ADDRESS");
    expect(steps.get("later")).toBe(`http://localhost:${dev.port}/later`);
    expect(steps.get("load failures")).toEqual([
      expect.objectContaining({ url: expect.stringMatching(/^http:\/\/localhost:\d+\/$/) }),
    ]);
    expect(mac.authorized()).toBeGreaterThanOrEqual(2);
    // The credential stayed between main and the listener.
    expect(dev.heard.length).toBeGreaterThanOrEqual(2);
    expect(dev.heard.every((headers) => headers["proxy-authorization"] === undefined)).toBe(true);
    expect(steps.get("notification")).toBe("denied");
    expect(steps.get("popup")).toBe(true);
    // No document of the public site was asked for, whoever started it.
    expect(dev.heard.filter((headers) => headers.host?.startsWith(PUBLIC))).toEqual([]);
    expect(steps.get("back")).toBe(`http://localhost:${dev.port}/`);
    expect(steps.get("blank")).toBe("about:blank");
    expect(steps.get("admitted")).toEqual([
      { src: `http://0.0.0.0:${dev.port}/`, admitted: true, sandbox: true },
      { src: "http://example.com/", admitted: false, sandbox: true },
    ]);
    expect(steps.get("unrouted fetch")).toBe("TypeError");
  },
);

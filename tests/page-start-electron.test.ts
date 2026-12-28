// Matter's page with no preload, in a plain Electron window over
// `http://127.0.0.1`, as a paired device's browser loads it: the real
// server's graph with no desk (`owners`) and its real door's listener,
// behind a proxy the test can cut. The page is let in only as a paired
// device is: a link made through the door, whose token the window posts
// as Matter's apps post it, and the person's yes.
// Chromium treats `http://127.0.0.1` as a secure context and keeps a
// `Secure`, `__Host-` cookie set there, so the product's rule (never a
// cookie without `Secure`) holds as it is. Each test waits on events alone:
// a line, a target, a mutation, a navigation, a state's change.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { connect, createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { UNPAIRED, UNPAIRED_CLOSE } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { Devices } from "../src/door/devices.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { groupLeader, groupOf } from "../src/process-group.ts";
import { programEnv } from "../src/program-path.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { DRAWN, devtools } from "./devtools.ts";
import { fixture } from "./fixture.ts";
import { owners } from "./main-owners.ts";
import { answered } from "./pairing-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

const electron = createRequire(import.meta.url)("electron") as string;
const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
/** Matter's page as `pnpm build` leaves it. */
const uiRoot = resolve("dist/renderer");
/** A fixture's tailnet name: no test reads a real tailnet's. */
const NAME = "computer.example.ts.net";

/** A blank window with no preload, which the test navigates. It is the page
 * on screen whatever covers it: on a Mac the app the person was in takes the
 * front back about a second after the window shows, and a covered window is
 * hidden to its page, whose comeback then waits for it to show
 * (`src/renderer/come-back.ts`). */
const WINDOW = `const { app, BrowserWindow } = require("electron");
app.setPath("userData", require("node:path").join(__dirname, "profile"));
app.whenReady().then(() =>
  new BrowserWindow({
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  }).loadURL("about:blank"),
);`;

/** Each socket's close code the page sees, recorded from its first script
 * on. The server under test is vitest's, whose build is `tests`
 * (`vitest.config.ts`), while the page is as `pnpm build` left it, naming its
 * own: its socket names the server's, so the door's build check passes as it
 * does in the app. */
const CLOSES = `window.matterCloses = [];
// What the page's policy refused, its first paint's inline script among what it must not.
window.matterRefused = [];
document.addEventListener("securitypolicyviolation", (event) =>
  window.matterRefused.push(event.violatedDirective + " " + event.blockedURI));
{
  const Native = WebSocket;
  window.WebSocket = class extends Native {
    constructor(url, ...rest) {
      const named = new URL(url);
      named.searchParams.set("renderer", "tests");
      super(named.href, ...rest);
      this.addEventListener("close", ({ code }) => window.matterCloses.push(code));
    }
  };
}`;

/** A TCP proxy at 127.0.0.1 to `port`, which `cut` makes refuse everything,
 * ending every connection it carries, until `mend`; `sent` is what each
 * connection's client sent, as text. */
async function proxy(port: number) {
  const carried = new Set<Socket>();
  const sent: string[] = [];
  let cut = false;
  const server = createServer((client) => {
    if (cut) return void client.destroy();
    const at = sent.push("") - 1;
    client.on("data", (chunk: Buffer) => {
      sent[at] += chunk.toString("latin1");
    });
    const upstream = connect(port, "127.0.0.1");
    for (const [one, other] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      carried.add(one);
      one.pipe(other);
      one.on("error", () => other.destroy());
      one.on("close", () => {
        carried.delete(one);
        other.destroy();
      });
    }
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  onTestFinished(() => new Promise<void>((closed) => server.close(() => closed())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The proxy listens on TCP");
  return {
    port: address.port,
    origin: `http://127.0.0.1:${address.port}`,
    cut: () => {
      cut = true;
      for (const socket of carried) socket.destroy();
    },
    mend: () => {
      cut = false;
    },
    sent: () => [...sent],
  };
}

/** A request at `port`'s listener with `headers`: its status. */
const statusAt = (port: number, path: string, headers: Record<string, string>) =>
  new Promise<number>((answered, failed) =>
    request({ host: "127.0.0.1", port, path, headers }, (response) => {
      response.resume();
      answered(response.statusCode ?? 0);
    })
      .on("error", failed)
      .end(),
  );

/**
 * The real server with no desk on a home holding the fixture quark `asks`,
 * its listener behind a proxy, and a plain window with no preload paired
 * through a link the door made, by a real press of Pair: Matter drawn, and
 * the cookie the browser keeps. `ask` calls the door as a connection of the
 * test's own.
 */
async function pairedPage() {
  expect(existsSync(join(uiRoot, "index.html")), "Matter is built: pnpm build").toBe(true);
  const { home } = await fixture(await tempFolder("page-start"), { id: "asks", thisRuntime: true });
  // A `tailscale` in the home's `bin`, which Matter's PATH puts first.
  await mkdir(join(home, "bin"), { recursive: true });
  const status = JSON.stringify({
    BackendState: "Running",
    Self: { DNSName: `${NAME}.`, CapMap: { https: null } },
  });
  await writeFile(join(home, "bin", "tailscale"), `#!/bin/sh\necho '${status}'\n`);
  await chmod(join(home, "bin", "tailscale"), 0o755);
  const { server } = await owners(home, { page: uiRoot });
  const runtime = ManagedRuntime.make(server);
  onTestFinished(() => runtime.dispose());
  const { door, port } = await runtime.runPromise(WindowDoor);
  // A device comes in only while this computer's Remote access is on.
  await runtime.runPromise(Devices.use((devices) => devices.serve(true)));
  const front = await proxy(port);
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const asker = runtime.runSync(
    Connections.use((connections) => connections.open("window", testSides().sides)).pipe(
      Scope.provide(scope),
    ),
  );
  const ask = (path: string, ...args: unknown[]) =>
    runtime.runPromise(door.dispatch(asker, path, args));

  const folder = await tempFolder("page-start-window");
  await writeFile(join(folder, "main.cjs"), WINDOW);
  const child = spawn(
    electron,
    [...sandbox, "--remote-debugging-port=0", join(folder, "main.cjs")],
    {
      ...groupLeader,
      stdio: ["ignore", "ignore", "pipe"],
      env: programEnv(process.env, {}),
    },
  );
  const group = groupOf(child);
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) await group.kill();
  });
  let said = "";
  const browser = await new Promise<string>((found, failed) => {
    child.stderr?.on("data", (chunk) => {
      said += chunk;
      const url = /DevTools listening on (ws:\/\/\S+)/.exec(said)?.[1];
      if (url) found(url);
    });
    child.once("exit", (code) => failed(new Error(`Electron ended (${code}): ${said}`)));
  });
  const cdp = await devtools(browser);
  onTestFinished(() => cdp.close());

  type Target = { targetInfo: { targetId: string; type: string; url: string } };
  const ours = ({ targetInfo }: Target) =>
    targetInfo.type === "page" && targetInfo.url === "about:blank";
  const shown = Promise.race([
    cdp.until<Target>("Target.targetInfoChanged", ours),
    cdp.until<Target>("Target.targetCreated", ours),
  ]);
  await cdp.send("Target.setDiscoverTargets", { discover: true });
  const { targetInfo } = await shown;
  const { sessionId } = (await cdp.send("Target.attachToTarget", {
    targetId: targetInfo.targetId,
    flatten: true,
  })) as { sessionId: string };
  const evaluate = async (expression: string) => {
    const { result, exceptionDetails } = (await cdp.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )) as { result: { value: unknown }; exceptionDetails?: unknown };
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
    return result.value;
  };
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CLOSES }, sessionId);
  // Each look follows the navigation it waits for.
  const navigated = (url: string) =>
    cdp.until<{ frame: { parentId?: string; url: string } }>(
      "Page.frameNavigated",
      ({ frame }) => frame.parentId === undefined && frame.url === url,
    );
  /** Posts the link's token from the window, at the link's own address, as
   * Matter's apps post it: answered once the person answers the card. */
  const pairWith = async (token: string) => {
    const opened = navigated(`${front.origin}/pair`);
    await cdp.send("Page.navigate", { url: `${front.origin}/pair` }, sessionId);
    await opened;
    return evaluate(
      `fetch("/pair", { method: "POST", body: new URLSearchParams({ token: ${JSON.stringify(token)}, code: "0471" }) }).then(({ status }) => status)`,
    ) as Promise<number>;
  };

  // A link made through the door, opened at the proxy's origin, as Serve's would be.
  const link = await ask("matter.devices.link");
  if (!link.ok) throw new Error(JSON.stringify(link.failure));
  const token = new URL(link.value as string).hash.slice(1);
  const pairing = pairWith(token);
  // The person's yes on the computer's card.
  await runtime.runPromise(answered("confirmed"));
  expect(await pairing).toBe(204);
  const drawn = navigated(`${front.origin}/`);
  await cdp.send("Page.navigate", { url: `${front.origin}/` }, sessionId);
  await drawn;
  expect(await evaluate(DRAWN)).toEqual({ failed: null, bridged: true, reads: true });
  // Its policy refused nothing: the first paint's inline script ran by its hash.
  expect(await evaluate("window.matterRefused")).toEqual([]);
  expect(await evaluate(`[window.matterStart === undefined, window.matter.inApp]`)).toEqual([
    true,
    false,
  ]);
  const { cookies } = (await cdp.send(
    "Network.getCookies",
    { urls: [front.origin] },
    sessionId,
  )) as {
    cookies: {
      name: string;
      value: string;
      secure: boolean;
      httpOnly: boolean;
      sameSite: string;
    }[];
  };
  return { runtime, ask, front, evaluate, navigated, pairWith, token, cookies, port };
}

test.skipIf(process.platform === "win32" || (process.platform === "linux" && !process.env.DISPLAY))(
  "a paired page with no preload starts on its own over HTTP, draws from the snapshot, and comes back by itself once its socket is lost",
  async () => {
    const { front, evaluate, navigated } = await pairedPage();

    // Its socket lost and Matter out of reach: once a second has passed,
    // "Reconnecting" over what was on screen, whose controls are off.
    const reconnecting = evaluate(`new Promise((done) => {
      const look = () => {
        const over = document.querySelector(".matter-reconnecting");
        if (!over) return;
        observer.disconnect();
        done([over.textContent, document.getElementById("root").inert]);
      };
      const observer = new MutationObserver(look);
      observer.observe(document.body, { childList: true });
      look();
    })`);
    front.cut();
    expect(await reconnecting).toEqual(["Reconnecting", true]);

    // Matter answers again: the page asks for its document, then loads again.
    const loaded = navigated(`${front.origin}/`);
    front.mend();
    await loaded;
    expect(await evaluate(DRAWN)).toEqual({ failed: null, bridged: true, reads: true });
  },
);

test.skipIf(process.platform === "win32" || (process.platform === "linux" && !process.env.DISPLAY))(
  "a device paired by its link answers a quark's card; unpaired, its page says so and gets nothing more; its link and its cookie elsewhere are refused",
  async () => {
    const { runtime, ask, front, evaluate, pairWith, token, cookies, port } = await pairedPage();
    // Kept as the server set it, over `http://127.0.0.1`.
    const [cookie] = cookies;
    expect(cookies).toHaveLength(1);
    expect(cookie).toMatchObject({
      // Named for Matter's address's port.
      name: `__Host-matter-${ADDRESS_PORT}`,
      secure: true,
      httpOnly: true,
      sameSite: "Strict",
    });
    const session = `__Host-matter-${ADDRESS_PORT}=${cookie?.value}`;
    // Its cookie from another origin gets nothing; from its own, the page.
    expect(await statusAt(port, "/", { cookie: session, origin: front.origin })).toBe(200);
    expect(
      await statusAt(port, "/", { cookie: session, origin: `http://localhost:${front.port}` }),
    ).toBe(404);

    // A document the page shows from the disk is sandboxed: its own request
    // of the files carries no cookie and gets nothing. The page's own load
    // of it carries the cookie and gets it.
    const folder = await tempFolder("page-start-files");
    const asked = join(folder, "notes.txt");
    await writeFile(asked, "not the document's");
    const target = `/files/${encodeURIComponent(asked)}`;
    const shown = join(folder, "shown.html");
    await writeFile(
      shown,
      `<script>fetch(${JSON.stringify(target)}, { mode: "no-cors" }).finally(() => parent.postMessage("asked", "*"))</script>`,
    );
    expect(
      await evaluate(`new Promise((done) => {
        addEventListener("message", ({ data }) => done(data), { once: true });
        const frame = document.createElement("iframe");
        frame.src = "/files/${encodeURIComponent(shown)}";
        document.body.append(frame);
      })`),
    ).toBe("asked");
    // As each went on the wire, through the proxy: the page's load of the
    // document with its cookie, the document's own request with none.
    const headOf = (path: string) =>
      front
        .sent()
        .map((text) => text.slice(text.indexOf(`GET ${path} `)))
        .find((text) => text.startsWith("GET "))
        ?.split("\r\n\r\n")[0]
        ?.toLowerCase();
    expect(headOf(`/files/${encodeURIComponent(shown)}`)).toContain(
      `\r\ncookie: __host-matter-${ADDRESS_PORT}=`,
    );
    const own = headOf(target);
    expect(own, "the document's request").toBeDefined();
    expect(own).not.toContain("\r\ncookie:");

    // The fixture quark asks within a call; the paired page answers its card.
    const quarks = await runtime.runPromise(
      QuarkStates.use((states) =>
        SubscriptionRef.changes(states.state).pipe(
          Stream.filter((state) => state.quarks.every((quark) => quark.status === "ready")),
          Stream.runHead,
        ),
      ),
    );
    const [quark] = Option.getOrThrow(quarks).quarks as readonly QuarkDescriptor[];
    if (!quark) throw new Error("The fixture runs");
    const card = { title: "Ship it?", rows: [], confirmLabel: "Ship" };
    const shipping = ask("matter.call", quark.manifest.id, {
      run: quark.run,
      service: `${quark.manifest.id}.workspace`,
      member: "confirm",
      input: card,
    });
    const waiting = await runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.changes.pipe(
          Stream.filter((cards) => cards.length === 1),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
      ),
    );
    expect(
      await evaluate(
        `window.matter.confirmations.resolve(${JSON.stringify({ id: waiting[0]?.id, decision: "confirmed" })})`,
      ),
    ).toEqual({ ok: true });
    expect(await shipping).toMatchObject({
      ok: true,
      value: { ok: true, value: { decision: "confirmed" } },
    });

    // Unpaired: its socket closes with the unpaired code, its page says so,
    // and its next request finds nothing.
    const told = evaluate(`new Promise((done) => {
      const look = () => {
        const alert = document.querySelector('.matter-plain [role="alert"]');
        if (!alert) return;
        observer.disconnect();
        done([alert.querySelector("h1")?.textContent, window.matterCloses]);
      };
      const observer = new MutationObserver(look);
      observer.observe(document.getElementById("root"), { childList: true, subtree: true });
      look();
    })`);
    const [device] = await runtime.runPromise(
      Devices.use((devices) => Effect.map(devices.view, (view) => (view.ok ? view.devices : []))),
    );
    expect(await ask("matter.devices.unpair", device?.id)).toEqual({ ok: true, value: undefined });
    expect(await told).toEqual([UNPAIRED.message, [UNPAIRED_CLOSE]]);
    expect(await evaluate(`fetch("/").then(({ status }) => status)`)).toBe(404);

    // Its link a second time is refused, with an empty 403.
    expect(await pairWith(token)).toBe(403);
  },
);

// The door's join test: the door served on a real socket at 127.0.0.1, a
// client on Node's own WebSocket speaking its frames, and the window's
// bridge built over it as its page builds it. It waits on events alone: a
// reply, a close.
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { expect, onTestFinished, test, vi } from "vitest";
import { doorClient } from "../src/contract/door-client.ts";
import { written } from "../src/contract/frames.ts";
import {
  BUILD_CLOSE,
  browserStart,
  QUITTING_CLOSE,
  type Start,
  UNPAIRED_CLOSE,
  WINDOW_REQUEST,
} from "../src/contract/start.ts";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import type { Leaving } from "../src/door/socket.ts";
import { connect } from "../src/renderer/connect.ts";
import type { Onboarding } from "../src/sdk/onboarding.ts";
import { registerHostIpc } from "../src/server/host-handlers.ts";
import { served } from "./served-door.ts";

const TAKE = "00000000-0000-0000-0000-000000000000";

/** A handler's run that waits until it is interrupted, and says when it
 * started and when it stopped. */
function waiting() {
  const started = Deferred.makeUnsafe<void>();
  const stopped = Deferred.makeUnsafe<void>();
  const settled = (deferred: Deferred.Deferred<void>) =>
    Effect.runPromise(Deferred.await(deferred));
  return {
    run: Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
      Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
    ),
    started: () => settled(started),
    stopped: () => settled(stopped),
  };
}

/** How `socket` closed. */
const closing = (socket: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) =>
    socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), {
      once: true,
    }),
  );

test("a client calls the door over a socket, carries bytes and undefined, cancels, hears a push, is called back, and its end ends its calls", async () => {
  const door = makeDoor<never>(() => {});
  const cancelled = waiting();
  const ended = waiting();
  const previews: unknown[] = [];
  door.answer("matter.pickFile", (request) =>
    Effect.succeed(request === undefined ? "nothing asked" : `asked: ${request.title}`),
  );
  door.answer("matter.dictation.preview", (_take, pcm) =>
    Effect.sync(() => void previews.push(pcm)),
  );
  door.answer("matter.readImage", (request) =>
    Effect.succeed(
      "src" in request && request.src === "none"
        ? undefined
        : { type: "image/png", bytes: new Uint8Array([137, 80, 78, 71]) },
    ),
  );
  door.answer("matter.state", () =>
    Effect.gen(function* () {
      (yield* Connection).push("matter.onShowWaiting", null);
      return { quarks: [] } as never;
    }),
  );
  door.answer("matter.marketplaces.remove", () => cancelled.run);
  door.answer("matter.quarks.discard", () => ended.run);
  // The server asks the client in its turn, as it will ask a desktop for its picker.
  door.answer("matter.pickDirectory", (title) =>
    Connection.use((connection) =>
      Effect.map(connection.ask("desk.pickDirectory", [title]), (picked) => picked as string),
    ),
  );
  const { open } = await served(door);

  const asked: unknown[][] = [];
  const opened = open();
  const { socket } = opened;
  const client = doorClient(opened, async (path, args) => {
    asked.push([path, ...args]);
    return "/Users/someone/picked";
  });
  const matter = {
    pickFile: (...args: unknown[]) => client.call("matter.pickFile", args),
    pickDirectory: (...args: unknown[]) => client.call("matter.pickDirectory", args),
    readImage: (...args: unknown[]) => client.call("matter.readImage", args),
    state: () => client.call("matter.state", []),
    onShowWaiting: (listener: (...args: unknown[]) => void) =>
      client.listen("matter.onShowWaiting", listener),
    dictation: { preview: (...args: unknown[]) => client.call("matter.dictation.preview", args) },
    quarks: { discard: (...args: unknown[]) => client.call("matter.quarks.discard", args) },
  };
  await client.snapshot;

  // A call and its reply; `undefined` crosses as itself, which the schema takes.
  expect(await matter.pickFile(undefined)).toBe("nothing asked");
  expect(await matter.pickFile({ title: "Open" })).toBe("asked: Open");
  // Bytes both ways: the PCM arrives as a real Float32Array, which its schema checks with `instanceof`.
  const pcm = new Float32Array([0.5, -0.25, 1]);
  await matter.dictation.preview(TAKE, pcm);
  expect(previews).toEqual([pcm]);
  expect(previews[0]).toBeInstanceOf(Float32Array);
  const image = await matter.readImage({ src: "picture.png" });
  const { bytes } = image as { bytes: Uint8Array };
  expect(bytes).toBeInstanceOf(Uint8Array);
  expect([...bytes]).toEqual([137, 80, 78, 71]);
  expect(await matter.readImage({ src: "none" })).toBeUndefined();
  // A push, to the connection that asked.
  const pushed: unknown[] = [];
  matter.onShowWaiting((waits) => pushed.push(waits));
  await matter.state();
  expect(pushed).toEqual([null]);
  // A cancel: the handler is interrupted, and the call answers ABORTED.
  const abort = new AbortController();
  const removing = client.call("matter.marketplaces.remove", ["market"], abort.signal);
  await cancelled.started();
  abort.abort();
  await expect(removing).rejects.toMatchObject({ code: "ABORTED" });
  await cancelled.stopped();
  // A settled call lets go of its signal: one that never aborts holds nothing of it.
  const kept = new AbortController();
  const added = vi.spyOn(kept.signal, "addEventListener");
  const removed = vi.spyOn(kept.signal, "removeEventListener");
  await client.call("matter.state", [], kept.signal);
  expect(added).toHaveBeenCalledTimes(1);
  expect(removed.mock.calls.map(([, listener]) => listener)).toEqual(
    added.mock.calls.map(([, listener]) => listener),
  );
  // The server calls the client, and replies with the client's answer.
  expect(await matter.pickDirectory("Choose a folder")).toBe("/Users/someone/picked");
  expect(asked).toEqual([["desk.pickDirectory", "Choose a folder"]]);
  // The connection's end interrupts what it asked.
  const discarding = expect(matter.quarks.discard("greeter")).rejects.toMatchObject({
    message: "Matter's connection closed",
  });
  await ended.started();
  socket.close();
  await ended.stopped();
  await discarding;
});

test("a frame the door can't read closes its connection with the failure's code, and closing the door's scope closes the rest as Matter quitting", async () => {
  const door = makeDoor<never>(() => {});
  const held = waiting();
  door.answer("matter.quarks.discard", () => held.run);
  const { port, open, close } = await served(door);

  const raw = open();
  raw.socket.addEventListener("open", () => raw.socket.send("not a frame"), { once: true });
  expect(await raw.closed).toEqual({ code: 4007, reason: "FRAME_UNREADABLE" });

  const client = doorClient(open(), async () => undefined);
  const discarding = expect(
    client.call("matter.quarks.discard", ["greeter"]),
  ).rejects.toMatchObject({ message: "Matter's connection closed" });
  await held.started();
  await close();
  await held.stopped();
  await discarding;
  expect(await client.closed).toEqual({ code: QUITTING_CLOSE, reason: "MATTER_QUITTING" });
  // The listener is closed too: a new socket never opens.
  const late = new WebSocket(`ws://127.0.0.1:${port}`);
  expect((await closing(late)).code).toBe(1006);
});

test("a Matter quitting says so to every page first and lets no page in again: one asked for meanwhile is closed as quitting, before any snapshot", async () => {
  const door = makeDoor<never>(() => {});
  door.answer("matter.state", () => Effect.succeed({ quarks: [] } as never));
  const { open, sent, closePages } = await served(door);
  const page = doorClient(open(), async () => undefined);
  await page.snapshot;
  expect(sent()).toBe(1);
  await closePages();
  expect(await page.closed).toEqual({ code: QUITTING_CLOSE, reason: "MATTER_QUITTING" });
  // A device's reach tries again at once, while the rest of Matter stops:
  // nothing of what stops reaches it.
  const late = doorClient(open(), async () => undefined);
  const first = await Promise.race([
    late.snapshot.then(
      () => "a snapshot",
      () => "closed",
    ),
    late.closed.then(() => "closed"),
  ]);
  expect(first).toBe("closed");
  expect(await late.closed).toEqual({ code: QUITTING_CLOSE, reason: "MATTER_QUITTING" });
  expect(sent()).toBe(1);
});

test("a Matter quitting answers every request as not available, its page's document included: a page that asks for it waits for the Matter that comes next", async () => {
  const door = makeDoor<never>(() => {});
  const { port, closePages } = await served(
    door,
    undefined,
    async () => new Response("<!doctype html>", { status: 200 }),
  );
  const page = () => fetch(`http://127.0.0.1:${port}/`, { cache: "no-cache" });
  expect((await page()).status).toBe(200);
  await closePages();
  expect((await page()).status).toBe(503);
});

test("the door keeps an idle connection open longer than Tailscale Serve keeps its own, 90 seconds", async () => {
  const { port } = await served(
    makeDoor<never>(() => {}),
    undefined,
    async () => new Response(null, { status: 204 }),
  );
  // Node says in each answer how long it keeps the connection idle.
  const answer = await fetch(`http://127.0.0.1:${port}/`);
  expect(answer.headers.get("keep-alive")).toBe("timeout=95");
});

test("a page's socket is compressed, which a page offers", async () => {
  const { start, open } = await served(makeDoor<never>(() => {}));
  const { socket } = open(start());
  await new Promise((resolve) => socket.addEventListener("open", resolve));
  expect(socket.extensions).toContain("permessage-deflate");
  socket.close();
});

test("Matter's log says when a device connects, and why its connection ended: closed with its code, or let out", async () => {
  const logged: string[] = [];
  const leaving = Deferred.makeUnsafe<Leaving>();
  const { port, open } = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      device: {
        kind: "device",
        device: "d",
        name: () => "iPhone, Safari",
        leaves: Effect.succeed(leaving),
      },
      logged,
    },
  );
  const inBrowser = browserStart(new URL(`http://127.0.0.1:${port}/`), "Linux x86_64");
  /** A device's page, connected: its snapshot came. */
  const connected = async () => {
    const held = open(inBrowser);
    await doorClient(held, async () => undefined).snapshot;
    return held.socket;
  };
  /** The log's lines from the `from`th, once it has `count` of them. */
  const lines = async (from: number, count: number) => {
    while (logged.length < from + count) await new Promise((resolve) => setTimeout(resolve, 5));
    return logged.slice(from, from + count);
  };

  (await connected()).close(1000);
  expect(await lines(0, 2)).toEqual([
    "iPhone, Safari connected",
    "iPhone, Safari disconnected: closed with 1000",
  ]);

  await connected();
  Deferred.doneUnsafe(leaving, Effect.succeed({ code: UNPAIRED_CLOSE, reason: "UNPAIRED" }));
  expect(await lines(2, 2)).toEqual([
    "iPhone, Safari connected",
    `iPhone, Safari disconnected: let out with ${UNPAIRED_CLOSE}`,
  ]);
});

test("Matter's log says a device's connection ended as Matter quit", async () => {
  const logged: string[] = [];
  const { port, open, closePages } = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      device: {
        kind: "device",
        device: "d",
        name: () => "iPhone, Safari",
        leaves: Effect.sync(() => Deferred.makeUnsafe<Leaving>()),
      },
      logged,
    },
  );
  const held = open(browserStart(new URL(`http://127.0.0.1:${port}/`), "Linux x86_64"));
  await doorClient(held, async () => undefined).snapshot;
  await closePages();
  expect(logged).toEqual(["iPhone, Safari connected", "iPhone, Safari disconnected: quitting"]);
});

test("Matter's log says a device's connection was cut off when it was reset, not that Matter quit", async () => {
  const logged: string[] = [];
  const { port } = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      device: {
        kind: "device",
        device: "d",
        name: () => "iPhone, Safari",
        leaves: Effect.sync(() => Deferred.makeUnsafe<Leaving>()),
      },
      logged,
    },
  );
  const lines = async (count: number) => {
    while (logged.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
    return logged;
  };
  // A reset can't be a browser's to ask for.
  const tcp = createConnection({ port, host: "127.0.0.1" });
  onTestFinished(() => void tcp.destroy());
  tcp.write(
    `GET /?renderer=this-build HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nOrigin: http://127.0.0.1:${port}\r\n\r\n`,
  );
  await new Promise((resolve) => tcp.once("data", resolve));
  await lines(1);
  tcp.resetAndDestroy();
  expect((await lines(2))[1]).toBe("iPhone, Safari disconnected: cut off");
});

test("Matter's log names a device renamed while connected by its new name as it leaves", async () => {
  const logged: string[] = [];
  let name = "Matter on studio-f2d3";
  const { port, open, closePages } = await served(
    makeDoor<never>(() => {}),
    undefined,
    undefined,
    false,
    {
      device: {
        kind: "device",
        device: "d",
        name: () => name,
        leaves: Effect.sync(() => Deferred.makeUnsafe<Leaving>()),
      },
      logged,
    },
  );
  const held = open(browserStart(new URL(`http://127.0.0.1:${port}/`), "Linux x86_64"));
  await doorClient(held, async () => undefined).snapshot;
  name = "Matter on alpha";
  await closePages();
  expect(logged).toEqual([
    "Matter on studio-f2d3 connected",
    "Matter on alpha disconnected: quitting",
  ]);
});

test("a client that leaves more unread than the door holds for it is closed with the failure's code, and its calls end", async () => {
  const door = makeDoor<never>(() => {});
  const held = waiting();
  door.answer("matter.quarks.discard", () => held.run);
  // More than the door holds for a client that hasn't read it.
  door.answer("matter.state", () =>
    Effect.gen(function* () {
      (yield* Connection).push("matter.onShowWaiting", "x".repeat(4096));
      return { quarks: [] } as never;
    }),
  );
  const { open } = await served(door, 1024);
  const client = doorClient(open(), async () => undefined);
  const discarding = client.call("matter.quarks.discard", ["greeter"]).catch(() => "ended");
  await held.started();
  void client.call("matter.state", []).catch(() => {});
  expect(await client.closed).toEqual({ code: 1008, reason: "CLIENT_STALLED" });
  await held.stopped();
  expect(await discarding).toBe("ended");
});

test("a ticket opens one connection once: a spent one, one a newer ask replaced, an upgrade without one and a plain request get nothing", async () => {
  const { port, start, open, sent } = await served(makeDoor<never>(() => {}));
  const replaced = start();
  const current = start();
  /** Whether a socket opened with `given` is let in. */
  const admits = async (given: Start) => {
    const opened = open(given);
    const answer = await Promise.race([
      new Promise((resolve) => opened.socket.addEventListener("open", () => resolve(true))),
      opened.closed.then(() => false),
    ]);
    opened.socket.close();
    return answer;
  };
  expect(await admits(replaced)).toBe(false);
  expect(await admits(current)).toBe(true);
  expect(await admits(current)).toBe(false);
  expect(await admits({ ...start(), ticket: "" })).toBe(false);
  expect(sent()).toBe(1);
  const plain = await fetch(`http://127.0.0.1:${port}/?ticket=${start().ticket}`);
  expect(plain.status).toBe(404);
  expect(await plain.text()).toBe("");
});

test("a page or a preload of another build is refused by the build's close code, before any snapshot", async () => {
  const { start, open, sent } = await served(makeDoor<never>(() => {}));
  expect(await open(start(), "another-build").closed).toEqual({
    code: BUILD_CLOSE,
    reason: "MATTER_BUILD_MISMATCH",
  });
  expect(await open({ ...start(), preload: "another-build" }).closed).toMatchObject({
    code: BUILD_CLOSE,
  });
  expect(sent()).toBe(0);
});

test("the snapshot comes before anything pushed meanwhile, the page's bridges are built from it, and a read its push carries is kept current", async () => {
  const door = makeDoor<Connections>(() => {});
  const asked: Onboarding = { step: "intro", greeted: false };
  const later: Onboarding = { step: "agent", greeted: false };
  // Changed as the snapshot is read: its push comes after the snapshot.
  door.read(
    "matter.onboarding.snapshot",
    Connections.use((connections) =>
      Effect.sync(() => {
        connections.everyone("matter.onboarding.onChange", later);
        return asked;
      }),
    ),
  );
  door.read("matter.person.snapshot", Effect.succeed({ name: "Ada" }));
  door.answer("matter.pickFile", () => Effect.succeed(null));
  const { start, open } = await served(door);
  const page = {} as Window;
  vi.stubGlobal("window", page);
  onTestFinished(() => void vi.unstubAllGlobals());
  const given = start();
  const opened = open(given);
  await connect(opened, given);
  expect(page.matter.person.snapshot).toEqual({ name: "Ada" });
  expect(page.matter.platform).toBe("linux");
  expect(page.matter.windowState).toEqual({ fullScreen: false });
  expect(await page.matter.pickFile()).toBeNull();
  // The push sent before that reply came after the snapshot, and the read is as it says.
  expect(page.matter.onboarding.snapshot).toEqual(later);
  // A push first would have closed the connection as unreadable: it is open.
  expect(opened.socket.readyState).toBe(WebSocket.OPEN);
});

test("a page with no preload keeps its drafts and opens links on its own device: the door is asked neither, as it is by the app's window", async () => {
  const door = makeDoor<never>(() => {});
  const asked: string[] = [];
  door.answer("matterAgent.keepDrafts", () => Effect.sync(() => void asked.push("keepDrafts")));
  door.answer("matter.openExternal", (url) => Effect.sync(() => void asked.push(url)));
  const { start, open, port } = await served(door, undefined, undefined, true);
  const tabs: string[] = [];
  const page = { open: (url: string) => void tabs.push(url) } as unknown as Window;
  vi.stubGlobal("window", page);
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  onTestFinished(() => void vi.unstubAllGlobals());
  const inApp = start();
  await connect(open(inApp), inApp);
  await page.matterAgent?.keepDrafts();
  await page.matter.openExternal("https://example.com/");
  expect(asked).toEqual(["keepDrafts", "https://example.com/"]);
  expect(tabs).toEqual([]);

  const inBrowser = browserStart(new URL(`http://127.0.0.1:${port}/`), "Linux x86_64");
  await connect(open(inBrowser), inBrowser);
  await page.matterAgent?.keepDrafts();
  await page.matter.openExternal("https://example.com/");
  expect(asked).toEqual(["keepDrafts", "https://example.com/"]);
  expect(tabs).toEqual(["https://example.com/"]);
});

test("a page's call and search, cancelled by their signals, stop their handlers and answer as stopped ones do; the server asks the page's answerer", async () => {
  const door = makeDoor<never>(() => {});
  const calling = waiting();
  const searching = waiting();
  const callStopped = { ok: false as const, error: { code: "ABORTED", message: "Stopped" } };
  const searchStopped = { ok: false as const, problem: { code: "ABORTED", message: "Stopped" } };
  door.answer(
    "matter.call",
    () => calling.run,
    () => callStopped,
  );
  door.answer(
    "matter.gluons.search",
    () => searching.run,
    () => searchStopped,
  );
  const { start, open, connections } = await served(door);
  const page = {} as Window;
  vi.stubGlobal("window", page);
  onTestFinished(() => void vi.unstubAllGlobals());
  const given = start();
  const opened = open(given);
  await connect(opened, given);

  const stopCall = new AbortController();
  const called = page.matter.call(
    "notes",
    { service: "notes.workspace", member: "add", run: 1 },
    stopCall.signal,
  );
  await calling.started();
  stopCall.abort();
  expect(await called).toEqual(callStopped);
  await calling.stopped();
  const stopSearch = new AbortController();
  const found = page.matter.gluons.search("notes", { limit: 10 }, stopSearch.signal);
  await searching.started();
  stopSearch.abort();
  expect(await found).toEqual(searchStopped);
  await searching.stopped();

  // The window's answerer answers what the server asks it, by the page's own path.
  const window = connections.window();
  if (!window) throw new Error("The page is connected");
  const ask = (request: unknown) => Effect.runPromise(window.ask(WINDOW_REQUEST, [request]));
  const asked: unknown[] = [];
  const stop = page.matter.answerWindows(async (request) => {
    asked.push(request);
    return { ok: true };
  });
  expect(await ask({ action: "flash" })).toEqual({ ok: true });
  expect(asked).toEqual([{ action: "flash" }]);
  stop();
  // With no answerer, the page doesn't answer, and the connection's end fails the ask.
  const unanswered = Effect.runPromise(
    Effect.flip(window.ask(WINDOW_REQUEST, [{ action: "flash" }])),
  );
  opened.socket.close();
  expect(await unanswered).toMatchObject({ code: "CLIENT_GONE" });
});

test("Matter's page's call and search, cancelled, answer that they were stopped, in Matter's words for each", () => {
  const door = makeDoor<never>(() => {});
  // Only the stopped answers are read: no handler runs, so none needs its services.
  registerHostIpc(door as unknown as Parameters<typeof registerHostIpc>[0]);
  expect(door.stopped("matter.call")).toEqual({
    ok: true,
    value: {
      ok: false,
      error: {
        code: "ABORTED",
        message: "The call was stopped.",
        guidance: "Check its outcome before retrying.",
        // Stopped once sent, it may have run, as the page reads it.
        detail: { mayHaveRun: true },
      },
    },
  });
  expect(door.stopped("matter.gluons.search")).toEqual({
    ok: true,
    value: { ok: false, problem: { code: "ABORTED", message: "The search was stopped." } },
  });
  // Any other request cancelled answers ABORTED, its outcome unknown.
  expect(door.stopped("matter.state")).toMatchObject({ ok: false, failure: { code: "ABORTED" } });
});

test("a device that closes while a large frame is on its way to it is let go of within seconds, what is unsent dropped", async () => {
  const logged: string[] = [];
  const door = makeDoor<never>(() => {});
  door.answer("matter.pickFile", () => Effect.succeed(randomBytes(9_000_000).toString("base64")));
  const { port } = await served(door, undefined, undefined, false, {
    device: {
      kind: "device",
      device: "d",
      name: () => "iPhone, Safari",
      leaves: Effect.sync(() => Deferred.makeUnsafe<Leaving>()),
    },
    logged,
  });
  const lines = async (count: number) => {
    while (logged.length < count) await new Promise((resolve) => setTimeout(resolve, 5));
    return logged;
  };
  // A client's own bytes: one that stops reading can't be a browser's.
  const tcp = createConnection({ port, host: "127.0.0.1" });
  onTestFinished(() => void tcp.destroy());
  tcp.write(
    `GET /?renderer=this-build HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nOrigin: http://127.0.0.1:${port}\r\n\r\n`,
  );
  await new Promise((resolve) => tcp.once("data", resolve));
  await lines(1);
  tcp.pause();
  /** One masked frame of a client's, its mask nothing. */
  const frame = (opcode: number, body: Uint8Array) =>
    Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | body.length, 0, 0, 0, 0]), body]);
  tcp.write(frame(2, written({ type: "call", id: 1, path: "matter.pickFile", args: [undefined] })));
  await new Promise((resolve) => setTimeout(resolve, 300));
  tcp.write(frame(8, new Uint8Array()));
  expect((await lines(2))[1]).toMatch(/^iPhone, Safari disconnected: closed/);
});

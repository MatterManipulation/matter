// The desk on the door's socket: the door served at 127.0.0.1, a desk on
// Node's own WebSocket speaking its frames by the desk's table, and the
// server calling it by the same table. It waits on events alone: an answer,
// a handler started or stopped, a close.
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expect, onTestFinished, test } from "vitest";
import { ChooserUnavailable, type DESK, type DeskServices } from "../src/contract/desk.ts";
import { deskClient } from "../src/contract/desk-client.ts";
import { PageStopped, PageTimedOut, type WebDeskEvent } from "../src/contract/desk-web.ts";
import { doorClient } from "../src/contract/door-client.ts";
import { readToClient, type ToClient, written } from "../src/contract/frames.ts";
import type { HeldSocket } from "../src/contract/start.ts";
import { deskOf } from "../src/door/desk.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { failureOf } from "../src/sdk/errors.ts";
import { paletteTheme } from "../src/sdk/pages.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { fakeDesk } from "./desk-link-fake.ts";
import { DESK_SNAPSHOT, served } from "./served-door.ts";

const TAKE = "00000000-0000-4000-8000-000000000000";
const HANDLE = "0123456789abcdef0123456789abcdef";
const QUARK = { id: "pages", installation: "inst1", revision: "r1" };
const theme = paletteTheme(appearanceSnapshot().themes[0].palette);
const look = { font: "geist-mono", shape: "square" } as const;

/** A handler that waits until it is interrupted, and says when it started
 * and when it stopped. */
function waiting() {
  const started = Deferred.makeUnsafe<void>();
  const stopped = Deferred.makeUnsafe<void>();
  return {
    run: Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
      Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
    ),
    started: () => Effect.runPromise(Deferred.await(started)),
    stopped: () => Effect.runPromise(Deferred.await(stopped)),
  };
}

/**
 * The door served with the desk's events heard where the server's owners
 * read them (`DeskEvents`, and `said` for a web surface's), a card's answer
 * kept in `resolved`, and the server's view of the desk (`desk`). `connect`
 * opens a desk of `services`, in once the server answered its first event.
 */
async function setUp() {
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const built = await Effect.runPromise(Scope.provide(Layer.build(DeskEvents.layer), scope));
  const events = Context.get(built, DeskEvents);
  const said: WebDeskEvent[] = [];
  const resolved: unknown[] = [];
  const door = makeDoor<never>(() => {});
  door.hear({
    ...events.raise,
    web: (event) => Effect.sync(() => void said.push(event)),
    windowState: () => Effect.void,
    zoom: () => Effect.void,
    saved: () => Effect.void,
    dev: () => Effect.void,
    ticket: () => Effect.succeed("a-ticket"),
  });
  door.answer("matter.confirmations.resolve", (answer) =>
    Effect.sync(() => {
      resolved.push(answer);
      return { ok: true };
    }),
  );
  const serving = await served(door);
  const connect = async (services: DeskServices) => {
    const own = Effect.runSync(Scope.make());
    onTestFinished(() => Effect.runPromise(Scope.close(own, Exit.void)));
    const held = serving.openDesk();
    const client = await Effect.runPromise(Scope.provide(deskClient(held), own));
    // In once the server's snapshot was answered.
    await Effect.runPromise(Scope.provide(client.serve(services), own));
    return { held, client, leave: () => Effect.runPromise(Scope.close(own, Exit.void)) };
  };
  const desk = <K extends keyof typeof DESK.calls>(service: K) =>
    deskOf(serving.connections, service);
  return { ...serving, events, said, resolved, connect, desk };
}

/** The failure `effect` ends with. */
const failure = <E>(effect: Effect.Effect<unknown, E>) => Effect.runPromise(Effect.flip(effect));

/** A desk's socket that sends its own frames, each call answered by the frame
 * the server sends back. */
function rawDesk(held: HeldSocket) {
  const answers = new Map<number, (frame: ToClient) => void>();
  held.receive((data) => {
    const frame = readToClient(new Uint8Array(data as ArrayBuffer));
    if (frame.type === "reply" || frame.type === "failed") answers.get(frame.id)?.(frame);
  });
  const opened = new Promise((resolve) =>
    held.socket.addEventListener("open", resolve, { once: true }),
  );
  let next = 0;
  return (path: string, args: unknown[]) =>
    new Promise<ToClient>((resolve) => {
      const id = next++;
      answers.set(id, resolve);
      void opened.then(() => held.socket.send(written({ type: "call", id, path, args })));
    });
}

test("the server calls one member of each desk service over the socket, and each returns the desk's answer, decoded", async () => {
  const { connect, desk } = await setUp();
  const asked: unknown[][] = [];
  await connect(fakeDesk(asked));
  // What both sides hold came first, in the table's order.
  expect(asked.splice(0)).toEqual([
    ["window.paint", DESK_SNAPSHOT["window.paint"][0]],
    ["dictation.keyChoice", "either"],
  ]);
  const handoff = { file: "/tmp/Matter.dmg", size: 3, sha256: "a".repeat(64) };

  await Effect.runPromise(desk("attention").badge(3));
  expect(await Effect.runPromise(desk("chooser").folder({ title: "Pick" }))).toBe(
    "/Users/someone/picked",
  );
  expect(await Effect.runPromise(desk("open").link("https://example.com"))).toBe(
    "No app opens this link",
  );
  expect(await Effect.runPromise(desk("window").capture(undefined))).toBe("iVBORw0KGgo=");
  await Effect.runPromise(desk("update").install(handoff));
  expect(await Effect.runPromise(desk("dictation").mark(TAKE, true))).toBe("text");
  expect(await Effect.runPromise(desk("dictation").microphone)).toBe("granted");
  expect(
    await Effect.runPromise(
      desk("web").request({
        run: "run-1",
        identity: QUARK,
        request: { op: "close", handle: HANDLE },
        person: true,
      } as never),
    ),
  ).toEqual({ handle: HANDLE });
  expect(
    await Effect.runPromise(desk("web").drawPage({ html: "<p>hi</p>", seen: true, theme, look })),
  ).toEqual({ height: 320, console: [], png: "iVBORw0KGgo=" });

  // The desk was asked each with its arguments, as the table carries them.
  expect(asked).toEqual([
    ["attention.badge", 3],
    ["chooser.folder", { title: "Pick" }],
    ["open.link", "https://example.com"],
    ["window.capture", undefined],
    ["update.install", handoff],
    ["dictation.mark", TAKE, true],
    [
      "web.request",
      { run: "run-1", identity: QUARK, request: { op: "close", handle: HANDLE }, person: true },
    ],
    ["web.drawPage", { html: "<p>hi</p>", seen: true, theme, look }],
  ]);
  // A value the table's schema refuses never leaves the server: its own
  // schema refuses it, as the server's bug.
  const refused = await Effect.runPromiseExit(desk("attention").badge(-1));
  if (Exit.isSuccess(refused)) throw new Error("A badge below zero was sent");
  expect(Schema.isSchemaError(Cause.squash(refused.cause))).toBe(true);
  expect(asked).toHaveLength(8);
});

test("a failure of each class the table names arrives on the server as that class, with all its fields", async () => {
  const { connect, desk } = await setUp();
  const fake = fakeDesk([]);
  const stopped = new PageStopped({
    reason: "crashed",
    console: [{ level: "error", text: "boom" }],
  });
  const late = new PageTimedOut({ console: [], more: 3 });
  const met = matterFailureOf({
    code: "WEB_TOO_MANY",
    message: "Too many pages are open.",
    guidance: "Close one.",
    agentGuidance: "Close a page you opened.",
    detail: { what: "pages", most: 64 },
  });
  let draws = 0;
  await connect({
    ...fake,
    chooser: { ...fake.chooser, folder: () => Effect.fail(new ChooserUnavailable()) },
    web: {
      ...fake.web,
      request: () => Effect.fail(met),
      drawPage: () => Effect.fail(draws++ === 0 ? stopped : late),
    },
  });
  const page = { html: "<p>hi</p>", seen: false, theme, look };

  const chooser = await failure(desk("chooser").folder({}));
  expect(chooser).toBeInstanceOf(ChooserUnavailable);
  const drawn = await failure(desk("web").drawPage(page));
  expect(drawn).toBeInstanceOf(PageStopped);
  expect(drawn).toMatchObject({ reason: "crashed", console: [{ level: "error", text: "boom" }] });
  expect(failureOf(drawn)).toEqual(failureOf(stopped));
  const timedOut = await failure(desk("web").drawPage(page));
  expect(timedOut).toBeInstanceOf(PageTimedOut);
  expect(failureOf(timedOut)).toEqual(failureOf(late));
  // Any of Matter's failures, as the shell met it, reaches the quark whole.
  const request = await failure(
    desk("web").request({
      run: "run-1",
      identity: QUARK,
      request: { op: "close", handle: HANDLE },
      person: false,
    } as never),
  );
  expect(failureOf(request)).toEqual(failureOf(met));
});

test("a call the server gives up is cancelled on the desk, whose handler is interrupted", async () => {
  const { connect, desk } = await setUp();
  const fake = fakeDesk([]);
  const held = waiting();
  await connect({ ...fake, window: { ...fake.window, startedWell: held.run } });
  const fiber = Effect.runFork(desk("window").startedWell);
  await held.started();
  await Effect.runPromise(Fiber.interrupt(fiber));
  await held.stopped();
});

test("with no desk connected, a call fails DESK_UNAVAILABLE at once", async () => {
  const { desk } = await setUp();
  expect(await failure(desk("attention").badge(1))).toMatchObject({ code: "DESK_UNAVAILABLE" });
});

test("a desk that goes mid-call fails the call CLIENT_GONE, ends its handler, and the next desk starts clean", async () => {
  const { connect, desk } = await setUp();
  const fake = fakeDesk([]);
  const held = waiting();
  const first = await connect({ ...fake, window: { ...fake.window, keepDrafts: held.run } });
  const keeping = Effect.runPromise(Effect.flip(desk("window").keepDrafts));
  await held.started();
  await first.leave();
  expect(await keeping).toMatchObject({ code: "CLIENT_GONE" });
  await held.stopped();
  const asked: unknown[][] = [];
  await connect(fakeDesk(asked));
  await Effect.runPromise(desk("window").keepDrafts);
  expect(asked.slice(2)).toEqual([["keep"]]);
});

test("each of the desk's events reaches its owner on the server, checked by its schema", async () => {
  const { connect, events, said } = await setUp();
  const { client } = await connect(fakeDesk([]));
  await Effect.runPromise(client.raise.presence({ visible: false, focused: false }));
  expect(events.presence()).toEqual({ visible: false, focused: false });
  await Effect.runPromise(client.raise.notification({ id: "note-1", act: "clicked" }));
  expect(await Effect.runPromise(Stream.runHead(events.notifications))).toEqual(
    Option.some({ id: "note-1", act: "clicked" }),
  );
  await Effect.runPromise(client.raise.dictation("start-held"));
  await Effect.runPromise(client.raise.dictation("write"));
  expect(await Effect.runPromise(Stream.runCollect(Stream.take(events.dictation, 2)))).toEqual([
    "start-held",
    "write",
  ]);
  const closed: WebDeskEvent = {
    type: "web",
    run: "run-1",
    event: { type: "closed", handle: HANDLE, reason: "stopping" },
  };
  await Effect.runPromise(client.raise.web(closed));
  expect(said).toEqual([closed]);
  // What the desk asks is answered, read by the entry's schema.
  expect(await Effect.runPromise(client.raise.ticket())).toBe("a-ticket");
  // A value its schema refuses is refused, and reaches no owner.
  expect(await failure(client.raise.presence({ visible: "yes" } as never))).toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(events.presence()).toEqual({ visible: false, focused: false });
});

test("a page can't raise the desk's events, and a desk can't call the page's table or answer a card", async () => {
  const { open, openDesk, events, resolved } = await setUp();
  const page = doorClient(open(), async () => undefined);
  await page.snapshot;
  await expect(page.call("presence", [{ visible: true, focused: true }])).rejects.toMatchObject({
    code: "NOT_ALLOWED",
  });
  expect(events.presence()).toEqual({ visible: false, focused: false });
  // The page's own table is its to call.
  await page.call("matter.confirmations.resolve", [{ id: "card-1", decision: "cancelled" }]);
  expect(resolved).toHaveLength(1);

  const call = rawDesk(openDesk());
  expect(
    await call("matter.confirmations.resolve", [{ id: "card-1", decision: "confirmed" }]),
  ).toMatchObject({ type: "failed", failure: { code: "NOT_ALLOWED" } });
  expect(resolved).toHaveLength(1);
  // Its own event, on the same connection, is taken.
  expect(await call("presence", [{ visible: true, focused: false }])).toMatchObject({
    type: "reply",
  });
  expect(events.presence()).toEqual({ visible: true, focused: false });
});

test("a desk dies at start, its socket closed, if the table holds a call it doesn't answer", async () => {
  const { openDesk } = await setUp();
  const fake = fakeDesk([]);
  const { nudge: _left, ...attention } = fake.attention;
  const scope = Effect.runSync(Scope.make());
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const held = openDesk();
  const started = await Effect.runPromiseExit(
    Scope.provide(
      Effect.flatMap(deskClient(held), (client) => client.serve({ ...fake, attention } as never)),
      scope,
    ),
  );
  if (Exit.isSuccess(started)) throw new Error("A desk with a call unanswered started");
  expect(Cause.pretty(started.cause)).toContain("No handler answers attention.nudge");
  // Its socket closes: the server holds no desk for it.
  expect(await held.closed).toMatchObject({ code: expect.any(Number) });
});

test("a desk refuses a call the table doesn't hold, and arguments its schema refuses", async () => {
  const { connect, connections } = await setUp();
  const asked: unknown[][] = [];
  await connect(fakeDesk(asked));
  const desk = connections.desk();
  if (!desk) throw new Error("The desk is connected");
  expect(await failure(desk.ask("attention.vanish", []))).toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(await failure(desk.ask("attention.badge", ["three"]))).toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(asked.slice(2)).toEqual([]);
});

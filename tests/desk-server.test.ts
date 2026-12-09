// The server and its desk on the door's real socket, on Node: the server's
// whole graph (`owners`), and a fake shell connected as its desk by the
// ticket and port main.ts hands the shell. The server never waits for a
// desk: what both sides hold is said at connect and at each change, and an
// act with no desk fails at once. It waits on events alone: a call the desk
// heard, a frame, a close.
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import type { DeskServices } from "../src/contract/desk.ts";
import { deskClient } from "../src/contract/desk-client.ts";
import { doorClient } from "../src/contract/door-client.ts";
import { APP_SERVED, doorAddress, holdSocket } from "../src/contract/start.ts";
import { Connection } from "../src/door/connection.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { StartSecret } from "../src/door/start-secret.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import { Attention } from "../src/server/attention.ts";
import { OpenDesk, UpdateDesk } from "../src/server/desks.ts";
import { Dictation } from "../src/server/dictation.ts";
import { deskVerify } from "../src/server/installer-layers.ts";
import { AppDocuments, appPage } from "../src/server/mcp-apps.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { Looks } from "../src/server/themes.ts";
import { WindowDoor, windowDoorLayer } from "../src/server/window-door.ts";
import { trusting } from "../src/updates/installer.ts";
import { signManifest, verifyManifest } from "../src/updates/manifest.ts";
import { fakeDesk } from "./desk-link-fake.ts";
import { owners } from "./main-owners.ts";
import { testSigner, trustedKeys } from "./release-signers.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

/** What attention and quarks' notices were told of the person's focus, in
 * order, and whether the person was looking at Matter, as the server held
 * it, as each was. */
type Seen = readonly ["looked" | "focused", boolean];

/** The server's graph over a home of its own, with attention's `looked`
 * and the notices' `focused` heard in `seen` once each has run. */
async function server() {
  const home = await tempFolder("desk-server");
  const { layer } = await owners(home);
  const seen = Effect.runSync(Queue.unbounded<Seen>());
  const heard = Layer.effectContext(
    Effect.gen(function* () {
      const attention = yield* Attention;
      const notices = yield* QuarkNotices;
      const connections = yield* Connections;
      const told = (what: Seen[0]) =>
        Effect.suspend(() => Queue.offer(seen, [what, connections.focused()]));
      return Context.make(Attention, {
        ...attention,
        looked: Effect.andThen(attention.looked, told("looked")),
      }).pipe(
        Context.add(QuarkNotices, {
          ...notices,
          focused: Effect.andThen(notices.focused, Effect.asVoid(told("focused"))),
        }),
      );
    }),
  ).pipe(Layer.provide(layer));
  const runtime = ManagedRuntime.make(
    windowDoorLayer({ uiRoot: home, development: false }).pipe(
      Layer.provide(heard),
      Layer.provideMerge(layer),
      Layer.provideMerge(StartSecret.layer),
    ),
  );
  onTestFinished(() => runtime.dispose());
  const door = await runtime.runPromise(WindowDoor);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    runtime.runPromise(effect);
  /** The fake shell, connected as the desk: what it was asked is `asked`,
   * and `next` waits for the next call it hears. */
  const connect = async (desk: (fake: DeskServices) => DeskServices = (fake) => fake) => {
    const scope = Effect.runSync(Scope.make());
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const calls = Effect.runSync(Queue.unbounded<unknown[]>());
    const asked: unknown[][] = [];
    const held = holdSocket(`ws://127.0.0.1:${door.port}/?ticket=${door.deskTicket}`);
    const client = await Effect.runPromise(Scope.provide(deskClient(held), scope));
    await Effect.runPromise(
      Scope.provide(
        client.serve(desk(fakeDesk(asked, (call) => Queue.offerUnsafe(calls, call)))),
        scope,
      ),
    );
    return {
      client,
      asked,
      next: () => Effect.runPromise(Queue.take(calls)),
      leave: () => Effect.runPromise(Scope.close(scope, Exit.void)),
    };
  };
  /** A connection as a page opens one, Matter's window's or a paired
   * device's, until `end`; a window's presence is what its desk says. */
  const page = async (opened: "window" | { device: string } = "window") => {
    const scope = Effect.runSync(Scope.make());
    const { sides } = testSides({ visible: true, focused: false });
    const connection = await run(
      Effect.gen(function* () {
        const events = yield* DeskEvents;
        const connections = yield* Connections;
        return yield* connections.open(
          opened,
          opened === "window" ? { ...sides, presence: events.presence } : sides,
        );
      }).pipe(Scope.provide(scope)),
    );
    return { connection, end: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
  };
  const window = () => page();
  return {
    door,
    run,
    connect,
    page,
    window,
    seen: () => Effect.runPromise(Queue.take(seen)),
    unseen: () => Effect.runSync(Queue.size(seen)),
  };
}

test("the desk's first frame carries the look and dictation's key; each change after is a call, and with no desk is nothing", async () => {
  const { run, connect } = await server();
  // Changed with no desk: nothing fails, and nothing waits.
  await run(Effect.flatMap(Dictation, (dictation) => dictation.setKey("right")));
  await run(
    Effect.flatMap(Looks, (looks) => looks.save({ ...DEFAULT_APPEARANCE, density: "compact" })),
  );
  const desk = await connect();
  expect(desk.asked).toEqual([
    ["window.paint", expect.objectContaining({ density: "compact" })],
    ["dictation.keyChoice", "right"],
  ]);
  await desk.next();
  await desk.next();
  await run(Effect.flatMap(Dictation, (dictation) => dictation.setKey("left")));
  expect(await desk.next()).toEqual(["dictation.keyChoice", "left"]);
  await run(Effect.flatMap(Looks, (looks) => looks.save(DEFAULT_APPEARANCE)));
  expect(await desk.next()).toEqual([
    "window.paint",
    expect.objectContaining({ density: DEFAULT_APPEARANCE.density }),
  ]);
  await Effect.runPromise(desk.client.raise.zoom(0.5));
  expect(await desk.next()).toEqual([
    "window.paint",
    expect.objectContaining({ density: DEFAULT_APPEARANCE.density, zoom: 0.5 }),
  ]);
  expect((await run(Effect.flatMap(Looks, (looks) => looks.painted))).appearance.zoom).toBe(0.5);
});

test("an act with no desk fails DESK_UNAVAILABLE at once, and with one, the desk does it", async () => {
  const { door, run, connect, window } = await server();
  const { connection } = await window();
  const toggle = () =>
    run(door.door.dispatch(connection, "matter.dictation.toggle", [])).then((answer) =>
      answer.ok ? answer.value : answer.failure,
    );
  expect(await toggle()).toMatchObject({ code: "DESK_UNAVAILABLE" });
  const desk = await connect();
  await desk.next();
  await desk.next();
  expect(await toggle()).toBeUndefined();
  expect(desk.asked.at(-1)).toEqual(["dictation.toggle"]);
});

test("a ticket the desk asked for admits one page, once, and the one before it none", async () => {
  const { door, connect } = await server();
  const { client } = await connect();
  const ticket = () => Effect.runPromise(client.raise.ticket());
  const page = (given: string) =>
    holdSocket(
      doorAddress(
        {
          kind: "app",
          door: `ws://127.0.0.1:${door.port}`,
          ticket: given,
          windowState: { fullScreen: false },
          preload: __MATTER_BUILD__,
          platform: "linux",
          pathOf: () => null,
          served: APP_SERVED,
        },
        __MATTER_BUILD__,
      ),
    );
  const older = await ticket();
  const newer = await ticket();
  expect(await page(older).closed).toMatchObject({ code: 1006 });
  const admitted = doorClient(page(newer), async () => undefined);
  await admitted.snapshot;
  expect(await page(newer).closed).toMatchObject({ code: 1006 });
});

test("an app document's frames are allowed on the desk before its address is given, and forgotten as it closes and as its connection ends", async () => {
  const { run, connect, window } = await server();
  const desk = await connect();
  await desk.next();
  await desk.next();
  const bound = {
    owner: { kind: "matter" as const },
    app: {
      engine: "claude" as const,
      session: "s1",
      server: "charts",
      identity: { digest: "a".repeat(64), declared: "your settings", reached: "charts" },
      call: "s1:toolu_1",
    },
  };
  const page = appPage({
    uri: "ui://charts/view",
    mimeType: "text/html;profile=mcp-app",
    text: "<p>chart</p>",
    meta: { ui: { csp: { frameDomains: ["https://charts.example"] } } },
  });
  const opened = await window();
  const add = () =>
    run(
      AppDocuments.use((documents) => documents.add(bound, page)).pipe(
        Effect.provideService(Connection, opened.connection),
      ),
    );
  const closing = await add();
  // Allowed before its token came back.
  expect(desk.asked.at(-1)).toEqual(["window.allowFrames", closing, ["https://charts.example"]]);
  await run(AppDocuments.use((documents) => documents.close(closing)));
  expect(desk.asked.at(-1)).toEqual(["window.forgetFrames", closing]);
  const ending = await add();
  await opened.end();
  expect(desk.asked.at(-1)).toEqual(["window.forgetFrames", ending]);
});

test("the window's focus, gained, is seen by attention and quarks' notices once, after the server holds it", async () => {
  const { connect, window, seen, unseen } = await server();
  await window();
  const { client } = await connect();
  const presence = (focused: boolean) =>
    Effect.runPromise(client.raise.presence({ visible: true, focused }));
  await presence(false);
  await presence(true);
  // Each sees it focused: the presence was stored first. Each is told
  // before the server answers the desk.
  const gained = [await seen(), await seen()];
  expect(gained).toEqual(
    expect.arrayContaining([
      ["looked", true],
      ["focused", true],
    ]),
  );
  // Still focused: no gain.
  await presence(true);
  await presence(false);
  await presence(true);
  expect([await seen(), await seen()]).toEqual(
    expect.arrayContaining([
      ["looked", true],
      ["focused", true],
    ]),
  );
  expect(unseen()).toBe(0);
});

// Fails if a page's focus reaches only its own connection: the person read
// the turn on their phone, and the computer kept counting it.
test("a turn that ended while nobody looked is seen when a paired page comes to look: the desk's count clears and its notification closes", async () => {
  const { door, run, connect, page, seen } = await server();
  const desk = await connect();
  await desk.next();
  await desk.next();
  const phone = await page({ device: "phone" });
  await run(
    Attention.use((attention) =>
      attention.finished({
        id: "t1",
        from: "Claude",
        answer: "Bumped",
        conversation: { kind: "matter" },
      }),
    ),
  );
  const posted = desk.asked.find(([path]) => path === "attention.notify")?.[1];
  expect(posted).toEqual(expect.any(String));
  expect(desk.asked.at(-1)).toEqual(["attention.badge", 1]);
  const said = await run(
    door.door.dispatch(phone.connection, "matter.presence", [{ visible: true, focused: true }]),
  );
  expect(said).toMatchObject({ ok: true });
  expect(await seen()).toEqual(["looked", true]);
  expect(desk.asked.slice(-2)).toEqual([
    ["attention.close", posted],
    ["attention.badge", 0],
  ]);
});

test("a paired page's focus, gained, is seen by attention and quarks' notices once, and saying it again raises nothing", async () => {
  const { door, run, page, seen, unseen } = await server();
  const phone = await page({ device: "phone" });
  const present = (focused: boolean) =>
    run(door.door.dispatch(phone.connection, "matter.presence", [{ visible: true, focused }]));
  await present(false);
  await present(true);
  expect([await seen(), await seen()]).toEqual([
    ["looked", true],
    ["focused", true],
  ]);
  // Still focused, as a page says every 20 seconds: no gain.
  await present(true);
  await present(false);
  await present(true);
  expect([await seen(), await seen()]).toEqual([
    ["looked", true],
    ["focused", true],
  ]);
  expect(unseen()).toBe(0);
});

test("the loader's check of an update, asked of the desk: a manifest it accepts reaches the server whole, one it refuses arrives as its refusal, and with no desk none is asked", async () => {
  const { run, connect } = await server();
  const signer = testSigner("release-1");
  const manifest = {
    version: "2026.11.01.11",
    platform: "darwin-arm64",
    electron: 43,
    minLoader: 1,
    homeFormat: 1,
    minHomeFormat: 1,
    archive: {
      url: "https://mattermanipulation.com/updates/darwin-arm64/Matter-2026.11.01.11.tar.gz",
      size: 10,
      sha256: "a".repeat(64),
    },
  };
  const text = signManifest(manifest, [signer]);
  /** What the server's check of `sent` answers: the manifest, or its failure. */
  const verify = (sent: string) =>
    run(
      UpdateDesk.use((desk) => deskVerify(desk)(sent)).pipe(
        Effect.catch((failure) => Effect.succeed(failure)),
      ),
    );
  expect(await verify(text)).toMatchObject({ code: "DESK_UNAVAILABLE" });
  // The shell's desk, with the loader's own check.
  await connect((fake) => ({
    ...fake,
    update: {
      ...fake.update,
      verify: (sent) => trusting(() => verifyManifest(sent, trustedKeys(signer))),
    },
  }));
  expect(await verify(text)).toEqual(manifest);
  const tampered = JSON.stringify({ ...JSON.parse(text), electron: 44 });
  expect(await verify(tampered)).toMatchObject({
    code: "UPDATE_UNTRUSTED",
    message: "The update Matter downloaded isn't one it can trust",
    report: "latest.json: Its signature by release-1 doesn't match",
  });
});

test("as Matter quits, the pages' connections close first, and the desk still answers what the server asks after them", async () => {
  const { door, run, connect } = await server();
  const desk = await connect();
  await desk.next();
  await desk.next();
  const page = holdSocket(
    doorAddress(
      {
        kind: "app",
        door: `ws://127.0.0.1:${door.port}`,
        ticket: await Effect.runPromise(desk.client.raise.ticket()),
        windowState: { fullScreen: false },
        preload: __MATTER_BUILD__,
        platform: "linux",
        pathOf: () => null,
        served: APP_SERVED,
      },
      __MATTER_BUILD__,
    ),
  );
  await doorClient(page, async () => undefined).snapshot;
  const live = () =>
    run(
      Connections.use((connections) =>
        Effect.sync(() => [!!connections.window(), !!connections.desk()]),
      ),
    );
  expect(await live()).toEqual([true, true]);
  await run(door.closePages);
  expect(await live()).toEqual([false, true]);
  await run(OpenDesk.use((open) => open.showInFolder("/Users/someone/notes.txt")));
  expect(desk.asked.at(-1)).toEqual(["open.showInFolder", "/Users/someone/notes.txt"]);
});

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import { test } from "vitest";
import { WINDOW_REQUEST } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { ADD_SHEET, Devices } from "../src/door/devices.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Permissions } from "../src/home/permissions.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import type { ShellRequest, WindowAnswer, WindowReply } from "../src/sdk/windows.ts";
import { windowAnswer } from "../src/sdk/windows-schema.ts";
import { ConfirmationAnswers } from "../src/server/confirmation-answers.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDesk } from "../src/server/desks.ts";
import { registerWindowIpc, Windows } from "../src/server/window-handlers.ts";
import { capturePng, fitWithin } from "../src/shell/capture.ts";
import { MainWindow } from "../src/shell/main-window.ts";
import { linkToEvents, openWindow } from "./desk-link-fake.ts";
import { doorCalls } from "./door-calls.ts";
import { onHome } from "./home.ts";
import { fakeWindow, pngOf, SHOWN_APP, windowConnections } from "./main-window-fake.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const PNG = pngOf(8, 8).toString("base64");
const LIST: WindowReply = {
  ok: true,
  windows: [],
  layout: { name: "tiles", placements: ["tiled"] },
};

type Sent = { id: number; request: ShellRequest };
interface Options {
  allowed?: boolean;
  visible?: () => boolean;
}
interface World {
  fake: ReturnType<typeof fakeWindow>;
  /** Each request sent to the page, as it is sent. */
  sent: Queue.Queue<Sent>;
  windows: Windows["Service"];
  /** Matter's page answers the next request it was asked. */
  answer: (reply: unknown) => Effect.Effect<ShellRequest>;
  /** Matter's page answers request `id`. */
  reply: (id: number, value: unknown) => void;
}

/** Main's window tools over a window whose page has loaded, Matter on screen
 * unless `visible` says not, and "Let agents see Matter's windows" as
 * `allowed` says. */
const windowLayer = (home: string) =>
  Windows.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(windowDesk, Connections.layer, Confirmations.layer)),
    Layer.provideMerge(
      MainWindow.layer(
        SHOWN_APP,
        () => {},
        () => false,
      ),
    ),
    Layer.provideMerge(linkToEvents),
    Layer.provideMerge(DeskEvents.layer),
    Layer.provideMerge(onHome(home, Permissions.layer)),
    // A fixture's tailnet: no test reads a real one's.
    Layer.provideMerge(onHome(home, Devices.layerWith(fakeTailscale()))),
    Layer.orDie,
  );

/** The desk's capture, as Electron's: none while Matter isn't on screen. */
const windowDesk = Layer.effect(
  WindowDesk,
  Effect.map(MainWindow, (window) =>
    WindowDesk.of({
      capture: (rect) =>
        Effect.suspend(() => {
          const frame = window.current();
          return frame && window.onScreen() ? capturePng(frame, rect) : Effect.succeed(undefined);
        }),
      record: () => Effect.void,
      recordArea: () => Effect.void,
      recorded: Effect.succeed(undefined),
      stopRecording: () => Effect.void,
      keepDrafts: Effect.void,
      paint: () => Effect.void,
      startedWell: Effect.succeed(true),
      allowFrames: () => Effect.void,
      forgetFrames: () => Effect.void,
    }),
  ),
);

const within = <A, E>(
  options: Options,
  body: (
    world: World,
  ) => Effect.Effect<A, E, Windows | Permissions | MainWindow | Connections | Devices>,
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("window-ipc"));
    const sent = yield* Queue.unbounded<Sent>();
    const fake = fakeWindow({
      ...options,
      heard: (channel, [id, request]) => {
        if (channel === WINDOW_REQUEST)
          Queue.offerUnsafe(sent, { id: id as number, request: request as ShellRequest });
      },
    });
    return yield* Effect.gen(function* () {
      yield* openWindow(() => fake.window);
      const { reply } = yield* windowConnections(fake);
      yield* Effect.orDie(
        Permissions.use((switches) => switches.setSeeWindows(options.allowed ?? false)),
      );
      const windows = yield* Windows;
      const answer = (value: unknown) =>
        Effect.map(Queue.take(sent), ({ id, request }) => {
          reply(id, value);
          return request;
        });
      return yield* body({ fake, sent, windows, answer, reply });
    }).pipe(Effect.scoped, Effect.provide(windowLayer(home)));
  });

describe("window requests", () => {
  it.effect(
    "a screenshot needs the switch and Matter on screen, then captures the window and flashes it",
    () =>
      Effect.gen(function* () {
        yield* within({}, ({ windows, fake }) =>
          Effect.gen(function* () {
            expect(yield* windows.handle({ action: "screenshot" })).toMatchObject({
              ok: false,
              code: "SCREENSHOT_DISABLED",
              guidance: expect.any(String),
            });
            expect(fake.sent).toEqual([]);
          }),
        );
        // Hidden, it points the agent at reading the window instead.
        yield* within({ allowed: true, visible: () => false }, ({ windows, fake }) =>
          Effect.gen(function* () {
            expect(yield* windows.handle({ action: "screenshot" })).toMatchObject({
              code: "MATTER_NOT_VISIBLE",
              guidance: expect.stringContaining(MATTER_TOOLS.windowRead),
            });
            expect(fake.captured).toEqual([]);
          }),
        );
        yield* within({ allowed: true }, ({ windows, fake, answer, sent }) =>
          Effect.gen(function* () {
            const shot = yield* Effect.forkChild(
              windows.handle({ action: "screenshot", id: "quark:pages" }),
            );
            const rect = { x: 252, y: 12, width: 376, height: 720 };
            expect(yield* answer({ ok: true, rect })).toEqual({
              action: "locate",
              id: "quark:pages",
            });
            expect(yield* Fiber.join(shot)).toEqual({ ok: true, png: PNG });
            expect(fake.captured).toEqual([rect]);
            // After the capture, so the flash is never in the picture.
            expect((yield* Queue.take(sent)).request).toEqual({
              action: "flash",
              id: "quark:pages",
            });
          }),
        );
        // All of Matter: the whole page is captured.
        yield* within({ allowed: true }, ({ windows, fake, answer }) =>
          Effect.gen(function* () {
            const all = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
            expect(yield* answer({ ok: true })).toEqual({ action: "locate" });
            expect(yield* Fiber.join(all)).toEqual({ ok: true, png: PNG });
            expect(fake.captured).toEqual([undefined]);
          }),
        );
        // A window the shell doesn't know is its refusal, and nothing is captured.
        yield* within({ allowed: true }, ({ windows, fake, answer }) =>
          Effect.gen(function* () {
            const missing = yield* Effect.forkChild(
              windows.handle({ action: "screenshot", id: "quark:gone" }),
            );
            yield* answer({
              ok: false,
              code: "UNKNOWN_WINDOW",
              message: "No window is quark:gone.",
            });
            expect(yield* Fiber.join(missing)).toMatchObject({ code: "UNKNOWN_WINDOW" });
            expect(fake.captured).toEqual([]);
          }),
        );
      }),
  );

  it.effect(
    "a window's read answers with its outline, and an answer Matter can't read fails, coded",
    () =>
      within({ allowed: true }, ({ windows, answer }) =>
        Effect.gen(function* () {
          const read = yield* Effect.forkChild(
            windows.handle({ action: "read", id: "quark:pages" }),
          );
          yield* answer({ ok: true, outline: "button Add" });
          expect(yield* Fiber.join(read)).toEqual({ ok: true, outline: "button Add" });
          const garbled = yield* Effect.forkChild(
            windows.handle({ action: "read", id: "quark:pages" }),
          );
          yield* answer({ ok: true, outline: 7 });
          expect(yield* Effect.flip(Fiber.join(garbled))).toMatchObject({
            code: "MATTER_WINDOW_UNREADABLE",
          });
        }),
      ),
  );

  it.effect(
    "while a page shows a pairing link, a screenshot and a read are refused, and answered once it is hidden, redeemed or too old; a terminal's refuses nothing",
    () =>
      within({ allowed: true }, ({ windows, fake, answer, sent }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          yield* devices.listening({ address: ADDRESS_PORT, door: 4000 });
          const refused = {
            ok: false,
            code: "PAIRING_LINK_SHOWN",
            message: "Matter's windows can't be seen while a pairing sheet is open.",
            guidance: "Try again once the person has closed it.",
          };
          const read = windows.handle({ action: "read", id: "quark:pages" });
          const shot = windows.handle({ action: "screenshot" });
          const answered = Effect.gen(function* () {
            const reading = yield* Effect.forkChild(read);
            yield* answer({ ok: true, outline: "button Add" });
            expect(yield* Fiber.join(reading)).toEqual({ ok: true, outline: "button Add" });
            const shooting = yield* Effect.forkChild(shot);
            yield* answer({ ok: true });
            expect(yield* Fiber.join(shooting)).toEqual({ ok: true, png: PNG });
            // The flash after it, which nobody waits for.
            yield* Queue.take(sent);
          });
          const asked = fake.sent.length;
          const page = (yield* Connections).window();
          if (!page) throw new Error("No window connected");
          const link = yield* devices.link(page, yes);
          expect(yield* shot).toEqual(refused);
          expect(yield* read).toEqual(refused);
          // Neither reached the page, and nothing was captured.
          expect(fake.sent).toHaveLength(asked);
          expect(fake.captured).toEqual([]);
          // Its sheet closed: hidden, though it still works.
          yield* devices.hideLink(page);
          yield* answered;
          // Redeemed.
          const token = new URL(yield* devices.link(page, yes)).hash.slice(1);
          expect(yield* read).toEqual(refused);
          yield* devices.redeem({
            token,
            origin: `https://computer.example.ts.net:${ADDRESS_PORT}`,
            name: "iPhone, Safari",
            code: CODE,
          });
          yield* answered;
          // Too old, its sheet still open.
          yield* devices.link(page, yes);
          expect(yield* shot).toEqual(refused);
          yield* TestClock.adjust("5 minutes");
          yield* answered;
          // A terminal's is on no screen of Matter's.
          yield* devices.link("terminal", yes);
          yield* answered;
          expect(link).toMatch(/^https:/);
        }),
      ),
  );

  it.effect(
    "while Add a computer shows, holding another computer's link and then its code, a screenshot and a read are refused and reach no page; closed, the window is seen again",
    () =>
      within({ allowed: true }, ({ windows, fake, answer, sent }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          const page = (yield* Connections).window();
          if (!page) throw new Error("No window connected");
          const asked = fake.sent.length;
          yield* devices.sheet(page, ADD_SHEET, true);
          // Its link typed in, then its four digits: one sheet, shown until it
          // closes (the page tells nothing between, computers-settings-ui).
          for (const action of ["read", "screenshot"] as const)
            expect(yield* windows.handle({ action, id: "quark:pages" })).toMatchObject({
              ok: false,
              code: "PAIRING_LINK_SHOWN",
            });
          // Nothing reached the page, so nothing of the sheet could come back.
          expect(fake.sent).toHaveLength(asked);
          expect(fake.captured).toEqual([]);
          yield* devices.sheet(page, ADD_SHEET, false);
          const reading = yield* Effect.forkChild(
            windows.handle({ action: "read", id: "quark:pages" }),
          );
          yield* answer({ ok: true, outline: "button Add" });
          expect(yield* Fiber.join(reading)).toEqual({ ok: true, outline: "button Add" });
          const shooting = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
          yield* answer({ ok: true });
          expect(yield* Fiber.join(shooting)).toEqual({ ok: true, png: PNG });
          yield* Queue.take(sent);
        }),
      ),
  );

  it.effect(
    "while this page shows another computer's pairing link, which this computer never made, a screenshot and a read are refused, coded, and reach no page; closed, the window is seen again",
    () =>
      within({ allowed: true }, ({ windows, fake, answer, sent }) =>
        Effect.gen(function* () {
          const devices = yield* Devices;
          yield* devices.listening({ address: ADDRESS_PORT, door: 4000 });
          const page = (yield* Connections).window();
          if (!page) throw new Error("No window connected");
          const asked = fake.sent.length;
          // No link of this computer's: the sheet's is the Mac's, drawn here.
          const sheet = "5f0c0e1a-8f43-4c1e-9b8e-1f9f3a0f2b10";
          yield* devices.sheet(page, sheet, true);
          for (const action of ["read", "screenshot"] as const)
            expect(yield* windows.handle({ action, id: "quark:pages" })).toEqual({
              ok: false,
              code: "PAIRING_LINK_SHOWN",
              message: "Matter's windows can't be seen while a pairing sheet is open.",
              guidance: "Try again once the person has closed it.",
            });
          expect(fake.sent).toHaveLength(asked);
          expect(fake.captured).toEqual([]);
          // Another sheet of the page closing leaves this one guarded.
          yield* devices.sheet(page, ADD_SHEET, true);
          yield* devices.sheet(page, ADD_SHEET, false);
          expect(yield* windows.handle({ action: "read", id: "quark:pages" })).toMatchObject({
            code: "PAIRING_LINK_SHOWN",
          });
          yield* devices.sheet(page, sheet, false);
          const reading = yield* Effect.forkChild(
            windows.handle({ action: "read", id: "quark:pages" }),
          );
          yield* answer({ ok: true, outline: "button Add" });
          expect(yield* Fiber.join(reading)).toEqual({ ok: true, outline: "button Add" });
          const shooting = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
          yield* answer({ ok: true });
          expect(yield* Fiber.join(shooting)).toEqual({ ok: true, png: PNG });
          yield* Queue.take(sent);
        }),
      ),
  );

  it.effect("a screenshot that a pairing link starts showing during returns no picture", () =>
    within({ allowed: true }, ({ windows, sent, reply }) =>
      Effect.gen(function* () {
        const shot = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
        const { id } = yield* Queue.take(sent);
        const page = (yield* Connections).window();
        if (!page) throw new Error("No window connected");
        yield* Devices.use((devices) =>
          Effect.andThen(
            devices.listening({ address: ADDRESS_PORT, door: 4000 }),
            devices.link(page, yes),
          ),
        );
        reply(id, { ok: true });
        expect(yield* Fiber.join(shot)).toMatchObject({ ok: false, code: "PAIRING_LINK_SHOWN" });
      }),
    ),
  );

  it.effect("a screenshot turned off while the window answers returns no picture", () =>
    within({ allowed: true }, ({ windows, sent, reply }) =>
      Effect.gen(function* () {
        const shot = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
        const { id } = yield* Queue.take(sent);
        yield* Effect.orDie(Permissions.use((switches) => switches.setSeeWindows(false)));
        reply(id, { ok: true });
        expect(yield* Fiber.join(shot)).toMatchObject({ ok: false, code: "SCREENSHOT_DISABLED" });
      }),
    ),
  );

  it.effect(
    "a request the window's connection can no longer answer fails at once when it ends, and the next document's connection starts empty",
    () =>
      within({}, ({ windows, fake, sent, answer }) =>
        Effect.gen(function* () {
          const listing = yield* Effect.forkChild(windows.handle({ action: "list" }));
          yield* Queue.take(sent);
          fake.navigates();
          // At once, with no time passing: not at the 10 s the request would wait.
          expect(yield* Effect.flip(Fiber.join(listing))).toMatchObject({
            code: "MATTER_WINDOW_GONE",
          });
          fake.loads();
          const again = yield* Effect.forkChild(windows.handle({ action: "list" }));
          yield* answer(LIST);
          expect(yield* Fiber.join(again)).toEqual(LIST);
        }),
      ),
  );

  it.effect("a request to a page that went fails coded, and one to a window that closed too", () =>
    within({}, ({ windows, fake }) =>
      Effect.gen(function* () {
        fake.crashes();
        const listing = yield* Effect.forkChild(windows.handle({ action: "list" }));
        yield* Effect.yieldNow;
        fake.loads();
        expect(Exit.isFailure(yield* Fiber.await(listing))).toBe(true);
        fake.closes();
        expect(yield* Effect.flip(windows.handle({ action: "list" }))).toMatchObject({
          code: "MATTER_WINDOW_NOT_OPEN",
        });
      }),
    ),
  );

  it.effect(
    "a window that never answers, as one covered while it was asked, is refused with a code after the shell's time, and one that answers just before isn't",
    () =>
      within({ allowed: true }, ({ windows, sent, answer }) =>
        Effect.gen(function* () {
          const late = yield* Effect.forkChild(windows.handle({ action: "screenshot" }));
          yield* Queue.take(sent);
          yield* TestClock.adjust("9999 millis");
          expect(late.pollUnsafe()).toBeUndefined();
          yield* TestClock.adjust("1 millis");
          expect(yield* Fiber.join(late)).toMatchObject({ ok: false, code: "MATTER_NOT_VISIBLE" });
          const listing = yield* Effect.forkChild(windows.handle({ action: "list" }));
          yield* TestClock.adjust("9999 millis");
          yield* answer(LIST);
          expect(yield* Fiber.join(listing)).toEqual(LIST);
        }),
      ),
  );
});

test("Matter's page turns the switch that lets agents see Matter's windows", async () => {
  const home = await tempFolder("window-ipc");
  const runtime = ManagedRuntime.make(windowLayer(home));
  // The answers' fibers live in a scope of the test's, which the runtime's end outlives.
  const scope = Effect.runSync(Scope.make());
  const { answer, call } = await runtime.runPromise(
    doorCalls<Permissions>(() => {}).pipe(Scope.provide(scope)),
  );
  registerWindowIpc(answer);
  const allowed = () => runtime.runPromise(Permissions.use((switches) => switches.current));
  await call("matter.windows.setSeeWindows", false);
  expect((await allowed()).seeWindows).toBe(false);
  await call("matter.windows.setSeeWindows", true);
  expect((await allowed()).seeWindows).toBe(true);
  await runtime.dispose();
});

test("a screenshot turned off while it is captured returns no picture", async () => {
  const home = await tempFolder("window-ipc");
  const runtime = ManagedRuntime.make(windowLayer(home));
  const fake = fakeWindow({
    capturing: () =>
      runtime.runPromise(Permissions.use((switches) => switches.setSeeWindows(false))),
  });
  await runtime.runPromise(openWindow(() => fake.window));
  const { reply } = await runtime.runPromise(
    windowConnections(fake).pipe(Scope.provide(runtime.runSync(Scope.make()))),
  );
  const shot = runtime.runPromise(
    Windows.use((windows) => windows.handle({ action: "screenshot" })),
  );
  const [id] = fake.sent.at(-1)?.args ?? [];
  reply(id as number, { ok: true });
  await expect(shot).resolves.toMatchObject({ ok: false, code: "SCREENSHOT_DISABLED" });
  await runtime.dispose();
});

test("a screenshot asked while a secret request waits is refused coded and captures no pixels", async () => {
  const home = await tempFolder("window-ipc-secret");
  const runtime = ManagedRuntime.make(windowLayer(home));
  const fake = fakeWindow();
  await runtime.runPromise(openWindow(() => fake.window));
  const { reply } = await runtime.runPromise(
    windowConnections(fake).pipe(Scope.provide(runtime.runSync(Scope.make()))),
  );
  const asking = runtime.runPromise(
    Confirmations.use((confirmations) =>
      confirmations.ask(
        {
          title: "Set API token",
          summary: "Used by Probe.",
          rows: [],
          input: { label: "API token", secret: true },
          confirmLabel: "Save",
        },
        { id: "probe", title: "Probe", installation: "inst-1" },
      ),
    ),
  );
  const [card] = await runtime.runPromise(Confirmations.use((c) => c.snapshot));
  if (!card) throw new Error("Missing secret card");
  const blocked = await runtime.runPromise(
    Effect.flip(Windows.use((windows) => windows.handle({ action: "screenshot" }))),
  );
  expect(blocked).toMatchObject({
    code: "SECRET_REQUEST_SHOWN",
    guidance: "Try again once the person has answered.",
  });
  expect(fake.captured).toEqual([]);
  await runtime.runPromise(
    ConfirmationAnswers.use((answers) => answers.resolve({ id: card.id, decision: "cancelled" })),
  );
  await asking;
  const after = runtime.runPromise(
    Windows.use((windows) => windows.handle({ action: "screenshot" })),
  );
  const [id] = fake.sent.at(-1)?.args ?? [];
  reply(id as number, { ok: true });
  await expect(after).resolves.toEqual({ ok: true, png: PNG });
  await runtime.dispose();
});

test("a screenshot's longer side is at most 2,000 pixels", () => {
  expect(fitWithin(1440, 960)).toEqual({ width: 1440, height: 960 });
  expect(fitWithin(2880, 1920)).toEqual({ width: 2000, height: 1333 });
  expect(fitWithin(1200, 3000)).toEqual({ width: 800, height: 2000 });
});

test("each answer is read as its request's: one missing what was asked for is refused", () => {
  expect(() => windowAnswer("open", { ok: true })).toThrow();
  expect(() => windowAnswer("screenshot", { ok: true })).toThrow();
  expect(() => windowAnswer("list", { ok: true, windows: [] } as WindowAnswer)).toThrow();
  // Locating all of Matter names no window, so no rectangle.
  expect(windowAnswer("locate", { ok: true })).toEqual({ ok: true });
});

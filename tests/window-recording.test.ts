import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import { WINDOW_REQUEST } from "../src/contract/start.ts";
import { Connections } from "../src/door/connections.ts";
import { DeskEvents } from "../src/door/desk-events.ts";
import { ADD_SHEET, Devices } from "../src/door/devices.ts";
import { Permissions } from "../src/home/permissions.ts";
import type { ShellRequest, WindowRecording, WindowRect } from "../src/sdk/windows.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDesk } from "../src/server/desks.ts";
import { Windows } from "../src/server/window-handlers.ts";
import { MainWindow } from "../src/shell/main-window.ts";
import { linkToEvents, openWindow } from "./desk-link-fake.ts";
import { onHome } from "./home.ts";
import { fakeWindow, SHOWN_APP, windowConnections } from "./main-window-fake.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

const ID = "quark:pages";
const AT: WindowRect = { x: 252, y: 12, width: 376, height: 720 };
const MOVED: WindowRect = { x: 300, y: 40, width: 376, height: 720 };
const FILE: WindowRecording = {
  path: "/home/window-recordings/2026-11-23T17-30-12.345Z.webm",
  durationMs: 4200,
  bytes: 91_000,
};

/** The desk's recorder as the server sees it: what it was asked, and its
 * end, which the test or a stop brings. */
interface Recorder {
  readonly asked: unknown[][];
  /** Its encoder's end, by itself (its limit) or by a stop. */
  readonly made: Deferred.Deferred<WindowRecording | undefined>;
  /** Its start refused, as a capture that fails. */
  refuses: boolean;
  /** Told as its start is asked. */
  readonly startAsked: Deferred.Deferred<void>;
  /** Its start held open until this is done, when given. */
  holding?: Deferred.Deferred<void>;
  /** Runs as its start returns. */
  afterStart?: () => void;
  /** Told at its first stop, with whether its file is kept. */
  readonly stopped: Deferred.Deferred<boolean>;
  /** A stop leaves its end to the test. */
  holdsEnd: boolean;
}

const recordingDesk = (recorder: Recorder) =>
  Layer.succeed(
    WindowDesk,
    WindowDesk.of({
      capture: () => Effect.succeed(undefined),
      record: (rect) =>
        Effect.gen(function* () {
          recorder.asked.push(["record", rect]);
          yield* Deferred.succeed(recorder.startAsked, undefined);
          if (recorder.holding) yield* Deferred.await(recorder.holding);
          if (recorder.refuses) return yield* Effect.die(new Error("The recorder didn't start"));
          recorder.afterStart?.();
        }),
      recordArea: (rect) => Effect.sync(() => void recorder.asked.push(["area", rect])),
      recorded: Deferred.await(recorder.made),
      stopRecording: (keep) =>
        Effect.gen(function* () {
          recorder.asked.push(["stop", keep]);
          yield* Deferred.succeed(recorder.stopped, keep);
          // The desk answers its file either way: the server decides what is kept.
          if (!recorder.holdsEnd) yield* Deferred.succeed(recorder.made, FILE);
        }),
      keepDrafts: Effect.void,
      paint: () => Effect.void,
      startedWell: Effect.succeed(true),
      allowFrames: () => Effect.void,
      forgetFrames: () => Effect.void,
    }),
  );

const windowLayer = (home: string, recorder: Recorder) =>
  Windows.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(recordingDesk(recorder), Connections.layer, Confirmations.layer),
    ),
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
    Layer.provideMerge(onHome(home, Devices.layerWith(fakeTailscale()))),
    Layer.orDie,
  );

interface World {
  recorder: Recorder;
  windows: Windows["Service"];
  /** Matter's page answers the next request it was asked, which this returns. */
  answer: (reply: unknown) => Effect.Effect<ShellRequest>;
  /** The next request Matter's page was asked, unanswered. */
  next: Effect.Effect<ShellRequest>;
  /** The next request Matter's page was asked, and its answer, given later. */
  taken: Effect.Effect<{ request: ShellRequest; reply: (value: unknown) => void }>;
  /** The page's requests, the window's follows passed over, until it is unmarked. */
  unmarked: Effect.Effect<void>;
  /** Starts recording the window: its page marks it where `AT` is. */
  started: Effect.Effect<void>;
}

const within = <A, E>(
  options: { visible?: () => boolean; allowed?: boolean },
  body: (world: World) => Effect.Effect<A, E, Windows | Permissions | Connections | Devices>,
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("window-recording"));
    const sent = yield* Queue.unbounded<{ id: number; request: ShellRequest }>();
    const recorder: Recorder = {
      asked: [],
      made: yield* Deferred.make<WindowRecording | undefined>(),
      refuses: false,
      startAsked: yield* Deferred.make<void>(),
      stopped: yield* Deferred.make<boolean>(),
      holdsEnd: false,
    };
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
        Permissions.use((switches) => switches.setSeeWindows(options.allowed ?? true)),
      );
      const windows = yield* Windows;
      const answer = (value: unknown) =>
        Effect.map(Queue.take(sent), ({ id, request }) => {
          reply(id, value);
          return request;
        });
      const next = Effect.map(Queue.take(sent), ({ request }) => request);
      const taken = Effect.map(Queue.take(sent), ({ id, request }) => ({
        request,
        reply: (value: unknown) => reply(id, value),
      }));
      const unmarked = Effect.gen(function* () {
        for (let request = yield* next; request.action !== "unmark"; request = yield* next)
          expect(request.action).toBe("area");
      });
      const started = Effect.gen(function* () {
        const start = yield* Effect.forkChild(windows.handle({ action: "record", id: ID }));
        expect(yield* answer({ ok: true, rect: AT })).toEqual({ action: "mark", id: ID });
        expect(yield* Fiber.join(start)).toEqual({ ok: true });
      }).pipe(Effect.orDie);
      return yield* body({ recorder, windows, answer, next, taken, unmarked, started });
    }).pipe(Effect.scoped, Effect.provide(windowLayer(home, recorder)));
  });

const stop = (windows: Windows["Service"]) => windows.handle({ action: "stopRecording", id: ID });

describe("recording a window", () => {
  it.effect(
    "starts only with the switch on and Matter on screen, marks the window, records where it is and follows it as it moves",
    () =>
      Effect.gen(function* () {
        yield* within({ allowed: false }, ({ windows, recorder }) =>
          Effect.gen(function* () {
            expect(yield* windows.handle({ action: "record", id: ID })).toMatchObject({
              ok: false,
              code: "SCREENSHOT_DISABLED",
            });
            expect(recorder.asked).toEqual([]);
          }),
        );
        yield* within({ visible: () => false }, ({ windows, recorder }) =>
          Effect.gen(function* () {
            expect(yield* windows.handle({ action: "record", id: ID })).toMatchObject({
              ok: false,
              code: "MATTER_NOT_VISIBLE",
            });
            expect(recorder.asked).toEqual([]);
          }),
        );
        yield* within({}, ({ recorder, answer, started }) =>
          Effect.gen(function* () {
            yield* started;
            expect(recorder.asked).toEqual([["record", AT]]);
            // Followed from where it was marked; each move goes to the recorder.
            expect(yield* answer({ ok: true, rect: MOVED })).toEqual({
              action: "area",
              id: ID,
              rect: AT,
            });
            expect(yield* answer({ ok: true, rect: AT })).toEqual({
              action: "area",
              id: ID,
              rect: MOVED,
            });
            expect(recorder.asked).toEqual([
              ["record", AT],
              ["area", MOVED],
              ["area", AT],
            ]);
          }),
        );
      }),
  );

  it.effect(
    "one window records at a time; its stop answers its file once, and the next can start",
    () =>
      within({}, ({ windows, recorder, next, started }) =>
        Effect.gen(function* () {
          yield* started;
          expect(yield* windows.handle({ action: "record", id: "quark:notes" })).toMatchObject({
            ok: false,
            code: "RECORDING_BUSY",
          });
          expect(
            yield* windows.handle({ action: "stopRecording", id: "quark:notes" }),
          ).toMatchObject({ ok: false, code: "NOT_RECORDING" });
          expect(yield* next).toMatchObject({ action: "area" });
          expect(yield* stop(windows)).toEqual({ ok: true, recording: FILE });
          expect(recorder.asked.at(-1)).toEqual(["stop", true]);
          expect(yield* next).toEqual({ action: "unmark" });
          // Taken: nothing waits for another stop.
          expect(yield* stop(windows)).toMatchObject({ ok: false, code: "NOT_RECORDING" });
        }),
      ),
  );

  it.effect(
    "the switch turned off while it records ends it and discards its file, and its stop says why",
    () =>
      within({}, ({ windows, recorder, next, started }) =>
        Effect.gen(function* () {
          yield* started;
          yield* next;
          yield* Effect.orDie(Permissions.use((switches) => switches.setSeeWindows(false)));
          expect(yield* next).toEqual({ action: "unmark" });
          expect(recorder.asked.at(-1)).toEqual(["stop", false]);
          expect(yield* stop(windows)).toMatchObject({ ok: false, code: "SCREENSHOT_DISABLED" });
        }),
      ),
  );

  it.effect(
    "a pairing sheet shown while it records ends it and discards its file, and its stop says why",
    () =>
      within({}, ({ windows, recorder, next, started }) =>
        Effect.gen(function* () {
          yield* started;
          yield* next;
          const page = (yield* Connections).window();
          if (!page) throw new Error("No window connected");
          yield* Devices.use((devices) => devices.sheet(page, ADD_SHEET, true));
          expect(yield* next).toEqual({ action: "unmark" });
          expect(recorder.asked.at(-1)).toEqual(["stop", false]);
          expect(yield* stop(windows)).toMatchObject({ ok: false, code: "PAIRING_LINK_SHOWN" });
        }),
      ),
  );

  it.effect.each([
    ["minimized or behind a tab", { ok: true, ended: "hidden" }, "hidden"],
    ["stopped by the person", { ok: true, ended: "stopped" }, "person"],
  ] as const)("a window %s ends it and keeps what was captured", ([, said, ended]) =>
    within({}, ({ windows, recorder, answer, next, started }) =>
      Effect.gen(function* () {
        yield* started;
        yield* answer(said);
        expect(yield* next).toEqual({ action: "unmark" });
        expect(recorder.asked.at(-1)).toEqual(["stop", true]);
        expect(yield* stop(windows)).toEqual({ ok: true, recording: { ...FILE, ended } });
      }),
    ),
  );

  it.effect("at its bounds the recorder ends by itself, and its stop answers what it made", () =>
    within({}, ({ windows, recorder, next, started }) =>
      Effect.gen(function* () {
        yield* started;
        yield* next;
        yield* Deferred.succeed(recorder.made, FILE);
        expect(yield* next).toEqual({ action: "unmark" });
        expect(recorder.asked.some(([what]) => what === "stop")).toBe(false);
        expect(yield* stop(windows)).toEqual({ ok: true, recording: { ...FILE, ended: "limit" } });
      }),
    ),
  );

  it.effect("a recorder that doesn't start unmarks the window and leaves room for another", () =>
    within({}, ({ windows, recorder, answer, next, started }) =>
      Effect.gen(function* () {
        recorder.refuses = true;
        const start = yield* Effect.forkChild(windows.handle({ action: "record", id: ID }));
        yield* answer({ ok: true, rect: AT });
        expect(yield* Fiber.join(start)).toMatchObject({ ok: false, code: "RECORDING_FAILED" });
        expect(yield* next).toEqual({ action: "unmark" });
        recorder.refuses = false;
        yield* started;
      }),
    ),
  );

  // However far its start had gone: the recording it began ends, its file
  // discarded, its window unmarked, and the next start works.
  it.effect.each(["during the mark's ask", "during the desk's start", "just after it"] as const)(
    "a start cancelled %s leaves no recording, no file and no mark",
    (point) =>
      within({}, ({ windows, recorder, taken, unmarked, started }) =>
        Effect.gen(function* () {
          const start = yield* Effect.forkChild(windows.handle({ action: "record", id: ID }));
          const cancel = () => start.interruptUnsafe();
          if (point === "during the desk's start") recorder.holding = yield* Deferred.make<void>();
          if (point === "just after it") recorder.afterStart = cancel;
          const mark = yield* taken;
          expect(mark.request).toEqual({ action: "mark", id: ID });
          if (point === "during the mark's ask") cancel();
          mark.reply({ ok: true, rect: AT });
          if (recorder.holding) {
            yield* Deferred.await(recorder.startAsked);
            cancel();
            yield* Deferred.succeed(recorder.holding, undefined);
          }
          yield* Fiber.await(start);
          yield* unmarked;
          // Its recorder ended, and what it made isn't kept.
          expect(recorder.asked).toEqual([
            ["record", AT],
            ["stop", false],
          ]);
          expect(yield* stop(windows)).toMatchObject({ ok: false });
          recorder.holding = undefined;
          recorder.afterStart = undefined;
          yield* started;
        }),
      ),
  );

  it.effect("a mark the page didn't answer in time is taken off", () =>
    within({}, ({ windows, next }) =>
      Effect.gen(function* () {
        const start = yield* Effect.forkChild(windows.handle({ action: "record", id: ID }));
        expect(yield* next).toEqual({ action: "mark", id: ID });
        yield* TestClock.adjust("10 seconds");
        expect(yield* Fiber.join(start)).toMatchObject({ ok: false, code: "MATTER_NOT_VISIBLE" });
        expect(yield* next).toEqual({ action: "unmark" });
      }),
    ),
  );

  it.effect(
    "the switch turned off as its recorder ends, after the stop won, still discards its file",
    () =>
      within({}, ({ windows, recorder, next, started }) =>
        Effect.gen(function* () {
          yield* started;
          yield* next;
          recorder.holdsEnd = true;
          const stopping = yield* Effect.forkChild(stop(windows));
          expect(yield* Deferred.await(recorder.stopped)).toBe(true);
          yield* Effect.orDie(Permissions.use((switches) => switches.setSeeWindows(false)));
          yield* Deferred.succeed(recorder.made, FILE);
          expect(yield* Fiber.join(stopping)).toMatchObject({
            ok: false,
            code: "SCREENSHOT_DISABLED",
          });
          expect(recorder.asked.at(-1)).toEqual(["stop", false]);
        }),
      ),
  );
});

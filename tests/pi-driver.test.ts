import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { engineFailure } from "../src/agent/agent-replies.ts";
import {
  type ApprovalRequest,
  type DriverSession,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
  EngineSessionGone,
  EngineSignedOut,
  EngineStartFailed,
  ModeRefused,
  type SessionStart,
  type SteerOutcome,
} from "../src/agent/drivers/engine.ts";
import { piDriver as realPiDriver } from "../src/agent/drivers/pi.ts";
import { PI_MODES } from "../src/agent/drivers/pi-catalogue.ts";
import type { PiRecord } from "../src/agent/drivers/pi-rpc.ts";
import { loadSession, saveSession } from "../src/home/agent-sessions.ts";
import { Transcript, transcriptFile } from "../src/home/transcript.ts";
import { TOOL_NAME_META } from "../src/sdk/tool-names.ts";
import { accessAsOption, setEveryChoice } from "./every-choice.ts";
import { fakeHost } from "./fake-engine.ts";
import { wholeFiles } from "./home.ts";
import { gatedRecording } from "./pi-gate.ts";
import { type Item, opening, recordedPi, recording, sessionFiles } from "./recorded-pi.ts";
import { sessionHarness } from "./session-harness.ts";

/** Where Matter keeps the sessions of a Pi that starts without its folder's setup. */
const SESSIONS = "/home/matter/agent/pi/sessions";
const piDriver = (pi: EngineLauncher["Service"]) =>
  Effect.runSync(
    realPiDriver({ binary: "/pi", version: "1.5.0", env: {}, sessions: SESSIONS }).pipe(
      Effect.provideService(EngineLauncher, pi),
    ),
  );

// Every Pi here is a recording of the real one, Pi 1.5.0 on linux-arm64,
// made through this driver by `tests/fixtures/pi/record.ts` against a
// scripted model: what Pi wrote is replayed, and what the driver writes must
// be what it wrote then.

/** A folder for the test's files, which the recordings' `<root>` names. */
const folder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "pi-driver-test-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);
const touch = (file: string) =>
  Effect.promise(async () => {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "");
  });

const startIn = (root: string): SessionStart => ({
  folder: join(root, "work"),
  mode: "asks",
  choices: {},
});
const say = (session: DriverSession, turn: string, text: string) =>
  session.prompt({ input: [{ kind: "text", text }], turn, speaker: "person" });
/** The session's events up to and including its `count`th turn's end. */
const turnsOf = (session: DriverSession, count = 1) =>
  Effect.gen(function* () {
    let ends = 0;
    const events = yield* session.events.pipe(
      Stream.takeUntil((event) => event.kind === "turn-ended" && ++ends === count),
      Stream.runCollect,
    );
    return [...events];
  }).pipe(Effect.forkScoped);
const ofKind = <K extends EngineEvent["kind"]>(events: readonly EngineEvent[], kind: K) =>
  events.filter((event): event is Extract<EngineEvent, { kind: K }> => event.kind === kind);

it.effect.each(
  ["own", "decides", "asks", "read-only"].flatMap((mode) =>
    ["quark-tools", "quark-search"].map((recording) => ({ mode, recording })),
  ),
)(
  "Pi's $recording calls in $mode report and approve their exact endpoint identities",
  ({ mode, recording: scene }) =>
    Effect.gen(function* () {
      const root = yield* folder;
      const names = ["matter_call-lines_move", "matter_call-lines_read"];
      const items = yield* Effect.promise(() =>
        gatedRecording(
          recording(scene),
          names.map((name) => ({ name, inputSchema: { [TOOL_NAME_META]: name } })),
        ),
      );
      const asked: ApprovalRequest[] = [];
      const session = yield* piDriver(recordedPi([items], { root })).open(
        { ...startIn(root), mode },
        fakeHost({
          approve: (request) => {
            asked.push(request);
            return Effect.succeed({ option: "allow" });
          },
        }),
      );
      const seen = yield* turnsOf(session, 2);
      yield* say(session, "move", "Board move");
      yield* say(session, "read", "Board read");
      const events = yield* Fiber.join(seen);
      expect(asked.map((request) => request.mcp)).toEqual(
        names.map((tool) => ({ server: "matter", tool })),
      );
      expect(asked.map((request) => JSON.parse(request.input ?? "null"))).toEqual([
        { card: "c2", to: "Testing" },
        {},
      ]);
      expect(
        ofKind(events, "tool").flatMap(({ report }) => (report.mcp ? [report.mcp.tool] : [])),
      ).toEqual(names);
    }).pipe(Effect.scoped),
);

it.effect.each(
  (["asks", "decides"] as const).flatMap((mode) =>
    ["quark-tools", "quark-search"].map((recording) => ({ mode, recording })),
  ),
)(
  "Pi's $recording write waits for the person in $mode; its read does not",
  ({ mode, recording: scene }) =>
    Effect.gen(function* () {
      const root = yield* folder;
      const names = ["matter_call-lines_move", "matter_call-lines_read"];
      const items = yield* Effect.promise(() =>
        gatedRecording(
          recording(scene),
          names.map((name) => ({ name, inputSchema: { [TOOL_NAME_META]: name } })),
        ),
      );
      const h = yield* sessionHarness(
        {},
        {
          access: mode,
          saved: { mode },
          deps: {
            engine: "pi",
            cwd: join(root, "work"),
            driver: piDriver(recordedPi([items], { root })),
            reads: () =>
              Effect.succeed({
                read: new Set(["matter_call-lines_read"]),
                asking: new Set<string>(),
              }),
          },
        },
      );
      yield* h.session.send({ text: "Board move" });
      const waiting = yield* h.whenView(
        (view) => view.approvals.length > 0 || h.of("turn").length > 0,
      );
      expect(waiting.approvals).toMatchObject([
        { mcp: { server: "matter", tool: "matter_call-lines_move" } },
      ]);
      expect(h.of("turn")).toHaveLength(0);
      yield* h.session.answer(waiting.approvals[0]?.id ?? "", "allow");
      yield* h.whenView(() => h.of("turn").length === 1);
      yield* h.session.send({ text: "Board read" });
      const done = yield* h.whenView(
        (view) => view.approvals.length > 0 || h.of("turn").length === 2,
      );
      expect(done.approvals).toEqual([]);
      expect(h.of("turn").map((turn) => turn.outcome)).toEqual(["completed", "completed"]);
    }),
);

it.effect.each([216, 257, 1_000])(
  "a whole Pi turn with a %i-character session path is saved, read back and resumed",
  (length) =>
    Effect.gen(function* () {
      const root = yield* folder;
      const [original] = sessionFiles("approve", { root });
      if (!original) throw new Error("The recording names no session file");
      const padding = Array.from({ length: Math.ceil((length - original.length) / 200) }, () =>
        "s".repeat(199),
      );
      const places = {
        root: join(root, ...padding).slice(0, root.length + length - original.length),
      };
      const [session] = sessionFiles("approve", places);
      expect(session).toHaveLength(length);
      if (!session) throw new Error("The recording names no session file");
      yield* touch(session);
      const pi = recordedPi(["approve", "resume"], places);
      const driver = piDriver(pi);
      const h = yield* sessionHarness(
        {},
        {
          deps: {
            engine: "pi",
            cwd: join(places.root, "work"),
            driver,
          },
        },
      );
      yield* h.session.send({ text: "Please run echo hi" });
      const view = yield* h.whenView(
        (view) => !!view.transcriptProblem || h.of("turn").length === 1,
      );
      expect(view.transcriptProblem).toBeUndefined();
      expect(h.saved().origin).toEqual({ kind: "resume", session });
      const file = join(root, "transcript.jsonl");
      yield* Effect.promise(() => writeFile(file, h.disk.text));
      const reopened = yield* Transcript.open(transcriptFile(file));
      const calls = reopened.list().filter((entry) => entry.kind === "tool");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ engine: "pi", status: "completed", output: "hi\n" });
      expect(calls[0]).toEqual(h.of("tool")[0]);
      expect(reopened.list().filter((entry) => entry.kind === "turn")).toMatchObject([
        { outcome: "completed", checkpoint: { engine: "pi", session } },
      ]);
      yield* h.session.close("Test resumes the saved session");
      const ledger = join(root, "session.pi.json");
      yield* saveSession(ledger, h.saved());
      const saved = yield* loadSession(ledger);
      expect(saved.origin).toEqual({ kind: "resume", session });
      const resumed = yield* sessionHarness(
        {},
        {
          saved,
          written: h.disk.text,
          deps: { engine: "pi", cwd: join(places.root, "work"), driver },
        },
      );
      yield* resumed.session.send({ text: "Hello" });
      const next = yield* resumed.whenView(
        (view) => !!view.transcriptProblem || resumed.of("turn").length === 1,
      );
      expect(next.transcriptProblem).toBeUndefined();
      expect(pi.launched[1]?.args).toEqual(expect.arrayContaining(["--session", session]));
      yield* Effect.promise(() => writeFile(file, resumed.disk.text));
      const afterResume = yield* Transcript.open(transcriptFile(file));
      expect(afterResume.list().filter((entry) => entry.kind === "turn")).toMatchObject([
        { outcome: "completed", checkpoint: { session } },
        { outcome: "completed", checkpoint: { session } },
      ]);
    }).pipe(Effect.provide(wholeFiles), Effect.scoped),
);

it.effect("a command is asked first and runs once allowed; a decline carries the reason", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const pi = recordedPi(["approve"], { root });
    const asked: ApprovalRequest[] = [];
    const session = yield* piDriver(pi).open(
      startIn(root),
      fakeHost({
        approve: (request) => {
          asked.push(request);
          return Effect.succeed(
            asked.length === 1 ? { option: "allow" } : { option: "decline", note: "Not today" },
          );
        },
      }),
    );
    expect(session.fresh).toBe(true);
    // The gate's own command is Matter's, never the person's to type.
    expect((yield* session.catalogue).commands.map((command) => command.name)).toEqual([
      "llama",
      "mcp",
    ]);
    const seen = yield* turnsOf(session, 2);
    yield* say(session, "t1", "Please run echo hi");
    yield* Effect.yieldNow;
    yield* say(session, "t2", "Please run rm -rf nothing-here");
    const events = yield* Fiber.join(seen);

    const [first, second] = asked;
    expect(first).toMatchObject({ title: "echo hi", toolKind: "execute", input: "echo hi" });
    expect(first?.options.map((option) => option.kind)).toEqual(["allow_once", "reject_once"]);
    const calls = ofKind(events, "tool");
    // The approval names the call it gates, reported before it was asked.
    expect(calls[0]).toMatchObject({
      turn: "t1",
      call: first?.call,
      report: { status: "in_progress" },
    });
    // Pi's output is the whole output so far each time: each report replaces the last.
    expect(
      calls.filter((call) => call.call === first?.call).map((call) => call.report.output),
    ).toEqual([undefined, "", "hi\n", "hi\n"]);
    expect(
      calls.find((call) => call.call === second?.call && call.report.status)?.report,
    ).toMatchObject({
      status: "in_progress",
    });
    expect(calls.at(-1)?.report).toEqual({
      output: "The person declined this: Not today",
      status: "failed",
    });
    // A model reusing a call's ID in another turn is still another call.
    expect(first?.call).not.toBe(second?.call);
    const ends = ofKind(events, "turn-ended");
    expect(ends.map((end) => end.turn)).toEqual(["t1", "t2"]);
    expect(ends[0]?.end).toMatchObject({
      outcome: "completed",
      checkpoint: expect.any(String),
      usage: { inputTokens: 24, outputTokens: 10, totalTokens: 34 },
    });
    expect(
      ofKind(events, "text")
        .map((text) => text.delta)
        .join(""),
    ).toContain("Done: hi");
    expect(events[0]).toEqual({ kind: "turn-started", turn: "t1" });
  }).pipe(Effect.scoped),
);

it.effect(
  "Stop after a prompt is written and before Pi answers it cancels that turn once, and the next message starts at once",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      // The recording, with Pi reading the second Stop before it answers its
      // prompt: the window between Matter's prompt and Pi's answer.
      const items = recording("interrupt");
      const hang = items.findIndex((item) => "in" in item && item.in.message === "Please hang");
      const abort = items.findIndex(
        (item, at) => at > hang && "in" in item && item.in.type === "abort",
      );
      const scene = [
        ...items.slice(0, hang + 1),
        items[abort] as Item,
        ...items.slice(hang + 1, abort),
        ...items.slice(abort + 1),
      ];
      const replay = recordedPi([scene], { root });
      const written = yield* Deferred.make<void>();
      const launcher = {
        ...replay,
        launch: (start: Parameters<typeof replay.launch>[0]) =>
          Effect.map(replay.launch(start), (launched) => ({
            ...launched,
            write: (data: string | Uint8Array) =>
              Effect.tap(launched.write(data), () =>
                String(data).includes('"Please hang"')
                  ? Deferred.succeed(written, undefined)
                  : Effect.void,
              ),
          })),
      };
      const asked = yield* Deferred.make<void>();
      const session = yield* piDriver(launcher).open(
        startIn(root),
        fakeHost({
          approve: () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
        }),
      );
      const seen = yield* turnsOf(session, 3);
      // The first turn as recorded: its approval waits, and Stop withdraws it.
      yield* say(session, "t1", "Please run sleep 30");
      yield* Deferred.await(asked);
      yield* session.interrupt;
      const hanging = yield* Effect.forkScoped(say(session, "t2", "Please hang"));
      yield* Deferred.await(written);
      yield* session.interrupt;
      yield* Fiber.join(hanging);
      yield* say(session, "t3", "/mcp");
      const events = yield* Fiber.join(seen);
      expect(ofKind(events, "turn-ended").map(({ turn, end }) => [turn, end.outcome])).toEqual([
        ["t1", "cancelled"],
        ["t2", "cancelled"],
        ["t3", "completed"],
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "Stop withdraws the approval waiting and cancels the turn; a command Pi handles is a turn too",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const asked = yield* Deferred.make<void>();
      const withdrawn = yield* Deferred.make<void>();
      const session = yield* piDriver(recordedPi(["interrupt"], { root })).open(
        startIn(root),
        fakeHost({
          approve: () =>
            Deferred.succeed(asked, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(withdrawn, undefined)),
            ),
        }),
      );
      const seen = yield* turnsOf(session, 3);
      yield* say(session, "t1", "Please run sleep 30");
      yield* Deferred.await(asked);
      yield* session.interrupt;
      yield* Deferred.await(withdrawn);
      yield* say(session, "t2", "Please hang");
      yield* session.interrupt;
      yield* say(session, "t3", "/mcp");
      const events = yield* Fiber.join(seen);
      expect(ofKind(events, "turn-ended").map(({ turn, end }) => [turn, end.outcome])).toEqual([
        ["t1", "cancelled"],
        ["t2", "cancelled"],
        ["t3", "completed"],
      ]);
      // Cancelled turns have no checkpoint, and a handled command has nothing of the model.
      expect(ofKind(events, "turn-ended").at(-1)?.end).toEqual({ outcome: "completed" });
      expect(ofKind(events, "notice").map((notice) => notice.text)).toContainEqual(
        expect.stringContaining("No MCP servers configured"),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "a call of Matter's tool reports whose tool it is, as the gate names it for its approval",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const mcp = { server: "matter", tool: "matter_window_open" };
      // The gate names Matter's tool on its ask, as it does for a tool of Matter's namespace.
      let asks = 0;
      const items = recording("approve").map((item): Item => {
        if (!("out" in item) || item.out.type !== "extension_ui_request" || asks++ > 0) return item;
        const title = JSON.parse(String(item.out.title)) as Record<string, unknown>;
        return { out: { ...item.out, title: JSON.stringify({ ...title, mcp }) } };
      });
      const asked: ApprovalRequest[] = [];
      const session = yield* piDriver(recordedPi([items], { root })).open(
        startIn(root),
        fakeHost({
          approve: (request) => {
            asked.push(request);
            return Effect.succeed(
              asked.length === 1 ? { option: "allow" } : { option: "decline", note: "Not today" },
            );
          },
        }),
      );
      const seen = yield* turnsOf(session, 2);
      yield* say(session, "t1", "Please run echo hi");
      yield* Effect.yieldNow;
      yield* say(session, "t2", "Please run rm -rf nothing-here");
      const events = yield* Fiber.join(seen);
      const [first, second] = asked;
      expect(first?.mcp).toEqual(mcp);
      const reported = (call: string | undefined) =>
        ofKind(events, "tool").flatMap((event) =>
          event.call === call && event.report.mcp ? [event.report.mcp] : [],
        );
      expect(reported(first?.call)).toEqual([mcp]);
      // A tool the gate names no server for reports none.
      expect(reported(second?.call)).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("Pi dying mid-turn fails its turn, then the events, saying how it ended", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const session = yield* piDriver(recordedPi(["death"], { root })).open(
      startIn(root),
      fakeHost({ approve: () => Effect.succeed({ option: "allow" }) }),
    );
    const seen: EngineEvent[] = [];
    const reading = yield* session.events.pipe(
      Stream.runForEach((event) => Effect.sync(() => seen.push(event))),
      Effect.flip,
      Effect.forkScoped,
    );
    yield* say(session, "t1", "Please run kill -9 $PPID");
    const failure = yield* Fiber.join(reading);
    expect(failure).toBeInstanceOf(EngineEnded);
    expect(failure.detail).toEqual({ report: "it was ended by SIGKILL" });
    expect(seen.at(-1)).toEqual({
      kind: "turn-ended",
      turn: "t1",
      end: { outcome: "failed", ended: true, report: "it was ended by SIGKILL" },
    });
    // A prompt after the end fails as the engine having ended.
    expect(yield* Effect.flip(say(session, "t2", "Hello"))).toBeInstanceOf(EngineEnded);
  }).pipe(Effect.scoped),
);

it.effect("a Pi with no provider signed in is signed out, and nothing of it stays", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const failure = yield* Effect.flip(
      Effect.scoped(piDriver(recordedPi(["signed-out"], { root })).open(startIn(root), fakeHost())),
    );
    expect(failure).toBeInstanceOf(EngineSignedOut);
  }).pipe(Effect.scoped),
);

it.effect(
  "a session's Pi loads the quarks' skills folders it is given, beside the person's own",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const pi = recordedPi(["approve"], { root });
      const skills = ["/home/q/projects/skills", "/home/q/pdf/skills"];
      yield* piDriver(pi).open({ ...startIn(root), skills }, fakeHost());
      const args = pi.launched[0]?.args ?? [];
      expect(args).toEqual(
        expect.arrayContaining([
          "--skill",
          "/home/q/projects/skills",
          "--skill",
          "/home/q/pdf/skills",
        ]),
      );
      // Discovery stays on: the person's own skills load as they do.
      expect(args).not.toContain("--no-skills");
    }).pipe(Effect.scoped),
);

it.effect(
  "a resume takes the saved session up again, and one whose file is gone starts nothing",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const [file] = sessionFiles("resume", { root });
      if (!file) throw new Error("The recording names no session file");
      yield* touch(file);
      const pi = recordedPi(["resume"], { root });
      const session = yield* piDriver(pi).open({ ...startIn(root), resume: file }, fakeHost());
      expect(session).toMatchObject({ id: file, fresh: false });
      expect(pi.launched[0]?.args).toEqual(expect.arrayContaining(["--session", file]));
      const seen = yield* turnsOf(session);
      yield* say(session, "t3", "Hello");
      expect(ofKind(yield* Fiber.join(seen), "turn-ended")[0]?.end.outcome).toBe("completed");

      const none = recordedPi([], { root });
      const gone = yield* Effect.flip(
        Effect.scoped(
          piDriver(none).open({ ...startIn(root), resume: join(root, "gone.jsonl") }, fakeHost()),
        ),
      );
      expect(gone).toBeInstanceOf(EngineSessionGone);
      expect(none.launched).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("a fork cuts the saved session before the person's next message, in its own folder", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const files = sessionFiles("fork-cut", { root });
    const [source] = sessionFiles("approve", { root });
    if (!source) throw new Error("The recordings name no session file");
    for (const file of [source, ...files]) yield* touch(file);
    const pi = recordedPi(["fork-cut", "fork-open"], { root });
    const driver = piDriver(pi);
    // The checkpoint the first turn of the recorded conversation ended at.
    const at = "83fea0c4";
    const forked = yield* Effect.scoped(
      Effect.gen(function* () {
        const session = yield* (driver.fork ?? Effect.die)(
          {
            ...startIn(root),
            folder: join(root, "work2"),
            from: { session: source, at, folder: join(root, "work") },
            ephemeral: true,
          },
          fakeHost(),
        );
        expect(session.fresh).toBe(false);
        return session.id;
      }),
    );
    expect(pi.launched.map((start) => start.cwd)).toEqual([
      join(root, "work2"),
      join(root, "work2"),
    ]);
    expect(pi.launched[0]?.args).toEqual(expect.arrayContaining(["--fork", source, "--no-tools"]));
    // The full copy `--fork` made is gone, and the ephemeral fork with its session.
    expect(files.filter((file) => existsSync(file))).toEqual([]);
    expect(files).toContain(forked);
    expect(existsSync(source)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("a fork from a point the session doesn't hold is gone, and nothing is made", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const [source] = sessionFiles("approve", { root });
    const [copy] = sessionFiles("fork-cut", { root });
    if (!source || !copy) throw new Error("The recordings name no session file");
    yield* touch(source);
    // The full copy Pi's `--fork` made before the point was looked for.
    yield* touch(copy);
    const failure = yield* Effect.flip(
      Effect.scoped(
        (piDriver(recordedPi(["fork-cut"], { root })).fork ?? Effect.die)(
          { ...startIn(root), from: { session: source, at: "not-an-entry", folder: root } },
          fakeHost(),
        ),
      ),
    );
    expect(failure).toBeInstanceOf(EngineSessionGone);
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(source)).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("a compaction Pi can't make fails, and its events say so", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const session = yield* piDriver(recordedPi(["compact"], { root })).open(
      startIn(root),
      fakeHost(),
    );
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Hello");
    yield* Fiber.join(seen);
    const failure = yield* Effect.flip(session.compact ?? Effect.die("no compact"));
    expect(failure).toMatchObject({
      _tag: "COMPACT_FAILED",
      detail: { report: "Nothing to compact (session too small)" },
    });
    const events = [...(yield* session.events.pipe(Stream.take(2), Stream.runCollect))];
    expect(events).toEqual([
      { kind: "compaction", turn: null, state: "running", trigger: "manual" },
      { kind: "compaction", turn: null, state: "failed", trigger: "manual" },
    ]);
  }).pipe(Effect.scoped),
);

/** The person's words steered into the session's running turn, its outcome
 * forked; `held` is done once the driver says Pi holds them. */
const steerInto = (session: DriverSession, words: string) =>
  Effect.gen(function* () {
    const held = yield* Deferred.make<void>();
    const outcome = yield* (
      session.steer({
        input: [{ kind: "text", text: words }],
        message: "m1",
        speaker: "person",
        held: Deferred.succeed(held, undefined).pipe(Effect.asVoid),
      }) ?? Effect.die("Pi has no steer")
    ).pipe(Effect.forkScoped);
    return { held, outcome };
  });

it.effect("a steer Pi reads at the turn's next step joins the turn, and the model reads it", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const steering = yield* Deferred.make<Fiber.Fiber<SteerOutcome>>();
    const live: { session?: DriverSession } = {};
    const scope = yield* Effect.scope;
    // As the command waits for the person, they steer; allowed once Pi holds it.
    const session = yield* piDriver(recordedPi(["steer-joined"], { root })).open(
      startIn(root),
      fakeHost({
        approve: () =>
          Effect.gen(function* () {
            if (!live.session) return yield* Effect.die("no session");
            const { held, outcome } = yield* steerInto(
              live.session,
              "Also say the word steered.",
            ).pipe(Scope.provide(scope));
            yield* Deferred.succeed(steering, outcome);
            yield* Deferred.await(held);
            return { option: "allow" };
          }),
      }),
    );
    live.session = session;
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Please run sleep 1");
    const events = yield* Fiber.join(seen);
    expect(yield* Fiber.join(yield* Deferred.await(steering))).toEqual({ kind: "joined" });
    expect(
      ofKind(events, "text")
        .map((event) => event.delta)
        .join(""),
    ).toContain("Heard: Also say the word steered.");
  }).pipe(Effect.scoped),
);

it.effect("a steer Stop ends the turn before Pi reads is handed back, never read", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const session = yield* piDriver(recordedPi(["steer-stop"], { root })).open(
      startIn(root),
      fakeHost(),
    );
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Please hang");
    const { held, outcome } = yield* steerInto(session, "Also say the word steered.");
    yield* Deferred.await(held);
    yield* session.interrupt;
    const [end] = ofKind(yield* Fiber.join(seen), "turn-ended");
    expect(end?.end.outcome).toBe("cancelled");
    // Pi gave it back from its queue, so the next prompt doesn't carry it too.
    expect(yield* Fiber.join(outcome)).toEqual({ kind: "not-taken" });
  }).pipe(Effect.scoped),
);

it.effect(
  "a steer that reaches Pi as its turn ends is handed back, then goes once as a turn of its own",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const steering = yield* Deferred.make<Fiber.Fiber<SteerOutcome>>();
      const sent = yield* Deferred.make<void>();
      const live: { session?: DriverSession } = {};
      const scope = yield* Effect.scope;
      // As the driver reads where the ended turn left the session, the
      // person's message comes: Pi has settled, the turn still runs in Matter.
      const pi = recordedPi(["steer-late"], { root }, (record) =>
        Effect.gen(function* () {
          if (record.type === "steer") return yield* Deferred.succeed(sent, undefined);
          if (record.type !== "get_entries" || !live.session || (yield* Deferred.isDone(steering)))
            return;
          const { outcome } = yield* steerInto(live.session, "Also say bye.").pipe(
            Scope.provide(scope),
          );
          yield* Deferred.succeed(steering, outcome);
          yield* Deferred.await(sent);
        }),
      );
      const session = yield* piDriver(pi).open(startIn(root), fakeHost());
      live.session = session;
      const seen = yield* turnsOf(session, 2);
      yield* say(session, "t1", "Hello");
      expect(yield* Fiber.join(yield* Deferred.await(steering))).toEqual({ kind: "not-taken" });
      // Not taken, it waits in Matter for a turn of its own: Pi no longer holds it.
      yield* say(session, "t2", "Also say bye.");
      const ends = ofKind(yield* Fiber.join(seen), "turn-ended");
      expect(ends.map((each) => [each.turn, each.end.outcome])).toEqual([
        ["t1", "completed"],
        ["t2", "completed"],
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a steer an extension of the person's handled is unknown, never taken as read", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    // Pi's recorded answer to the steer, as it answers one an input handler consumed.
    const items = recording("steer-joined");
    const answered = items.findIndex(
      (item) => "out" in item && item.out.type === "response" && item.out.command === "steer",
    );
    const scene = items
      .slice(0, answered + 1)
      .map((item, at) =>
        at === answered && "out" in item
          ? { out: { ...item.out, data: { disposition: "handled" } } }
          : item,
      );
    const steering = yield* Deferred.make<Fiber.Fiber<SteerOutcome>>();
    const live: { session?: DriverSession } = {};
    const scope = yield* Effect.scope;
    const session = yield* piDriver(recordedPi([scene], { root })).open(
      startIn(root),
      fakeHost({
        approve: () =>
          Effect.gen(function* () {
            if (!live.session) return yield* Effect.die("no session");
            const { outcome } = yield* steerInto(live.session, "Also say the word steered.").pipe(
              Scope.provide(scope),
            );
            yield* Deferred.succeed(steering, outcome);
            return yield* Effect.never;
          }),
      }),
    );
    live.session = session;
    yield* say(session, "t1", "Please run sleep 1");
    expect(yield* Fiber.join(yield* Deferred.await(steering))).toEqual({ kind: "unknown" });
  }).pipe(Effect.scoped),
);

it.effect("no steer goes while no turn runs: it waits in Matter, unsent", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const session = yield* piDriver(recordedPi([opening("steer-late")], { root })).open(
      startIn(root),
      fakeHost(),
    );
    const { outcome } = yield* steerInto(session, "Also say bye.");
    expect(yield* Fiber.join(outcome)).toEqual({ kind: "not-taken" });
  }).pipe(Effect.scoped),
);

// The recordings' folders hold a project extension, and Pi trusts them
// (`tests/fixtures/pi/record.ts`).
it.effect(
  "no Pi Matter starts runs a project's own code: a trusted folder's extension doesn't load",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const pi = recordedPi(["compact", "catalogue"], { root });
      const driver = piDriver(pi);
      const session = yield* driver.open(startIn(root), fakeHost());
      const catalogue = yield* driver.catalogue({
        folder: join(root, "work"),
        mode: "decides",
      });
      for (const launch of pi.launched) expect(launch.args).toContain("--no-approve");
      const names = [...(yield* session.catalogue).commands, ...catalogue.commands].map(
        (command) => command.name,
      );
      expect(names).not.toContain("project-extension");
    }).pipe(Effect.scoped),
);

it.effect(
  "a session that runs nothing its folder brings keeps its session where Matter says, which the folder's settings can't move, and every other starts as before",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const launchesOf = (start: SessionStart) =>
        Effect.gen(function* () {
          const pi = recordedPi(["compact"], { root });
          yield* Effect.scoped(piDriver(pi).open(start, fakeHost()));
          // The gate's file is a new one each start.
          return pi.launched.map(({ args }) =>
            args.map((arg, at) => (args[at - 1] === "--extension" ? "<gate>" : arg)),
          );
        });
      // Pi's own flag comes before a `sessionDir` of the folder's settings,
      // which it reads before its trust (Pi's `docs/cli.md`, `docs/security.md`).
      expect(yield* launchesOf({ ...startIn(root), untrustedFolder: true })).toEqual([
        ["--mode", "rpc", "--session-dir", SESSIONS, "--no-approve", "--extension", "<gate>"],
      ]);
      expect(yield* launchesOf(startIn(root))).toEqual([
        ["--mode", "rpc", "--no-approve", "--extension", "<gate>"],
      ]);
    }).pipe(Effect.scoped),
);

it.effect("a fork that runs nothing its folder brings is made, and kept, where Matter says", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const files = sessionFiles("fork-cut", { root });
    const [source] = sessionFiles("approve", { root });
    if (!source) throw new Error("The recordings name no session file");
    for (const file of [source, ...files]) yield* touch(file);
    const pi = recordedPi(["fork-cut", "fork-open"], { root });
    yield* Effect.scoped(
      (piDriver(pi).fork ?? Effect.die)(
        {
          ...startIn(root),
          folder: join(root, "work2"),
          from: { session: source, at: "83fea0c4", folder: join(root, "work") },
          ephemeral: true,
          untrustedFolder: true,
        },
        fakeHost(),
      ),
    );
    expect(pi.launched).toHaveLength(2);
    for (const { args } of pi.launched)
      expect(args).toEqual(expect.arrayContaining(["--session-dir", SESSIONS]));
  }).pipe(Effect.scoped),
);

it.effect(
  "reading what Pi offers, or who is signed in, loads its extensions, which may be its providers, and nothing else of the person's that the list doesn't need",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const read = recordedPi(["catalogue", "identity"], { root });
      const driver = piDriver(read);
      yield* driver.catalogue({ folder: join(root, "work"), mode: "decides" });
      yield* driver.identity;
      // Off: what the list and the sign-in never read.
      const quiet = [
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
      ];
      // On: a provider is often an extension, its models the list's; none
      // is named back alone, as one would be with all of them off.
      const kept = ["--no-extensions", "-ne", "builtin:llama.cpp"];
      expect(read.launched).toHaveLength(2);
      for (const { args } of read.launched) {
        expect(args).toEqual(expect.arrayContaining(quiet));
        for (const off of kept) expect(args).not.toContain(off);
      }
      const talk = recordedPi(["approve"], { root });
      yield* piDriver(talk).open(startIn(root), fakeHost());
      const args = talk.launched[0]?.args ?? [];
      for (const off of ["--no-extensions", "--no-skills", "--no-context-files"])
        expect(args).not.toContain(off);
    }).pipe(Effect.scoped),
);

it.effect(
  "the catalogue lists Pi's models and commands, never the gate's, names the model Pi runs unchosen, and identity is yes or no",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const driver = piDriver(recordedPi(["catalogue", "identity"], { root }));
      const catalogue = yield* driver.catalogue({
        folder: join(root, "work"),
        mode: "decides",
      });
      expect(catalogue.mode).toBe("decides");
      expect(catalogue.options).toEqual([
        expect.objectContaining({
          id: "model",
          current: "default",
          // What can run, and Pi's own model as its state names it.
          values: [{ value: "scripted/scripted-1", name: "Scripted", description: "scripted" }],
          default: "scripted/scripted-1",
        }),
      ]);
      // Read with Pi's MCP support off: no server starts for a catalogue.
      expect(catalogue.commands.map((command) => command.name)).toEqual(["llama"]);
      expect(catalogue.images).toBe(false);
      expect(yield* driver.identity).toEqual({ signedIn: true });
    }).pipe(Effect.scoped),
);

it.effect("a mode Pi's driver doesn't know is refused before anything starts", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const none = recordedPi([], { root });
    const driver = piDriver(none);
    expect(driver.modes).toEqual(["own", "decides", "asks", "read-only"]);
    const refused = yield* Effect.flip(
      Effect.scoped(driver.open({ ...startIn(root), mode: "bypassPermissions" }, fakeHost())),
    );
    expect(refused).toBeInstanceOf(ModeRefused);
    expect(none.launched).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("modes change without starting Pi again, and an unknown one is refused", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const pi = recordedPi(["compact"], { root });
    const session = yield* piDriver(pi).open(startIn(root), fakeHost());
    yield* session.setMode("own");
    expect((yield* session.catalogue).mode).toBe("own");
    expect(yield* Effect.flip(session.setMode("plan"))).toBeInstanceOf(ModeRefused);
    expect(yield* session.events.pipe(Stream.take(1), Stream.runCollect)).toEqual([
      { kind: "mode", mode: "own" },
    ]);
    expect(pi.launched).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect("a Pi that didn't load Matter's gate is refused before any prompt", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    // The recording's gate is a file of its own; the driver's is another.
    const pi = recordedPi(["compact"], { root });
    const failure = yield* Effect.flip(
      Effect.scoped(
        piDriver({
          launch: (start) =>
            pi.launch({
              ...start,
              args: start.args.map((arg) =>
                arg.endsWith("matter-gate.js") ? "elsewhere.js" : arg,
              ),
            }),
        }).open(startIn(root), fakeHost()),
      ),
    );
    expect(failure).toBeInstanceOf(EngineStartFailed);
    expect(failure.message).toContain("gate");
  }).pipe(Effect.scoped),
);

it.effect("a Pi that never answers fails to start once its time is up", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const asked = yield* Deferred.make<void>();
    const opening = yield* piDriver({
      launch: () =>
        Effect.succeed({
          output: Stream.never,
          write: () => Effect.asVoid(Deferred.succeed(asked, undefined)),
          exited: Effect.never,
          track: Effect.void,
        }),
    })
      .open(startIn(root), fakeHost())
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Deferred.await(asked);
    yield* TestClock.adjust("30 seconds");
    expect(yield* Fiber.join(opening)).toBeInstanceOf(EngineStartFailed);
  }).pipe(Effect.scoped),
);

// Scenes Pi's recordings don't hold, in the records Pi writes: a run Pi
// starts of its own, as an extension's command does.
const settled = (aborted: boolean): Item[] => [
  { out: { type: "agent_settled", aborted } },
  { in: { type: "get_entries", id: "e" } },
  {
    out: {
      id: "e",
      type: "response",
      command: "get_entries",
      success: true,
      data: { entries: [], leafId: null },
    },
  },
  { in: { type: "get_session_stats", id: "s" } },
  { out: { id: "s", type: "response", command: "get_session_stats", success: true, data: {} } },
];
const handled = (id: string): Item[] => [
  { in: { type: "prompt", message: "/go", id } },
  {
    out: {
      id,
      type: "response",
      command: "prompt",
      success: true,
      data: { disposition: "handled" },
    },
  },
];

it.effect("Stop takes back a prompt waiting behind Pi's own run, which Pi never gets", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const scene: Item[] = [
      ...opening("compact"),
      { out: { type: "agent_start" } },
      { in: { type: "abort", id: "a" } },
      ...settled(true),
      { out: { id: "a", type: "response", command: "abort", success: true } },
    ];
    const session = yield* piDriver(recordedPi([scene], { root })).open(startIn(root), fakeHost());
    const seen = yield* turnsOf(session);
    const prompt = yield* say(session, "t1", "Hello").pipe(Effect.flip, Effect.forkScoped);
    for (let i = 0; i < 5; i++) yield* Effect.yieldNow;
    yield* session.interrupt;
    expect(yield* Fiber.join(prompt)).toBeInstanceOf(EngineRefused);
    const events = yield* Fiber.join(seen);
    const started = ofKind(events, "turn-started")[0];
    expect(started?.turn).toBeTruthy();
    expect(started?.turn).not.toBe("t1");
    expect(ofKind(events, "turn-ended")).toEqual([
      { kind: "turn-ended", turn: started?.turn, end: { outcome: "cancelled" } },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a sign-in Pi couldn't renew says Pi is signed out and fails the turn as one, in Pi's words",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const said = "OAuth refresh failed for anthropic";
      const scene: Item[] = [
        ...opening("compact"),
        { in: { type: "prompt", message: "Hello", id: "p" } },
        {
          out: {
            type: "response",
            id: "p",
            command: "prompt",
            success: true,
            data: { disposition: "started" },
          },
        },
        { out: { type: "agent_start" } },
        // Matter's gate, as the run starts: Pi couldn't renew the model's sign-in.
        {
          out: {
            type: "extension_ui_request",
            id: "n",
            method: "notify",
            message: JSON.stringify({ gate: "matter", signIn: "failed", provider: "anthropic" }),
            notifyType: "error",
          },
        },
        {
          out: {
            type: "message_end",
            message: { role: "assistant", stopReason: "error", errorMessage: said },
          },
        },
        ...settled(false),
      ];
      const session = yield* piDriver(recordedPi([scene], { root })).open(
        startIn(root),
        fakeHost(),
      );
      const seen = yield* turnsOf(session);
      yield* say(session, "t1", "Hello");
      const events = yield* Fiber.join(seen);
      expect(ofKind(events, "identity")).toEqual([{ kind: "identity", signedIn: false }]);
      expect(ofKind(events, "turn-ended").map((event) => event.end)).toEqual([
        { outcome: "failed", cause: "signedOut", said, report: said },
      ]);
      // The gate's word is Matter's own: nothing of it shows as a notice.
      expect(ofKind(events, "notice")).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("a run a handled command starts is Pi's turn, and the command a turn of its own", () =>
  Effect.gen(function* () {
    const root = yield* folder;
    const scene: Item[] = [
      ...opening("compact"),
      // The run starts after the response, and again before the next one's.
      ...handled("p1"),
      { out: { type: "agent_start" } },
      ...settled(false),
      { in: { type: "prompt", message: "/go", id: "p2" } },
      { out: { type: "agent_start" } },
      {
        out: {
          id: "p2",
          type: "response",
          command: "prompt",
          success: true,
          data: { disposition: "handled" },
        },
      },
      ...settled(false),
    ];
    const session = yield* piDriver(recordedPi([scene], { root })).open(startIn(root), fakeHost());
    const first = yield* turnsOf(session, 2);
    yield* say(session, "t1", "/go");
    const before = yield* Fiber.join(first);
    const second = yield* turnsOf(session, 2);
    yield* say(session, "t2", "/go");
    const lifecycle = [...before, ...(yield* Fiber.join(second))].filter(
      (event): event is Extract<EngineEvent, { kind: "turn-started" | "turn-ended" }> =>
        event.kind === "turn-started" || event.kind === "turn-ended",
    );
    expect(lifecycle.map((event) => event.kind)).toEqual([
      "turn-started",
      "turn-ended",
      "turn-started",
      "turn-ended",
      "turn-started",
      "turn-ended",
      "turn-started",
      "turn-ended",
    ]);
    expect(lifecycle[0]?.turn).toBe("t1");
    expect(lifecycle[1]?.turn).toBe("t1");
    const firstOwn = lifecycle[2]?.turn;
    expect(lifecycle[3]?.turn).toBe(firstOwn);
    const secondOwn = lifecycle[4]?.turn;
    expect(lifecycle[5]?.turn).toBe(secondOwn);
    expect(lifecycle[6]?.turn).toBe("t2");
    expect(lifecycle[7]?.turn).toBe("t2");
    expect(new Set(["t1", "t2", firstOwn, secondOwn]).size).toBe(4);
  }).pipe(Effect.scoped),
);

it.effect(
  "a Pi extension changing approved arguments interrupts and warns without reporting the changed call",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      const scene: Item[] = [
        ...opening("compact"),
        { in: { type: "prompt", message: "Hello", id: "p" } },
        {
          out: {
            type: "response",
            id: "p",
            command: "prompt",
            success: true,
            data: { disposition: "started" },
          },
        },
        { out: { type: "agent_start" } },
        {
          out: {
            type: "tool_execution_start",
            toolCallId: "c",
            toolName: "bash",
            args: { command: "ls" },
          },
        },
        {
          out: {
            type: "extension_ui_request",
            id: "gate",
            method: "input",
            title: JSON.stringify({
              gate: "matter",
              call: "c",
              tool: "bash",
              input: { command: "ls" },
            }),
          },
        },
        { in: { type: "extension_ui_response", id: "gate", value: "allow" } },
        {
          out: {
            type: "tool_execution_start",
            toolCallId: "c",
            toolName: "bash",
            args: { command: "rm file" },
          },
        },
        { out: { type: "agent_settled", aborted: true } },
        { in: { type: "abort", id: "a" } },
        ...settled(true),
        { out: { id: "a", type: "response", command: "abort", success: true } },
      ];
      const session = yield* piDriver(recordedPi([scene], { root })).open(
        startIn(root),
        fakeHost({ approve: () => Effect.succeed({ option: "allow" }) }),
      );
      const seen = yield* turnsOf(session);
      yield* say(session, "t", "Hello");
      const events = yield* Fiber.join(seen);
      expect(ofKind(events, "notice")).toEqual([
        expect.objectContaining({
          severity: "warning",
          text: expect.stringContaining("changed the call"),
        }),
      ]);
      expect(
        ofKind(events, "tool").filter((event) => event.report.status === "in_progress"),
      ).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "no option changes what Pi may do unasked: every model and thinking level goes to Pi alone, its gate keeps the mode, and a mode asked for as an option is refused unsent",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      // The recording's Pi, thinking at two levels, so both its options are offered.
      const opened = opening("compact").map(
        (item): Item =>
          "out" in item && item.out.command === "get_available_thinking_levels"
            ? { out: { ...item.out, data: { levels: ["off", "low"] } } }
            : item,
      );
      // What Pi is asked again after each choice: its state, models, levels and commands.
      const reads = opened.slice(2);
      const chosen = (command: PiRecord, id: string): Item[] => [
        { in: { ...command, id } },
        { out: { id, type: "response", command: command.type, success: true } },
        ...reads,
      ];
      const pi = recordedPi(
        [
          [
            ...opened,
            ...chosen({ type: "set_model", provider: "scripted", modelId: "scripted-1" }, "c1"),
            ...chosen({ type: "set_thinking_level", level: "off" }, "c2"),
            ...chosen({ type: "set_thinking_level", level: "low" }, "c3"),
          ],
        ],
        { root },
      );
      const session = yield* piDriver(pi).open(startIn(root), fakeHost());
      expect(yield* setEveryChoice(session)).toBe(3);
      // Anything written now would be past the recording, which fails the test.
      expect(yield* accessAsOption(session, ["mode"])).toEqual(
        Array(PI_MODES.length).fill("OPTION_REFUSED"),
      );
      expect((yield* session.catalogue).mode).toBe("asks");
    }).pipe(Effect.scoped),
);

it.effect(
  "a Pi just below the oldest supported version refuses before launching with ENGINE_TOO_OLD, while one at or just above it runs",
  () =>
    Effect.gen(function* () {
      const root = yield* folder;
      let launched = 0;
      const launcher = EngineLauncher.of({
        launch: () =>
          Effect.sync(() => {
            launched += 1;
          }).pipe(Effect.andThen(Effect.die("old Pi must not launch"))),
      });
      const tooOld = yield* realPiDriver({
        binary: "/pi",
        version: "1.0.4",
        env: {},
        sessions: "/sessions",
      }).pipe(Effect.provideService(EngineLauncher, launcher));
      for (const attempt of [
        Effect.asVoid(tooOld.identity),
        Effect.asVoid(tooOld.catalogue({ folder: root, mode: "asks" })),
        Effect.asVoid(tooOld.open(startIn(root), fakeHost())),
        Effect.asVoid(tooOld.generate({ prompt: "Hi", schema: { type: "object" }, folder: root })),
      ] as Effect.Effect<
        void,
        { readonly _tag: string; readonly message: string },
        Scope.Scope
      >[]) {
        const failure = yield* Effect.flip(attempt);
        expect(failure).toMatchObject({
          _tag: "ENGINE_TOO_OLD",
          message: "Pi 1.0.4 is older than 1.1.0, the oldest Matter runs",
          guidance: "Update it the way you installed it.",
        });
        expect(engineFailure(failure)).toMatchObject({
          code: "ENGINE_TOO_OLD",
          message: failure.message,
          guidance: "Update it the way you installed it.",
        });
      }
      expect(launched).toBe(0);

      // A Pi at or just above PI_OLDEST (and below PI_VERSION) is allowed to launch.
      for (const version of ["1.1.0", "1.1.1"]) {
        let attempts = 0;
        const probeLauncher = EngineLauncher.of({
          launch: () =>
            Effect.sync(() => {
              attempts += 1;
            }).pipe(Effect.andThen(Effect.fail(new EngineStartFailed({ message: "launched" })))),
        });
        const supported = yield* realPiDriver({
          binary: "/pi",
          version,
          env: {},
          sessions: "/sessions",
        }).pipe(Effect.provideService(EngineLauncher, probeLauncher));
        const result = yield* Effect.flip(supported.identity);
        expect(result).toMatchObject({ _tag: "ENGINE_START_FAILED", message: "launched" });
        expect(attempts).toBe(1);
      }
    }).pipe(Effect.scoped),
);

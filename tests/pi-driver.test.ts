import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { engineFailure } from "../src/agent/agent-replies.ts";
import {
  type ApprovalRequest,
  type DriverSession,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineSessionGone,
  EngineSignedOut,
  EngineStartFailed,
  type Launch,
  ModeRefused,
  type SessionStart,
  type SteerOutcome,
} from "../src/agent/drivers/engine.ts";
import { piDriver as realPiDriver } from "../src/agent/drivers/pi.ts";
import { PI_MODES } from "../src/agent/drivers/pi-catalogue.ts";
import { PI_GATE_COMMAND } from "../src/agent/drivers/pi-gate.ts";
import type { PiRecord } from "../src/agent/drivers/pi-rpc.ts";
import { TOOL_NAME_META } from "../src/sdk/tool-names.ts";
import { accessAsOption, setEveryChoice } from "./every-choice.ts";
import { fakeHost } from "./fake-engine.ts";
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

it.effect.each([
  { mode: "asks", recording: "quark-tools" },
  { mode: "decides", recording: "quark-search" },
] as const)(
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

// Scenes Pi's recordings don't hold, in the records Pi writes.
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

it.effect.each([
  { other: false, provider: "scripted" },
  { other: true, provider: "local" },
])("Pi renewal failed with another provider available: $other", ({ other, provider }) =>
  Effect.gen(function* () {
    const root = yield* folder;
    const said = "OAuth refresh failed for scripted";
    const second = { provider, id: "second", input: ["text", "image"] };
    const opened = opening("compact").map((item): Item => {
      if (!("out" in item) || item.out.command !== "get_available_models") return item;
      const models = [{ provider: "scripted", id: "scripted-1" }, second];
      return { out: { ...item.out, data: { models } } };
    });
    const scene: Item[] = [
      ...opened,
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
          message: JSON.stringify({ gate: "matter", signIn: "failed", provider: "scripted" }),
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
    if (other)
      scene.push(
        { in: { type: "set_model", provider, modelId: second.id, id: "choice" } },
        { out: { id: "choice", type: "response", command: "set_model", success: true } },
        ...opened
          .slice(2)
          .map(
            (item): Item =>
              "out" in item && item.out.command === "get_state"
                ? { out: { ...item.out, data: { model: second } } }
                : item,
          ),
      );
    const session = yield* piDriver(recordedPi([scene], { root })).open(startIn(root), fakeHost());
    const seen = yield* turnsOf(session);
    yield* say(session, "t1", "Hello");
    const events = yield* Fiber.join(seen);
    expect(ofKind(events, "identity")).toEqual(
      other ? [] : [{ kind: "identity", signedIn: false }],
    );
    expect(ofKind(events, "turn-ended").map((event) => event.end)).toEqual([
      {
        outcome: "failed",
        cause: "signedOut",
        said,
        report: said,
        ...(other ? { signInProvider: "scripted" } : {}),
      },
    ]);
    // The gate's word is Matter's own: nothing of it shows as a notice.
    expect(ofKind(events, "notice")).toEqual([]);
    if (other) {
      expect((yield* session.catalogue).images).toBe(false);
      yield* session.setOption({ id: "model", value: "local/second" });
      const switched = yield* session.catalogue;
      expect(switched.images).toBe(true);
      expect(switched.options).toContainEqual(
        expect.objectContaining({ id: "model", current: "local/second" }),
      );
    }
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

const generateInput = {
  folder: "/empty",
  prompt: "Choose",
  model: "provider/catalogue-model",
  schema: { type: "object" },
};
for (const mode of ["answer", "failed", "interrupt"] as const)
  it.effect(`Pi generation: ${mode}`, () =>
    Effect.gen(function* () {
      const output = yield* Queue.unbounded<Uint8Array>();
      const writes = yield* Queue.unbounded<Record<string, unknown>>();
      const released = yield* Deferred.make<void>();
      let launch: Launch | undefined;
      const driver = piDriver({
        launch: (spec) =>
          Effect.gen(function* () {
            launch = spec;
            yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
            return {
              output: Stream.fromQueue(output),
              exited: Effect.never,
              track: Effect.void,
              write: (bytes) =>
                Effect.gen(function* () {
                  const record = JSON.parse(String(bytes));
                  // Pi lists Matter's gate from the file its launch named.
                  const gate = spec.args[spec.args.indexOf("--extension") + 1];
                  const data =
                    record.type === "get_commands"
                      ? { commands: [{ name: PI_GATE_COMMAND, sourceInfo: { path: gate } }] }
                      : undefined;
                  if (!data) yield* Queue.offer(writes, record);
                  yield* Queue.offer(
                    output,
                    Buffer.from(
                      `${JSON.stringify({ type: "response", id: record.id, success: true, ...(data ? { data } : {}) })}\n`,
                    ),
                  );
                }),
            };
          }),
      });
      const fiber = yield* Effect.forkScoped(driver.generate(generateInput));
      const prompt = yield* Queue.take(writes);
      expect(prompt.type).toBe("prompt");
      expect(prompt.message).toContain(JSON.stringify(generateInput.schema));
      expect(launch?.args).toEqual(
        expect.arrayContaining([
          "--no-tools",
          "--no-extensions",
          "--no-skills",
          "--no-mcp",
          "--no-session",
          "--no-approve",
          "--model",
          generateInput.model,
        ]),
      );
      expect(JSON.stringify(launch)).not.toContain("Bearer");
      if (mode === "interrupt") yield* Fiber.interrupt(fiber);
      else {
        const message = {
          role: "assistant",
          content: [{ type: "text", text: "raw JSON" }],
          stopReason: mode === "failed" ? "error" : "stop",
          ...(mode === "failed" ? { errorMessage: "429 rate limit exceeded" } : {}),
        };
        yield* Queue.offer(
          output,
          Buffer.from(
            `${JSON.stringify({ type: "message_end", message })}\n${JSON.stringify({ type: "agent_end", messages: [message] })}\n`,
          ),
        );
        // A failure in Pi's words stays a failure, even one that reads like a limit.
        const exit = yield* Fiber.await(fiber);
        if (mode === "failed")
          expect(exit).toMatchObject({
            _tag: "Failure",
            cause: {
              reasons: [
                {
                  error: { _tag: "ENGINE_REFUSED", detail: { report: "429 rate limit exceeded" } },
                },
              ],
            },
          });
        else
          expect(exit).toMatchObject({
            _tag: "Success",
            value: { kind: "text", text: "raw JSON" },
          });
      }
      yield* Deferred.await(released);
    }),
  );

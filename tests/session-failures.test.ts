import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";
import { expect, test } from "vitest";
import {
  EngineEnded,
  EngineUnreadable,
  type Prompt,
  RequestFailed,
} from "../src/agent/drivers/engine.ts";
import { loggedAccount, turnFailure } from "../src/agent/engine-failures.ts";
import { CHECKPOINT_MS } from "../src/agent/engine-session.ts";
import { Transcript } from "../src/home/transcript.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { sessionHarness } from "./session-harness.ts";
import { gate } from "./session-port-helpers.ts";

it.effect(
  "an engine that dies before Matter heard its turn start leaves its message unknown, ends no turn, and says why",
  () =>
    Effect.gen(function* () {
      const prompting = yield* Queue.unbounded<Prompt>();
      const h = yield* sessionHarness({
        session: () =>
          Effect.succeed({
            prompt: (prompt) => Queue.offer(prompting, prompt).pipe(Effect.andThen(Effect.never)),
          }),
      });
      yield* h.session.send({ text: "long job" });
      const connection = yield* h.opened;
      yield* Queue.take(prompting);
      yield* connection.end("it exited with code 1");
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.delivery.state === "unknown");
      yield* h.whenEntry((entry) => entry.kind === "note" && entry.tone === "problem");
      expect(h.of("turn")).toEqual([]);
      expect((yield* h.session.view).connection).toEqual({ state: "stopped" });
      expect(h.of("note")[0]?.text).not.toContain("exited");
      expect(h.logs.some((line) => line.includes("it exited with code 1"))).toBe(true);
    }),
);

it.effect(
  "an engine that dies under a running turn fails it in the person's words, and how it ended is logged once",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "long job" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "text",
        turn: prompt.turn,
        message: "m",
        delta: "Working on it",
      });
      yield* h.whenEntry((entry) => entry.kind === "agent");
      yield* connection.end("it exited with code 1");
      yield* h.whenEntry((entry) => entry.kind === "turn");
      // Its end settles behind the turn's end it emitted.
      yield* h.whenView((view) => view.connection.state === "stopped");
      expect(h.of("turn")).toMatchObject([
        { outcome: "failed", reason: turnFailure("claude", { ended: true }) },
      ]);
      expect(h.logs.filter((line) => line.includes("it exited with code 1"))).toHaveLength(1);
      // Mid-answer, as UI test 4 found it: said once, by the turn, with no note after it.
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* h.session.send({ text: "again" });
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.text === "again");
      expect(h.of("note")).toEqual([]);
    }),
);

it.effect(
  "an engine that dies under a running turn says so once: the failed turn carries it, with no note repeating it",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "long job" });
      const connection = yield* h.opened;
      yield* Queue.take(connection.prompts);
      yield* connection.end("it exited with code 1");
      yield* h.whenEntry((entry) => entry.kind === "turn");
      yield* h.whenView((view) => view.connection.state === "stopped");
      // What the end still writes is written before the next message, in the one lane.
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* h.session.send({ text: "again" });
      yield* h.whenEntry((entry) => entry.kind === "user" && entry.text === "again");
      expect(h.of("turn")).toMatchObject([
        { outcome: "failed", reason: turnFailure("claude", { ended: true }) },
      ]);
      expect(h.of("note")).toEqual([]);
    }),
);

const reopen = (text: string) =>
  Transcript.open({
    read: Stream.suspend(() => Stream.fromIterable([text])),
    append: () => Effect.sync(() => {}),
    truncate: () => Effect.sync(() => {}),
    replace: () => Effect.sync(() => {}),
  });

it.effect(
  "an engine that exits right after it finished its turn keeps its last words and its completed turn, though a write was still under way",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "write it" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "Draft " });
      yield* h.whenEntry((entry) => entry.kind === "agent" && entry.text === "Draft ");
      const writing = yield* gate;
      h.disk.beforeAppend = writing.hold;
      const checkpoint = yield* Effect.forkScoped(TestClock.adjust(CHECKPOINT_MS));
      yield* writing.entered;
      yield* connection.emit({ kind: "text", turn: prompt.turn, message: "m", delta: "finished." });
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: { outcome: "completed" },
      });
      yield* connection.end("it exited with code 0");
      // The session reads all of it, its end too, while the write still holds.
      yield* Effect.repeat(Effect.yieldNow, { times: 50 });
      h.disk.beforeAppend = undefined;
      yield* writing.release;
      yield* Fiber.join(checkpoint);
      yield* h.whenEntry((entry) => entry.kind === "turn");
      yield* h.whenView((view) => view.connection.state === "stopped");
      const written = (yield* reopen(h.disk.text)).list();
      expect(written.filter((entry) => entry.kind === "agent")).toMatchObject([
        { text: "Draft finished." },
      ]);
      expect(written.filter((entry) => entry.kind === "turn")).toMatchObject([
        { outcome: "completed" },
      ]);
    }),
);

it.effect(
  "a model the engine couldn't reach fails the turn as the model's, in the engine's words, and the engine stays ready",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: {
          outcome: "failed",
          model: true,
          said: "Connection error.",
          report: "Connection error.",
        },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      const [turn] = h.of("turn");
      expect(turn).toMatchObject({ outcome: "failed" });
      const reason = (turn as { reason: string }).reason;
      expect(reason).toBe("The model didn't answer. Choose another model, or send again");
      expect(h.logs.some((line) => line.includes("Connection error."))).toBe(true);
      expect(reason).toContain("Choose another model");
      expect(reason).not.toContain("stopped unexpectedly");
      expect((yield* h.session.view).connection).toMatchObject({ state: "ready" });
      expect(h.of("note")).toEqual([]);
    }),
);

it.effect(
  "a sign-in the engine reports failed makes it signed out, and the turn says what the engine said and the ways on",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({ kind: "identity", signedIn: false });
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: { outcome: "failed", cause: "signedOut", said: "OAuth refresh failed for anthropic" },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      const reason = (h.of("turn")[0] as { reason: string }).reason;
      expect(reason).toBe(
        "Claude needs you to sign in again. Sign in to Claude, or pick another agent",
      );
      expect(h.logs.some((line) => line.includes("OAuth refresh failed for anthropic"))).toBe(true);
      expect(reason).toContain("sign in");
      expect(reason).toContain("another agent");
      expect((yield* h.session.view).auth).toEqual({ state: "signedOut" });
    }),
);

it.effect(
  "a turn a live engine failed for no reason it names isn't said as the engine stopping",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.send({ text: "hello" });
      const connection = yield* h.opened;
      const prompt = yield* Queue.take(connection.prompts);
      yield* connection.emit({
        kind: "turn-ended",
        turn: prompt.turn,
        end: { outcome: "failed", report: "The turn ended without a result" },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn");
      expect(h.of("turn")).toMatchObject([{ outcome: "failed", reason: turnFailure("claude") }]);
      expect(turnFailure("claude")).not.toContain("stopped unexpectedly");
      expect((yield* h.session.view).connection).toMatchObject({ state: "ready" });
    }),
);

it.effect(
  "Compact wakes an engine at rest and records the compaction; it waits for a running turn to end",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (connection) =>
          Effect.succeed({
            compact: Effect.gen(function* () {
              yield* connection.emit({
                kind: "compaction",
                turn: null,
                state: "running",
                trigger: "manual",
              });
              yield* connection.emit({ kind: "compaction", turn: null, state: "done" });
            }),
          }),
      });
      yield* h.session.send({ text: "go" });
      const first = yield* h.opened;
      const prompt = yield* Queue.take(first.prompts);
      expect(yield* Effect.flip(h.session.compact())).toMatchObject({ code: "AGENT_BUSY" });
      yield* h.finish(first, prompt.turn);
      yield* h.session.rest();
      yield* h.session.compact();
      const next = yield* h.opened;
      expect(next.start).toMatchObject({ resume: "fake-1" });
      yield* h.whenEntry((entry) => entry.kind === "compaction" && entry.state === "done");
      expect(h.of("compaction")).toMatchObject([{ state: "done", trigger: "manual" }]);
    }),
);

/** Text a failure may hold that no log may: what was sent, and a short secret. */
const SENT = "hunter2 in /home/ada/.claude/notes: how do I tell Ada?";

it.effect(
  "an engine that doesn't answer as it starts: the log says which request and what its SDK names the failure by, the person and agents read what they did",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () =>
          Effect.fail(
            new EngineUnreadable({
              message: "Claude Code didn't answer this request",
              cause: new RequestFailed({
                request: "set_model",
                cause: Object.assign(new Error(SENT), {
                  errorClass: "control_request_failed",
                  errorCode: "hunter2",
                }),
              }),
            }),
          ),
      });
      yield* Effect.ignore(h.session.open());
      const { connection } = yield* h.whenView((view) => view.connection.state === "failed");
      expect(connection).toEqual({
        state: "failed",
        problem: {
          code: "ENGINE_UNREADABLE",
          message: "Claude Code didn't answer this request",
        },
      });
      expect(h.logs.filter((each) => each.startsWith("it didn't connect"))).toEqual([
        "it didn't connect: ENGINE_UNREADABLE: Claude Code didn't answer this request\n" +
          "Because: set_model failed\n" +
          "Because: Error, control_request_failed",
      ]);
    }),
);

test("a failure's line for the log says each cause by its class, code and structured facts, never by its words", () => {
  const because = (cause: unknown) =>
    loggedAccount(new EngineUnreadable({ message: "Pi didn't answer", cause })).replace(
      "ENGINE_UNREADABLE: Pi didn't answer",
      "",
    );
  // Plain errors: a class, and the facts a system call, a JSON-RPC answer or an SDK gives them.
  expect(because(new Error(SENT))).toBe("\nBecause: Error");
  expect(
    because(
      Object.assign(new Error(SENT), {
        code: "ENOENT",
        errno: -2,
        syscall: "spawn /home/ada/.local/bin/claude",
        path: "/home/ada/.local/bin/claude",
      }),
    ),
  ).toBe("\nBecause: Error, ENOENT");
  expect(because(Object.assign(new Error(SENT), { code: -32603 }))).toBe(
    "\nBecause: Error, code -32603",
  );
  expect(
    because(
      Object.assign(new Error(SENT), {
        errorClass: "process_exited_nonzero",
        exitCode: 1,
        telemetryMessage: SENT,
      }),
    ),
  ).toBe("\nBecause: Error, process_exited_nonzero, exit code 1");
  expect(because(Object.assign(new Error(SENT), { signal: "SIGKILL" }))).toBe(
    "\nBecause: Error, SIGKILL",
  );
  // A fact that is none Matter knows isn't one, however short, nor a name that was set.
  for (const said of [SENT, "hunter2", "HUNTER2"])
    expect(
      because(
        Object.assign(new Error("no"), {
          code: said,
          signal: said,
          errorClass: said,
          exitCode: said,
          name: said,
        }),
      ),
    ).toBe("\nBecause: Error");
  // What quotes its input: its name alone.
  const json = Effect.runSync(
    Effect.flip(Effect.try({ try: () => JSON.parse(SENT), catch: (error) => error })),
  );
  expect(because(Object.assign(json as Error, { code: "EBAD" }))).toBe("\nBecause: SyntaxError");
  for (const [field, value] of [
    ["input", SENT],
    ["body", SENT],
    ["data", { text: SENT }],
    ["issues", [{ message: SENT }]],
  ] as const)
    expect(because(Object.assign(new Error(SENT), { [field]: value, code: "EBAD" }))).toBe(
      "\nBecause: Error",
    );
  const schema = Effect.runSync(
    Effect.flip(Schema.decodeUnknownEffect(Schema.Struct({ a: Schema.Number }))({ a: SENT })),
  );
  expect(because(schema)).toBe("\nBecause: SchemaError");
  // Known failures: their code, the words they were made with left out.
  expect(because(new EngineEnded({ message: SENT }))).toBe("\nBecause: ENGINE_ENDED");
  expect(because(new EngineEnded({ message: SENT, detail: { code: -32000, report: SENT } }))).toBe(
    "\nBecause: ENGINE_ENDED, code -32000",
  );
  expect(because(matterFailureOf({ code: "GONE", message: SENT }))).toBe("\nBecause: GONE");
  // A cause of a cause; said once; nothing said, nothing made up.
  expect(because(Object.assign(new TypeError("x"), { cause: new RangeError("y") }))).toBe(
    "\nBecause: TypeError\nBecause: RangeError",
  );
  const own: Error & { cause?: unknown } = new Error("round");
  own.cause = own;
  expect(because(own)).toBe("\nBecause: Error");
  for (const none of [undefined, null, {}, SENT, 7]) expect(because(none)).toBe("");
});

import { randomUUID } from "node:crypto";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { test, vi } from "vitest";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";
import {
  type CommandExit,
  commandFailure,
  commandRequest,
} from "../src/quark-host/command-protocol.ts";
import { type EndFailure, startCommand } from "../src/quark-host/owned-command.ts";
import { type CodedFailure, matterFailureOf } from "../src/sdk/coded-error.ts";

// Recorded commands exercise broker retention without finding or signalling a process.
vi.mock("../src/quark-host/owned-command.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/quark-host/owned-command.ts")>()),
  startCommand: vi.fn(),
}));
vi.mock("../src/quark-host/owned-pty.ts", async () => {
  const Effect = await import("effect/Effect");
  const Deferred = await import("effect/Deferred");
  return {
    startPty: () =>
      Effect.sync(() => {
        const outcome = Deferred.makeUnsafe<{ kind: "ended" }>();
        return {
          started: Effect.void,
          outcome,
          drained: Effect.void,
          end: Effect.sync(
            () => void Deferred.doneUnsafe(outcome, Effect.succeed({ kind: "ended" })),
          ),
          discard: Effect.void,
          read: Effect.succeed(null),
          write: () => Effect.succeed(null),
          resize: () => Effect.succeed(null),
        };
      }),
  };
});

const unverified = matterFailureOf({
  code: "PROCESS_STOP_FAILED",
  message: "The recorded group couldn't be verified gone.",
});
const unwritten = matterFailureOf({
  code: "HOME_FILE_WRITE_FAILED",
  message: "The recorded group ended, but its record couldn't be dropped.",
});

const stopCases: readonly {
  name: string;
  outcome: CommandExit | CodedFailure;
  end: Effect.Effect<void, EndFailure>;
  failure: string | undefined;
}[] = [
  {
    name: "a verified group, even after a nonzero exit",
    outcome: { kind: "exited", code: 7 },
    end: Effect.void,
    failure: undefined,
  },
  {
    name: "a verified group whose launcher failed",
    outcome: commandFailure("COMMAND_DIED", "The recorded launcher died."),
    end: Effect.void,
    failure: undefined,
  },
  {
    name: "a group whose end wasn't verified",
    outcome: unverified,
    end: Effect.fail(unverified),
    failure: "COMMAND_NOT_ENDED",
  },
  {
    name: "a group whose end couldn't be recorded",
    outcome: unwritten,
    end: Effect.fail(unwritten),
    failure: "HOME_FILE_WRITE_FAILED",
  },
];
for (const { name, outcome, end, failure } of stopCases)
  for (const release of ["output", "broker"] as const)
    it.effect(`stop remembers ${name} after ${release} closes`, () =>
      Effect.gen(function* () {
        const released = yield* Deferred.make<void>();
        const delivered = {
          stdout: yield* Deferred.make<void>(),
          stderr: yield* Deferred.make<void>(),
        };
        const settled = yield* Deferred.make<CommandExit | CodedFailure>();
        const ending = yield* Deferred.make<void>();
        const releaseEnd = yield* Deferred.make<void>();
        const finish: Effect.Effect<void, EndFailure> =
          release === "broker"
            ? Effect.andThen(Deferred.succeed(ending, undefined), Deferred.await(releaseEnd)).pipe(
                Effect.andThen(end),
              )
            : end;
        vi.mocked(startCommand).mockReturnValue(
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
            return {
              started: Effect.succeed(4242),
              outcome: settled,
              drained: Effect.asVoid(Effect.all(Object.values(delivered).map(Deferred.await))),
              end: finish,
              ended: end,
              read: (pipe: "stdout" | "stderr") =>
                Effect.as(Deferred.succeed(delivered[pipe], undefined), null),
              discardPipe: (pipe: "stdout" | "stderr") =>
                Effect.asVoid(Deferred.succeed(delivered[pipe], undefined)),
              write: () => Effect.succeed(null),
              closeInput: Effect.succeed(null),
            };
          }),
        );
        const broker = yield* makeCommandBroker(
          { node: process.execPath, entry: "unused" },
          { track: () => () => {} },
          () => Effect.void,
        );
        const command = randomUUID();
        yield* broker.receive({
          action: "start",
          command,
          file: process.execPath,
          args: [],
          options: {},
        });
        if (failure && release !== "broker")
          expect(yield* Effect.flip(broker.receive({ action: "end", command }))).toMatchObject({
            code: failure,
          });
        if (release === "broker") {
          const closing = yield* Effect.forkScoped(
            Effect.exit(Effect.uninterruptible(broker.close)),
          );
          yield* Effect.addFinalizer(() => Deferred.succeed(releaseEnd, undefined));
          yield* Deferred.await(ending);
          const late = yield* Effect.forkScoped(
            Effect.exit(broker.receive({ action: "end", command })),
          );
          expect(
            yield* Effect.flip(
              broker.receive({
                action: "start",
                command: randomUUID(),
                file: process.execPath,
                args: [],
                options: {},
              }),
            ),
          ).toMatchObject({ code: "COMMAND_ENDED" });
          yield* Deferred.succeed(releaseEnd, undefined);
          expect(yield* Fiber.join(closing)).toEqual(yield* Effect.exit(end));
          const lateResult = yield* Fiber.join(late);
          if (failure) expect(yield* Effect.flip(lateResult)).toMatchObject({ code: failure });
          else expect(lateResult).toEqual(Exit.succeed(null));
        } else {
          yield* Deferred.succeed(settled, outcome);
          expect(yield* Effect.exit(broker.exited(command))).toEqual(
            outcome instanceof Error ? Exit.fail(outcome) : Exit.succeed(outcome),
          );
          for (const pipe of ["stdout", "stderr"] as const)
            expect(yield* broker.receive({ action: "read", command, pipe })).toBeNull();
          yield* Deferred.await(released);
          expect(yield* Effect.flip(broker.exited(command))).toMatchObject({
            code: "COMMAND_CLOSED",
          });
        }
        for (let attempt = 0; attempt < 2; attempt++) {
          const stopped = yield* Effect.exit(broker.receive({ action: "end", command }));
          if (failure) {
            expect(Exit.isFailure(stopped)).toBe(true);
            expect(yield* Effect.flip(stopped)).toMatchObject({ code: failure });
          } else expect(stopped).toEqual(Exit.succeed(null));
        }
        expect(
          yield* Effect.flip(
            broker.receive({
              action: "start",
              command,
              file: process.execPath,
              args: [],
              options: {},
            }),
          ),
        ).toMatchObject({
          code: release === "broker" ? "COMMAND_ENDED" : "COMMAND_INVALID_REQUEST",
        });
      }),
    );

it.effect("stopping an ID the broker never knew fails explicitly", () =>
  Effect.gen(function* () {
    const broker = yield* makeCommandBroker(
      { node: process.execPath, entry: "unused" },
      { track: () => () => {} },
      () => Effect.void,
    );
    const failure = yield* Effect.flip(broker.receive({ action: "end", command: randomUUID() }));
    expect(failure.code).toBe("COMMAND_CLOSED");
  }),
);

it.effect(
  "the broker keeps a bounded number of ended results: an older stop is told its ID isn't known",
  () =>
    Effect.gen(function* () {
      const broker = yield* makeCommandBroker(
        { node: process.execPath, entry: "unused" },
        { track: () => () => {} },
        () => Effect.void,
      );
      /** One command, started, exited, read out and let go. */
      const ranToItsEnd = Effect.fnUntraced(function* () {
        const released = yield* Deferred.make<void>();
        const delivered = {
          stdout: yield* Deferred.make<void>(),
          stderr: yield* Deferred.make<void>(),
        };
        const settled = yield* Deferred.make<CommandExit | CodedFailure>();
        vi.mocked(startCommand).mockReturnValue(
          Effect.gen(function* () {
            yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
            return {
              started: Effect.succeed(4242),
              outcome: settled,
              drained: Effect.asVoid(Effect.all(Object.values(delivered).map(Deferred.await))),
              end: Effect.void,
              ended: Effect.void,
              read: (pipe: "stdout" | "stderr") =>
                Effect.as(Deferred.succeed(delivered[pipe], undefined), null),
              discardPipe: (pipe: "stdout" | "stderr") =>
                Effect.asVoid(Deferred.succeed(delivered[pipe], undefined)),
              write: () => Effect.succeed(null),
              closeInput: Effect.succeed(null),
            };
          }),
        );
        const command = randomUUID();
        yield* broker.receive({
          action: "start",
          command,
          file: process.execPath,
          args: [],
          options: {},
        });
        yield* Deferred.succeed(settled, { kind: "exited", code: 0 });
        yield* broker.exited(command);
        for (const pipe of ["stdout", "stderr"] as const)
          yield* broker.receive({ action: "read", command, pipe });
        yield* Deferred.await(released);
        return command;
      });
      const first = yield* ranToItsEnd();
      expect(yield* Effect.exit(broker.receive({ action: "end", command: first }))).toEqual(
        Exit.succeed(null),
      );
      let last = first;
      for (let more = 0; more < 1_000; more++) last = yield* ranToItsEnd();
      // The latest thousand are remembered; the one before them is no longer known.
      expect(yield* Effect.exit(broker.receive({ action: "end", command: last }))).toEqual(
        Exit.succeed(null),
      );
      expect(yield* Effect.flip(broker.receive({ action: "end", command: first }))).toMatchObject({
        code: "COMMAND_CLOSED",
      });
    }),
);

const command = "12345678-1234-4234-8234-123456789abc";
const start = { action: "start", command, file: "node", args: ["🌍"], options: {} };
const pty = {
  ...start,
  action: "start-pty",
  options: { cwd: "/tmp" },
  size: { cols: 80, rows: 24 },
};
const accepts = (schema: typeof commandRequest, input: unknown) =>
  Result.isSuccess(Schema.decodeUnknownResult(schema, { onExcessProperty: "error" })(input));

test("command boundary preserves strict nested fields and byte limits", () => {
  for (const value of [
    start,
    pty,
    { action: "write", command, data: "YQ==" },
    { action: "close-input", command },
    { action: "pty-write", command, data: "🌍" },
  ])
    expect(accepts(commandRequest, value)).toBe(true);
  for (const value of [
    { ...start, extra: true },
    { ...start, options: { extra: true } },
    { ...start, command: "not-a-uuid" },
    { ...start, file: "a\0b" },
    { ...start, options: { env: { "A=B": "value" } } },
    { ...pty, options: {} },
    { ...pty, size: { cols: 80, rows: 24, extra: true } },
    { action: "write", command, data: "!" },
    { action: "close-input", command, data: "YQ==" },
    { action: "pty-write", command, data: "🌍".repeat(16385) },
    { ...start, args: Array(4097).fill("") },
    { ...start, args: Array(5).fill("a".repeat(32768)) },
  ])
    expect(accepts(commandRequest, value)).toBe(false);
  expect(Schema.decodeUnknownSync(commandRequest, { onExcessProperty: "error" })(start)).toEqual(
    start,
  );
});

it.effect("a quark holds thirty-two terminals: one more is refused until one of them ends", () =>
  Effect.gen(function* () {
    const broker = yield* makeCommandBroker(
      { node: process.execPath, entry: "unused" },
      { track: () => () => {} },
      () => Effect.void,
    );
    yield* Effect.addFinalizer(() => Effect.ignore(broker.close));
    const startPty = (command: string) =>
      broker.receive({
        action: "start-pty",
        command,
        file: process.execPath,
        args: [],
        options: { cwd: process.cwd() },
        size: { cols: 80, rows: 24 },
      });
    const held = Array.from({ length: 32 }, () => randomUUID());
    for (const command of held) yield* startPty(command);
    const another = randomUUID();
    expect(yield* Effect.flip(startPty(another))).toMatchObject({ code: "PTY_LIMIT" });
    yield* broker.receive({ action: "end", command: held[0] ?? "" });
    yield* startPty(another);
    expect(yield* Effect.flip(startPty(randomUUID()))).toMatchObject({ code: "PTY_LIMIT" });
  }),
);

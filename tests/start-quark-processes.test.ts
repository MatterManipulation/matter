// startQuark runs a quark's real programs as Matter does: through Matter's own
// broker, each owned as main owns it (`ownProcess`), and each ended with the
// scope that started it. A test provides no `Processes` of its own for that.

import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scheduler from "effect/Scheduler";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { Processes } from "../src/sdk/backend/services.ts";
import { startQuark, testProcesses } from "../src/testing/index.ts";
import definition from "./fixtures/processes/src/index.ts";
import { Probe } from "./fixtures/processes/src/service.ts";

const gone = (pid: number) => {
  expect(pid).toBeGreaterThan(1);
  expect(() => process.kill(pid, 0)).toThrow();
};

for (const input of ["write", "end"] as const)
  it.live(`a pending command ${input} is interrupted without a defect`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const program = yield* Processes.command(process.execPath, [
          "-e",
          "setInterval(() => {}, 1000)",
        ]);
        const pending = yield* Effect.forkScoped(
          (input === "write" ? program.write(new Uint8Array(4 * 1024 * 1024)) : program.end).pipe(
            Effect.provideService(Scheduler.PreventSchedulerYield, true),
          ),
          { startImmediately: true },
        );
        // The registration has run, but Node's input callback hasn't had a turn.
        yield* Fiber.interrupt(pending);
        const exit = yield* Fiber.await(pending);
        expect(exit._tag === "Failure" && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      }),
    ).pipe(Effect.provide(testProcesses)),
  );

for (const mode of ["running", "reading", "exited", "twice"] as const) {
  it.effect(`testProcesses stop settles: ${mode}`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const program = yield* Processes.command(process.execPath, [
          "-e",
          mode === "exited"
            ? "process.exitCode=7"
            : "process.stdout.write('out');process.stderr.write('err');process.stdin.resume()",
        ]);
        const reading = {
          stdout: yield* Deferred.make<void>(),
          stderr: yield* Deferred.make<void>(),
        };
        const readers =
          mode === "reading"
            ? yield* Effect.forkScoped(
                Effect.all(
                  (["stdout", "stderr"] as const).map((pipe) =>
                    program[pipe].pipe(
                      Stream.decodeText(),
                      Stream.tap(() => Deferred.succeed(reading[pipe], undefined)),
                      Stream.mkString,
                    ),
                  ),
                  { concurrency: 2 },
                ),
              )
            : undefined;
        if (readers) yield* Effect.all(Object.values(reading).map(Deferred.await));
        else if (mode !== "exited") yield* program.stdout.pipe(Stream.take(1), Stream.runDrain);
        if (mode === "exited") expect(yield* program.exited).toEqual({ kind: "exited", code: 7 });
        for (let attempt = 0; attempt < (mode === "twice" ? 2 : 1); attempt++) {
          const stop = yield* Effect.forkScoped(program.stop.pipe(Effect.timeout("1 second")));
          // The real group has ended before virtual time bounds the remaining
          // reply. Advancing a clock must never race a real process's exit.
          expect(
            yield* program.exited.pipe(
              Effect.match({ onFailure: (error) => error.reason, onSuccess: (exit) => exit }),
            ),
          ).toEqual(mode === "exited" ? { kind: "exited", code: 7 } : "COMMAND_ENDED");
          yield* TestClock.adjust("1 second");
          expect((yield* Fiber.await(stop))._tag).toBe("Success");
          gone(program.pid);
        }
        if (readers) expect(yield* Fiber.join(readers)).toEqual(["out", "err"]);
      }),
    ).pipe(Effect.provide(testProcesses)),
  );
}

it.live("a quark's program runs for real under startQuark, its output read whole", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    expect(
      yield* quark.call(Probe.run, {
        pty: false,
        code: "process.stdout.write('x'.repeat(100000)+'end');process.stderr.write('said');process.exitCode=3",
      }),
    ).toEqual({ stdout: `${"x".repeat(100000)}end`, stderr: "said", code: 3 });
  }),
);

it.live("a program or PTY ends with the scope that started it, and with the run", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    // The fixture answers its program's pid once the call's scope has closed.
    for (const pty of [false, true]) gone(yield* quark.call(Probe.scoped, { pty }));
    const call = yield* Effect.forkScoped(
      quark.call(Probe.hold, { pty: false }).pipe(Effect.ignore),
    );
    const { pid } = yield* quark.until(Probe.held, (state) => state.pid > 0);
    yield* quark.restart;
    yield* Fiber.join(call);
    gone(pid);
  }),
);

it.live("a program that can't start fails as Matter's broker says", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    expect(yield* Effect.flip(quark.call(Probe.missing))).toMatchObject({
      code: "PROCESS_FAILED",
      detail: { reason: "COMMAND_NOT_FOUND" },
    });
  }),
);

it.live("a command says its program's process ID", () =>
  Effect.gen(function* () {
    const quark = yield* startQuark(definition);
    const { told, own } = yield* quark.call(Probe.pid);
    expect(own).toBeGreaterThan(0);
    expect(told).toBe(own);
  }),
);

it.live(
  "testProcesses gives a layer below the quark Matter's own programs, each ended with its scope",
  () =>
    Effect.gen(function* () {
      const pid = yield* Effect.scoped(
        Effect.gen(function* () {
          const program = yield* Processes.command(process.execPath, [
            "-e",
            "process.stdout.write(String(process.pid));process.stdin.resume()",
          ]);
          const said = yield* program.stdout.pipe(
            Stream.decodeText(),
            Stream.take(1),
            Stream.mkString,
          );
          expect(Number(said)).toBe(program.pid);
          return program.pid;
        }),
      ).pipe(Effect.provide(testProcesses));
      gone(pid);
    }),
);

const PID_SAID = /pid (\d+)\./;
for (const kind of ["command", "pty"] as const)
  it.live(`testProcesses' scope ends a ${kind} still running, started outside it`, () =>
    Effect.gen(function* () {
      const owner = yield* Scope.make();
      const processes = yield* Layer.buildWithScope(testProcesses, owner);
      const waiting = [
        process.execPath,
        ["-e", "console.log('pid ' + process.pid + '.');setInterval(() => {}, 1000)"],
      ] as const;
      const output = yield* (
        kind === "command"
          ? Effect.map(Processes.command(...waiting), ({ stdout }) => Stream.decodeText(stdout))
          : Effect.map(Processes.pty(...waiting, { cols: 80, rows: 24 }), (pty) => pty.output)
      ).pipe(Effect.provide(processes));
      // A terminal may send codes of its own around it, and in parts.
      const said = yield* output.pipe(
        Stream.scan(
          () => "",
          (before, part) => before + part,
        ),
        Stream.filter((text) => PID_SAID.test(text)),
        Stream.runHead,
      );
      const pid = Number(PID_SAID.exec(Option.getOrThrow(said))?.[1]);
      expect(pid).toBeGreaterThan(1);
      // Whatever the close does, the test leaves nothing running.
      yield* Effect.addFinalizer(() =>
        Effect.ignore(Effect.try(() => process.kill(pid, "SIGKILL"))),
      );
      const closing = yield* Effect.forkDetach(Scope.close(owner, Exit.void));
      expect(yield* Fiber.await(closing).pipe(Effect.timeoutOption("5 seconds"))).toEqual(
        Option.some(Exit.void),
      );
      gone(pid);
    }),
  );

/** All of `program`'s stdout, as text. */
const stdoutOf = (program: { readonly stdout: Stream.Stream<Uint8Array, unknown> }) =>
  program.stdout.pipe(Stream.decodeText(), Stream.mkString);

it.live("a command's input gets each write in order, and end closes it after them", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const program = yield* Processes.command(process.execPath, [
        "-e",
        "let text='';process.stdin.on('data',d=>text+=d);process.stdin.on('end',()=>process.stdout.write(text))",
      ]);
      // The middle write is more than one chunk of the wire.
      const many = "b".repeat(100_000);
      yield* program.write("a");
      yield* program.write(new TextEncoder().encode(many));
      yield* program.write("c🙂");
      yield* program.end;
      expect(yield* stdoutOf(program)).toBe(`a${many}c🙂`);
    }),
  ).pipe(Effect.provide(testProcesses)),
);

it.live("a write after end, or after its program ended, fails PROCESS_FAILED", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const ended = yield* Processes.command(process.execPath, ["-e", "process.stdin.resume()"]);
      yield* ended.end;
      expect(yield* Effect.flip(ended.write("late"))).toMatchObject({ code: "PROCESS_FAILED" });
      const gone = yield* Processes.command(process.execPath, ["-e", ""]);
      yield* Effect.all([stdoutOf(gone), gone.stderr.pipe(Stream.runDrain)], { concurrency: 2 });
      yield* gone.exited;
      expect(yield* Effect.flip(gone.write("late"))).toMatchObject({ code: "PROCESS_FAILED" });
    }),
  ).pipe(Effect.provide(testProcesses)),
);

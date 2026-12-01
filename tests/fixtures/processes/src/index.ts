import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  type Command,
  defineQuark,
  implement,
  Processes,
  type Pty,
  Quark,
  State,
} from "@matter/sdk/backend";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { Probe } from "./service.js";

const node = (code: string) => ["-e", code];
const collect = <E>(stream: Stream.Stream<string, E>) =>
  stream.pipe(
    Stream.runCollect,
    Effect.map((parts) => parts.join("")),
  );
/** A PTY's text without the terminal's control sequences, which Windows'
 * ConPTY writes before a program's own output. */
const plain = stripVTControlCharacters;
/** The first line a program writes, as plain text. */
const firstLine = <E>(stream: Stream.Stream<string, E>) =>
  stream.pipe(
    Stream.scan(
      () => "",
      (text, part: string) => text + part,
    ),
    Stream.map(plain),
    Stream.filter((text) => text.includes("\n")),
    Stream.runHead,
    Effect.map((text) => (Option.getOrUndefined(text) ?? "").split("\n")[0]?.trim() ?? ""),
  );
/** The PID a program printed as its first line. Tests end it, so only a
 * whole number with no leading zero is one, and a command's must be the one
 * its handle names (a PTY's handle names none); anything else fails with
 * what was read. */
const printedPid = (program: Command | Pty) =>
  Effect.gen(function* () {
    const line = yield* firstLine(
      "output" in program ? program.output : program.stdout.pipe(Stream.decodeText()),
    );
    const told = "pid" in program ? program.pid : undefined;
    if (!/^[1-9]\d*$/.test(line) || (told !== undefined && Number(line) !== told))
      return yield* Effect.die(
        new Error(
          `The program printed "${line}" for its PID${told === undefined ? "" : `, which its handle says is ${told}`}`,
        ),
      );
    return Number(line);
  });
const scoped = Effect.fn(function* ({ pty }: { pty: boolean }) {
  const code = "process.stdout.write(String(process.pid)+'\\n');process.stdin.resume()";
  const program = pty
    ? yield* Processes.pty(process.execPath, node(code), {
        cwd: (yield* Quark).dataDir,
        cols: 80,
        rows: 24,
      })
    : yield* Processes.command(process.execPath, node(code));
  return yield* printedPid(program);
});
export default defineQuark({
  services: [Probe],
  start: Effect.gen(function* () {
    const runScope = yield* Effect.scope;
    const held = yield* State.memory(Probe.held, { pid: 0 });
    return [
      implement(Probe, {
        held,
        hold: Effect.fn("Probe.hold")(function* ({ pty }) {
          return yield* Effect.scoped(
            Effect.gen(function* () {
              const code = node(
                "process.stdout.write(String(process.pid)+'\\n');process.stdin.resume()",
              );
              const program = pty
                ? yield* Processes.pty(process.execPath, code, { cols: 80, rows: 24 })
                : yield* Processes.command(process.execPath, code);
              const pid = yield* printedPid(program);
              yield* held.set({ pid });
              return yield* Effect.never;
            }),
          ).pipe(Effect.ensuring(held.set({ pid: 0 })));
        }),
        run: Effect.fn("Probe.run")(function* ({ code, pty, input, cols, end, cwd, env }) {
          const options = { cwd: cwd ?? (yield* Quark).dataDir, env, cols: 80, rows: 24 };
          if (pty) {
            const program = yield* Processes.pty(process.execPath, node(code), options);
            if (cols !== undefined) yield* program.resize(cols, 31);
            if (input !== undefined) yield* program.write(input);
            const stdout = plain(yield* collect(program.output));
            const exit = yield* program.exited;
            return { stdout, stderr: "", code: exit.kind === "exited" ? exit.code : -1 };
          }
          const program = yield* Processes.command(process.execPath, node(code), options);
          if (input !== undefined) yield* program.write(input);
          if (end) yield* program.end;
          const [stdout, stderr] = yield* Effect.all(
            [
              collect(program.stdout.pipe(Stream.decodeText())),
              collect(program.stderr.pipe(Stream.decodeText())),
            ],
            { concurrency: 2 },
          );
          const exit = yield* program.exited;
          return { stdout, stderr, code: exit.kind === "exited" ? exit.code : -1 };
        }),
        pid: () =>
          Effect.scoped(
            Effect.gen(function* () {
              const program = yield* Processes.command(
                process.execPath,
                node("process.stdout.write(String(process.pid))"),
              );
              const own = Number(yield* collect(program.stdout.pipe(Stream.decodeText())));
              return { told: program.pid, own };
            }),
          ),
        stop: ({ mode }) =>
          Effect.scoped(
            Effect.gen(function* () {
              const program = yield* Processes.command(
                process.execPath,
                node(
                  mode === "exited"
                    ? "process.exitCode=7"
                    : "process.stdout.write('out');process.stderr.write('err');process.stdin.resume()",
                ),
              );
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
                            Stream.tap(() => Deferred.succeed(reading[pipe], undefined)),
                            Stream.runDrain,
                          ),
                        ),
                        { concurrency: 2 },
                      ),
                    )
                  : undefined;
              if (readers) yield* Effect.all(Object.values(reading).map(Deferred.await));
              else if (mode !== "exited")
                yield* program.stdout.pipe(Stream.take(1), Stream.runDrain);
              if (mode === "exited") yield* program.exited;
              yield* program.stop;
              if (mode === "twice") yield* program.stop;
              if (readers) yield* Fiber.join(readers);
              let alive = true;
              try {
                process.kill(program.pid, 0);
              } catch {
                alive = false;
              }
              return { pid: program.pid, alive };
            }),
          ),
        limit: Effect.fn("Probe.limit")(function* ({ count }) {
          // Independent programs end together, not one after another.
          const scope = yield* Scope.fork(yield* Effect.scope, "parallel");
          const start = () =>
            Processes.command(process.execPath, node("process.stdin.resume()")).pipe(Effect.asVoid);
          for (let i = 0; i < count; i++)
            yield* start().pipe(Effect.provideService(Scope.Scope, scope));
          return yield* start().pipe(
            Effect.match({ onFailure: (error) => error.reason, onSuccess: () => "unexpected" }),
          );
        }),
        scoped,
        keep: (input) => scoped(input).pipe(Scope.provide(runScope)),
        inherited: Effect.fn("Probe.inherited")(function* () {
          return yield* Effect.sync(() =>
            execFileSync(
              process.execPath,
              ["-e", "process.stdout.write(process.env.ELECTRON_RUN_AS_NODE??'absent')"],
              { encoding: "utf8" },
            ),
          );
        }),
        crash: Effect.fn("Probe.crash")(function* () {
          return yield* Effect.sync(() => process.exit(17));
        }),
        session: Effect.fn("Probe.session")(function* ({ leftover }) {
          const program = yield* Processes.pty(
            "/bin/sh",
            [
              "-c",
              "set -m; sleep 1000 & echo job:$!; (trap '' HUP; exec sleep 1001) & echo deaf:$!; echo ready; " +
                (leftover ? "exit 4" : "wait"),
            ],
            { cols: 80, rows: 24 },
          );
          if (leftover) {
            const text = yield* collect(program.output);
            yield* program.exited;
            return text;
          }
          let text = "";
          yield* collect(
            program.output.pipe(
              Stream.takeUntil((chunk) => {
                text += chunk;
                return text.includes("ready");
              }),
            ),
          );
          return text;
        }),
        missing: Effect.fn("Probe.missing")(function* () {
          yield* Processes.command("matter-program-that-does-not-exist", []);
        }),
        unexecutable: Effect.fn("Probe.unexecutable")(function* () {
          // A file that is there, and no program anyone may run.
          const file = join((yield* Quark).dataDir, "not-a-program.txt");
          yield* Effect.sync(() => writeFileSync(file, "plain text\n", { mode: 0o644 }));
          yield* Processes.command(file, []);
        }),
      }),
    ];
  }),
});

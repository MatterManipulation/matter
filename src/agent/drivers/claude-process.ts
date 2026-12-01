import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { type EngineLauncher, endedReport, type Launched } from "./engine.ts";

/** How long `sdkProcess` waits after child exit for final stdout bytes to
 * drain (for example, a startup-failure JSON result written right before exit)
 * before cutting off a stream held open by a live descendant. */
const EXIT_DRAIN_MS = 500;

export type RunCallback = <A, E>(effect: Effect.Effect<A, E>, signal?: AbortSignal) => Promise<A>;

/** The SDK requires a synchronous process. Its pipes exist before launch;
 * the single launch fiber joins them after the launcher has recorded and
 * acquired the process. Both the launch and every pipe pump live in the
 * session scope; kill closes the process scope, including an unfinished launch.
 * No SDK callback starts a process outside the launcher. */
export function sdkProcess(
  launcher: EngineLauncher["Service"],
  scope: Scope.Closeable,
  run: RunCallback,
  options: SpawnOptions & { cwd: string },
  failed: (cause: unknown) => Effect.Effect<void>,
  ready: Effect.Effect<void>,
) {
  const events = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  let launched: Launched | undefined;
  let killed = false;
  let exitCode: number | null = null;
  const end = () => {
    killed = true;
    return run(Scope.close(scope, Exit.void));
  };
  const process: SpawnedProcess & { look(): Promise<void>; end(): Promise<void> } = {
    stdin,
    stdout,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    kill: () => {
      killed = true;
      void end();
      return true;
    },
    on: events.on.bind(events),
    once: events.once.bind(events),
    off: events.off.bind(events),
    look: () => run(launched?.track ?? Effect.void),
    end,
  };
  const drain = (pipe: PassThrough, data: Uint8Array) =>
    Effect.callback<void>((resume) => {
      if (pipe.write(data)) resume(Effect.void);
      else {
        const ready = () => resume(Effect.void);
        pipe.once("drain", ready);
        return Effect.sync(() => pipe.off("drain", ready));
      }
    });
  const launch = Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        killed = true;
        stdin.destroy();
        stdout.destroy();
      }),
    );
    launched = yield* launcher.launch({
      command: options.command,
      args: options.args,
      cwd: options.cwd,
      env: Object.fromEntries(
        Object.entries(options.env).filter(
          (pair): pair is [string, string] => pair[1] !== undefined,
        ),
      ),
    });
    const child = launched;
    yield* ready;
    yield* Stream.fromAsyncIterable(stdin, () => undefined).pipe(
      Stream.runForEach((chunk) => child.write(chunk)),
      Effect.orDie,
      Effect.forkScoped,
    );
    const output = yield* child.output.pipe(
      Stream.runForEach((chunk) => drain(stdout, chunk)),
      Effect.ensuring(Effect.sync(() => stdout.end())),
      Effect.forkScoped,
    );
    const ended = yield* child.exited;
    const report = endedReport(ended);
    // Let final stdout output finish draining into `stdout` before closing the
    // stream or signalling exit; bounded so a live descendant holding stdout
    // open cannot stall exit reporting.
    const drained = yield* Fiber.await(output).pipe(Effect.timeoutOption(EXIT_DRAIN_MS));
    if (Option.isNone(drained)) yield* Fiber.interrupt(output);
    exitCode = ended.code ?? 1;
    events.emit("exit", exitCode, ended.signal);
    // Let any attached stdout consumer (such as the SDK's readline loop reading
    // a startup-failure result) drain buffered data before `failed` can race
    // startup with a generic exit report.
    if (stdout.readableFlowing === true && !stdout.readableEnded)
      yield* Effect.callback<void>((resume) => {
        const done = () => resume(Effect.void);
        stdout.once("end", done);
        stdout.once("close", done);
        return Effect.sync(() => {
          stdout.off("end", done);
          stdout.off("close", done);
        });
      }).pipe(Effect.timeoutOption(EXIT_DRAIN_MS));
    yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));
    yield* failed(report);
  }).pipe(Scope.provide(scope));
  void run(
    launch.pipe(
      Effect.forkIn(scope),
      Effect.flatMap(Fiber.join),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (killed) return;
          const error = Cause.squash(cause);
          yield* failed(error);
          if (events.listenerCount("error") > 0) events.emit("error", error);
        }),
      ),
    ),
  );
  return process;
}

import { fork } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import { build } from "esbuild";
import type { FromEngine, ToEngine } from "../src/dictation/protocol.ts";
import { ledgerOf, ownProcess, ProcessLedger } from "../src/owned-process.ts";
import { tempFolder } from "./temp-folder.ts";

/** The real engine process and protocol, with a tiny native-library fixture:
 * no speech model or platform binary is needed to exercise its message lane. */
const engine = Effect.fn("dictationWorkerFixture")(function* (refuseInitialization = false) {
  const folder = yield* Effect.promise(() => tempFolder("dictation-worker"));
  const binding = join(folder, "node_modules/transcribe-cpp");
  const native = join(folder, "node_modules/native-engine-test");
  yield* Effect.promise(() => mkdir(join(binding, "dist"), { recursive: true }));
  yield* Effect.promise(() => mkdir(native, { recursive: true }));
  yield* Effect.promise(() =>
    writeFile(
      join(binding, "package.json"),
      JSON.stringify({
        name: "transcribe-cpp",
        type: "module",
        exports: "./dist/index.mjs",
        optionalDependencies: { "native-engine-test": "1.0.0" },
      }),
    ),
  );
  yield* Effect.promise(() =>
    writeFile(
      join(native, "package.json"),
      JSON.stringify({
        name: "native-engine-test",
        os: [process.platform],
        cpu: [process.arch],
      }),
    ),
  );
  const gate = join(folder, "load-gate");
  yield* Effect.promise(() => writeFile(gate, "waiting"));
  yield* Effect.promise(() =>
    writeFile(
      join(binding, "dist/index.mjs"),
      `
import { watch } from "node:fs";
export async function initialize() {
  if (${refuseInitialization}) throw new Error("initialization refused");
}
export class TranscribeModel {
  static async load(model) {
    await Promise.resolve();
    if (model === "bad") throw new Error("model refused");
    await new Promise((done, reject) => {
      const held = watch(${JSON.stringify(gate)}, () => { held.close(); done(); });
      held.once("error", reject);
      process.send?.({ fixture: "loading" });
    });
    return { async transcribe(pcm) {
      if (pcm[0] === -1) throw new Error("clip refused");
      return { text: "  heard " + pcm[0] + "  " };
    }};
  }
}
`,
    ),
  );
  const entry = join(folder, "engine.mjs");
  yield* Effect.promise(() =>
    build({
      entryPoints: [resolve("src/dictation/engine-process.ts")],
      outfile: entry,
      bundle: true,
      format: "esm",
      platform: "node",
      external: ["transcribe-cpp"],
      logLevel: "silent",
    }),
  );
  const messages = yield* Queue.unbounded<FromEngine>();
  const loading = yield* Deferred.make<void>();
  const exited = yield* Deferred.make<number | null>();
  const child = yield* ownProcess((leader) => {
    const child = fork(entry, [], {
      ...leader,
      execArgv: [],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    child.once("exit", (code) => Deferred.doneUnsafe(exited, Exit.succeed(code)));
    // Register before admission: the native library may answer immediately.
    child.on("message", (message: FromEngine | { fixture: "loading" }) => {
      if ("fixture" in message) Deferred.doneUnsafe(loading, Exit.void);
      else Queue.offerUnsafe(messages, message);
    });
    return child;
  });
  return {
    receive: Effect.raceFirst(
      Queue.take(messages),
      Deferred.await(exited).pipe(
        Effect.flatMap((code) =>
          Effect.die(new Error(`The engine exited before answering (${code})`)),
        ),
      ),
    ),
    loading: Deferred.await(loading),
    releaseLoad: Effect.promise(() => writeFile(gate, "release")),
    send: (...requests: ToEngine[]) =>
      Effect.sync(() => {
        for (const request of requests) child.child.send(request);
      }),
    end: Effect.sync(() => child.child.disconnect()).pipe(
      Effect.andThen(Deferred.await(exited)),
      Effect.tap((code) => Effect.sync(() => expect(code).toBe(0))),
      Effect.andThen(child.release),
    ),
  };
});

it.live("the engine serializes load and clips, and a refusal leaves the lane usable", () =>
  Effect.gen(function* () {
    const worker = yield* engine();
    expect(yield* worker.receive).toEqual({ type: "native", ok: true });
    yield* worker.send(
      { type: "transcribe", id: 1, pcm: Float32Array.of(1) },
      { type: "load", model: "bad" },
      { type: "load", model: "good" },
      { type: "transcribe", id: 2, pcm: Float32Array.of(2) },
      { type: "transcribe", id: 3, pcm: Float32Array.of(-1) },
      { type: "transcribe", id: 4, pcm: Float32Array.of(4) },
    );
    yield* worker.loading;
    yield* worker.releaseLoad;
    const received: FromEngine[] = [];
    for (let n = 0; n < 6; n++) received.push(yield* worker.receive);
    expect(received).toEqual([
      { type: "failed", id: 1, message: "no model is loaded" },
      { type: "load-failed", message: "model refused" },
      { type: "loaded" },
      { type: "heard", id: 2, text: "heard 2" },
      { type: "failed", id: 3, message: "clip refused" },
      { type: "heard", id: 4, text: "heard 4" },
    ]);
    yield* worker.end;
  }).pipe(
    Effect.provideService(
      ProcessLedger,
      ledgerOf(() => () => {}),
    ),
  ),
);

it.live("the engine keeps the native initialization refusal's words", () =>
  Effect.gen(function* () {
    const worker = yield* engine(true);
    expect(yield* worker.receive).toEqual({
      type: "native",
      ok: false,
      why: "failed",
      message: "initialization refused",
    });
    yield* worker.end;
  }).pipe(
    Effect.provideService(
      ProcessLedger,
      ledgerOf(() => () => {}),
    ),
  ),
);

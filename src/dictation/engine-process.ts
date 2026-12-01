// The dictation engine: transcribe.cpp, through its Node binding, in a
// process of its own, so a crash in native code never takes main with it.
// Main forks it with Electron as Node (`src/server/dictation-engine.ts`).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";

class NativeFailed extends Data.TaggedError("NativeFailed")<{ readonly cause: unknown }> {}
const reading = <A>(read: () => Promise<A>) =>
  Effect.tryPromise({
    try: read,
    catch: (cause) => new NativeFailed({ cause }),
  });

import type { FromEngine, ToEngine } from "./protocol.ts";

// Nothing this process starts runs Electron as Node.
delete process.env.ELECTRON_RUN_AS_NODE;

const send = (message: FromEngine) => process.send?.(message);
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Whether a build of the native library for this system is installed: the
 * binding names each platform's package as an optional dependency, and the
 * one whose `os` and `cpu` are this machine's is installed only where it is. */
function installedNative(): boolean {
  // The binding exports only for `import`, so it is resolved as one.
  const binding = fileURLToPath(import.meta.resolve("transcribe-cpp"));
  const root = join(dirname(binding), "..");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    optionalDependencies?: Record<string, string>;
  };
  const fromBinding = createRequire(binding);
  return Object.keys(manifest.optionalDependencies ?? {}).some((name) => {
    try {
      const own = JSON.parse(readFileSync(fromBinding.resolve(`${name}/package.json`), "utf8")) as {
        os?: string[];
        cpu?: string[];
      };
      return (own.os ?? []).includes(process.platform) && (own.cpu ?? []).includes(process.arch);
    } catch {
      return false;
    }
  });
}

const main = Effect.gen(function* () {
  if (!installedNative()) {
    send({
      type: "native",
      ok: false,
      why: "missing",
      message: `no build for ${process.platform}-${process.arch}`,
    });
    return;
  }
  const binding = yield* Effect.promise(() => import("transcribe-cpp"));
  const initialized = yield* Effect.result(reading(() => binding.initialize()));
  if (initialized._tag === "Failure") {
    send({ type: "native", ok: false, why: "failed", message: text(initialized.failure.cause) });
    return;
  }
  send({ type: "native", ok: true });
  let model: Awaited<ReturnType<typeof binding.TranscribeModel.load>> | undefined;
  // Node's IPC callback feeds one worker: transcription waits for model load.
  const messages = yield* Queue.unbounded<ToEngine>();
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const receive = (message: ToEngine) => {
        Queue.offerUnsafe(messages, message);
      };
      process.on("message", receive);
      return receive;
    }),
    (receive) => Effect.sync(() => process.removeListener("message", receive)),
  );
  for (;;) {
    const message = yield* Queue.take(messages);
    if (message.type === "load") {
      const loaded = yield* Effect.result(
        Effect.gen(function* () {
          model ??= yield* reading(() => binding.TranscribeModel.load(message.model));
        }),
      );
      send(
        loaded._tag === "Success"
          ? { type: "loaded" }
          : { type: "load-failed", message: text(loaded.failure.cause) },
      );
      continue;
    }
    if (!model) {
      send({ type: "failed", id: message.id, message: "no model is loaded" });
      continue;
    }
    const current = model;
    const result = yield* Effect.result(
      reading(() => current.transcribe(message.pcm, { timestamps: "none" })),
    );
    send(
      result._tag === "Success"
        ? { type: "heard", id: message.id, text: result.success.text.trim() }
        : { type: "failed", id: message.id, message: text(result.failure.cause) },
    );
  }
});

// Main ending its side ends this process.
process.on("disconnect", () => process.exit(0));
void Effect.runPromise(Effect.scoped(main));

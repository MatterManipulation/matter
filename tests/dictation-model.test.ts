import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { downloadModel } from "../src/server/dictation-model.ts";
import { STALL_MS } from "../src/updates/download.ts";

const place = Effect.acquireRelease(
  Effect.promise(async () => {
    const folder = await mkdtemp(join(tmpdir(), "dictation-model-"));
    return { folder, path: join(folder, "model", "model.gguf") };
  }),
  ({ folder }) => Effect.promise(() => rm(folder, { recursive: true })),
);
const left = (folder: string) => Effect.promise(() => readdir(join(folder, "model")));

const bytes = new TextEncoder().encode("a speech model, in three chunks");
const model = {
  url: "https://example.test/model.gguf",
  bytes: bytes.byteLength,
  sha256: createHash("sha256").update(bytes).digest("hex"),
};

/** A fetch that answers with `body` in three chunks. */
const serving =
  (body: Uint8Array, status = 200): typeof fetch =>
  async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          const third = Math.ceil(body.byteLength / 3);
          for (let at = 0; at < body.byteLength; at += third)
            controller.enqueue(body.slice(at, at + third));
          controller.close();
        },
      }),
      { status },
    );

/** A fetch whose body sends one byte, then nothing more; `waiting` settles
 * once the download asks for what never comes. */
const stalling = () => {
  let asked = () => {};
  const once = new Promise<void>((done) => {
    asked = done;
  });
  let pulls = 0;
  const get: typeof fetch = async () =>
    new Response(
      new ReadableStream(
        {
          pull(controller) {
            pulls += 1;
            if (pulls === 1) return controller.enqueue(bytes.slice(0, 1));
            asked();
            return new Promise<void>(() => {});
          },
        },
        { highWaterMark: 0 },
      ),
    );
  return { get, sent: Effect.promise(() => once) };
};

it.effect("the model is put in place only when what arrived is it", () =>
  Effect.gen(function* () {
    const { folder, path } = yield* place;
    const told: number[] = [];
    yield* downloadModel(
      path,
      (received) => Effect.sync(() => void told.push(received)),
      model,
      serving(bytes),
    );
    expect(new Uint8Array(yield* Effect.promise(() => readFile(path)))).toEqual(bytes);
    expect(yield* left(folder)).toEqual(["model.gguf"]);
    expect(told.at(-1)).toBe(bytes.byteLength);
  }),
);

it.effect("a download that isn't the model leaves nothing and says so", () =>
  Effect.gen(function* () {
    for (const body of [
      new TextEncoder().encode("a speech model, in three chunkz"),
      bytes.slice(0, 10),
    ]) {
      const { folder, path } = yield* place;
      const failure = yield* Effect.flip(
        downloadModel(path, () => Effect.void, model, serving(body)),
      );
      expect(failure).toMatchObject({ code: "DICTATION_DOWNLOAD_FAILED" });
      expect(yield* left(folder)).toEqual([]);
    }
    const { path } = yield* place;
    const refused = yield* Effect.flip(
      downloadModel(path, () => Effect.void, model, serving(bytes, 503)),
    );
    expect(refused).toMatchObject({ code: "DICTATION_DOWNLOAD_FAILED" });
  }),
);

it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a disk that refuses the file fails the download as its own failure, not the connection's",
  () =>
    Effect.gen(function* () {
      const { folder } = yield* place;
      const refusing = join(folder, "model");
      yield* Effect.promise(() => mkdir(refusing, { mode: 0o500 }));
      const failure = yield* Effect.flip(
        downloadModel(join(refusing, "model.gguf"), () => Effect.void, model, serving(bytes)),
      );
      expect(failure).toMatchObject({ code: "DICTATION_MODEL_UNSAVED" });
      expect(yield* left(folder)).toEqual([]);
    }),
);

it.effect("an interrupted download leaves nothing", () =>
  Effect.gen(function* () {
    const { folder, path } = yield* place;
    const { get, sent } = stalling();
    const downloading = yield* Effect.forkScoped(
      downloadModel(path, () => Effect.void, model, get),
      { startImmediately: true },
    );
    yield* sent;
    yield* Fiber.interrupt(downloading);
    expect(yield* left(folder)).toEqual([]);
  }),
);

it.effect("a download that receives nothing for 30 s fails, and leaves nothing", () =>
  Effect.gen(function* () {
    const { folder, path } = yield* place;
    const { get, sent } = stalling();
    const downloading = yield* Effect.forkScoped(
      Effect.flip(downloadModel(path, () => Effect.void, model, get)),
      { startImmediately: true },
    );
    yield* sent;
    yield* TestClock.adjust(STALL_MS);
    expect(yield* Fiber.join(downloading)).toMatchObject({
      code: "DICTATION_DOWNLOAD_FAILED",
      report: "nothing arrived for 30 s",
    });
    expect(yield* left(folder)).toEqual([]);
  }),
);

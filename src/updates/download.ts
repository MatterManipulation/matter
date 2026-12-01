import { stat } from "node:fs/promises";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { LazyArg } from "effect/Function";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemText } from "../sdk/errors.ts";
import { openDownload } from "./app-files.ts";
import { diskFull } from "./disk.ts";

/** How long Matter's site may say nothing, before its answer and between a
 * body's bytes: past it the read has failed, and the next check tries again. */
export const STALL_MS = 30_000;
/** How often a download in progress says how far it is. */
const PROGRESS_MS = 250;

export class UpdateDownloadFailed extends matterFailure<UpdateDownloadFailed>()(
  "UPDATE_DOWNLOAD_FAILED",
  { fields: { report: Schema.String }, message: "Matter couldn't download its update" },
) {}

/** A full disk: the one download failure the person can act on. */
class UpdateNoSpace extends matterFailure<UpdateNoSpace>()("UPDATE_NO_SPACE", {
  fields: { report: Schema.String },
  message: "There isn't enough disk space for Matter's update",
  guidance: "Free some disk space, then try again.",
}) {}

const failed = (report: string) => new UpdateDownloadFailed({ report });

/** More arrived than the file is. Not the network's failure: the same
 * bytes come again. */
class DownloadSizeWrong extends matterFailure<DownloadSizeWrong>()("DOWNLOAD_SIZE_WRONG", {
  fields: { report: Schema.String },
  message: "The download isn't the size it should be",
}) {}

/** The body ended, as it should, before the file was whole: an answer cut
 * short, or one that said it was shorter. The download stopped; the next
 * try resumes it. */
class DownloadCutShort extends matterFailure<DownloadCutShort>()("DOWNLOAD_CUT_SHORT", {
  fields: { report: Schema.String },
  message: "The download stopped before it was whole",
}) {}

/** Node refused the download's file for another reason than a full disk:
 * the disk's failure, whatever the server sent. */
class DownloadUnsaved extends matterFailure<DownloadUnsaved>()("DOWNLOAD_UNSAVED", {
  fields: { report: Schema.String },
  message: "The download couldn't be saved",
}) {}

/** `wait`, failed with `stalled` once it has taken the stall bound. The
 * clock is armed before the wait begins. */
export const unstalled = <A, E, R, E2>(
  wait: Effect.Effect<A, E, R>,
  stalled: LazyArg<E2>,
): Effect.Effect<A, E | E2, R> =>
  Effect.raceFirst(
    Effect.andThen(
      Effect.sleep(STALL_MS),
      Effect.suspend(() => Effect.fail(stalled())),
    ),
    wait,
  );

/** A request's answer and its body's reader, in the caller's scope: its end
 * stops what is still arriving, however the answer was left. The body is
 * owned in the fiber that made the request, the moment it answers: a bound
 * goes around this, never inside it, or a race could drop an answer unowned. */
export const answered = <E, R>(
  request: Effect.Effect<Response, E, R>,
): Effect.Effect<
  { response: Response; reader: ReadableStreamDefaultReader<Uint8Array> | undefined },
  E,
  R | Scope.Scope
> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const response = yield* restore(request);
      const reader = response.body?.getReader();
      if (reader)
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            Effect.tryPromise({
              try: () => reader.cancel(),
              catch: (cause) => failed(problemText(cause)),
            }),
          ),
        );
      return { response, reader };
    }),
  );

/** Reads at most `limit` bytes from `reader` as UTF-8 text; returns `undefined`
 * as soon as a chunk would pass `limit`, without buffering that chunk. Each
 * chunk read is bounded by `stalled` when provided. */
export const boundedText = <E>(options: {
  readonly reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  readonly limit: number;
  readonly onError: (cause: unknown) => E;
  readonly stalled?: LazyArg<E>;
}): Effect.Effect<string | undefined, E> =>
  Effect.gen(function* () {
    const { reader, limit, onError, stalled } = options;
    if (!reader) return "";
    const readChunk = Effect.tryPromise({ try: () => reader.read(), catch: onError });
    const next = stalled ? unstalled(readChunk, stalled) : readChunk;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let read = yield* next; !read.done; read = yield* next) {
      size += read.value.length;
      if (size > limit) return undefined;
      chunks.push(read.value);
    }
    return Buffer.concat(chunks).toString("utf8");
  });

/** How a download asks for the file: `range` names where to resume from. */
export type Get<E = UpdateDownloadFailed> = (
  url: string,
  range: string | undefined,
) => Effect.Effect<Response, E>;

/** Why Node refused an operation on the download's file: the disk's, full or not. */
const refusal = (cause: unknown) =>
  diskFull(cause)
    ? new UpdateNoSpace({ report: problemText(cause) })
    : new DownloadUnsaved({ report: problemText(cause) });

/** One of Node's operations on the download's file. */
const writing = <A>(work: () => Promise<A>) => Effect.tryPromise({ try: work, catch: refusal });

/** The bytes an earlier try left in `file`; undefined when it isn't there,
 * which an empty file is not. Read without opening it: a part already whole
 * needs nothing written. */
const left = (file: string) =>
  Effect.tryPromise({
    try: () => stat(file),
    catch: (cause) =>
      (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? undefined : refusal(cause),
  }).pipe(
    Effect.map((found): number | undefined => found.size),
    Effect.catch((refused) => (refused ? Effect.fail(refused) : Effect.succeed(undefined))),
  );

/**
 * Downloads `url` to `file`, `size` bytes of `what` (its name in the
 * reports, "Matter 2026.11.29.15"), resuming from what an earlier try
 * left there: a server that answers the range whole starts it again. Nothing
 * past `size` is written. Whether the bytes are the right ones is the
 * caller's to check once it's whole. A site that says nothing for the stall
 * bound fails it. Each failure says its cause by its code: the disk's
 * (`UPDATE_NO_SPACE`, `DOWNLOAD_UNSAVED`), a body that ended short
 * (`DOWNLOAD_CUT_SHORT`) or ran long (`DOWNLOAD_SIZE_WRONG`), or the
 * server's or connection's (`UPDATE_DOWNLOAD_FAILED`, or `get`'s own).
 * Failed or interrupted, what arrived stays in `file` for the next try to resume.
 */
export const download = Effect.fn("download")(function* <E>(options: {
  readonly url: string;
  readonly file: string;
  readonly size: number;
  readonly what: string;
  readonly get: Get<E>;
  readonly progress: (received: number) => Effect.Effect<void>;
  /** Removes what an earlier try left, to start again: false when it may
   * not be removed now (`removeInApp`), which fails the download. */
  readonly clear: (file: string) => Effect.Effect<boolean, UpdateDownloadFailed>;
}) {
  const { url, file, size, what, get, progress, clear } = options;
  const startOver = Effect.flatMap(clear(file), (cleared) =>
    cleared ? Effect.void : Effect.fail(failed(`${file} is kept, so it can't start again`)),
  );
  const found = yield* left(file);
  let have = found ?? 0;
  // Whether a file is there to add to: one an earlier try left, empty or not.
  let there = found !== undefined;
  if (have > size) {
    yield* startOver;
    have = 0;
    there = false;
  }
  yield* progress(have);
  if (have === size) return;
  const { response, reader } = yield* unstalled(
    answered(get(url, have > 0 ? `bytes=${have}-` : undefined)),
    () => failed(`the server didn't answer for ${STALL_MS / 1000} s`),
  );
  if (response.status === 206) {
    const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(response.headers.get("content-range") ?? "");
    if (Number(range?.[1]) !== have)
      return yield* failed(
        `the server resumed at ${response.headers.get("content-range")}, not ${have}`,
      );
  } else if (response.status === 200) {
    // Answered whole: what an earlier try left goes before the first byte;
    // an empty one is written from its start, never truncated.
    if (have > 0) {
      yield* startOver;
      there = false;
    }
    have = 0;
  } else return yield* failed(`the server answered ${response.status}`);
  if (!reader) return yield* failed("the server sent no body");
  // A failed close loses nothing the caller's check wouldn't refuse.
  const handle = yield* Effect.acquireRelease(
    writing(() => openDownload(file, there)),
    (opened) =>
      Effect.ignore(
        Effect.tryPromise({
          try: () => opened.close(),
          catch: (cause) => failed(problemText(cause)),
        }),
      ),
  );
  const next = unstalled(
    Effect.tryPromise({
      try: () => reader.read(),
      catch: (cause) => failed(cause instanceof Error ? cause.message : "the connection dropped"),
    }),
    () => failed(`nothing arrived for ${STALL_MS / 1000} s`),
  );
  let told = yield* Clock.currentTimeMillis;
  for (let read = yield* next; !read.done; read = yield* next) {
    const chunk = read.value;
    if (have + chunk.length > size)
      return yield* new DownloadSizeWrong({
        report: `the server sent more than ${what}'s ${size} bytes`,
      });
    yield* writing(() => handle.writeFile(chunk));
    have += chunk.length;
    const now = yield* Clock.currentTimeMillis;
    if (have < size && now - told < PROGRESS_MS) continue;
    told = now;
    yield* progress(have);
  }
  if (have !== size)
    return yield* new DownloadCutShort({
      report: `${what}'s download ended at ${have} of ${size} bytes`,
    });
}, Effect.scoped);

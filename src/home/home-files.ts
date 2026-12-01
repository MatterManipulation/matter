import { join, resolve } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as RcMap from "effect/RcMap";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { type Listeners, listeners } from "../listeners.ts";
import {
  encoded,
  type HomeFileUnreadable,
  readStored,
  type Stored,
  type Unsaved,
  writeText,
} from "./file.ts";
import { Home } from "./home.ts";

/** Work by key, one at a time for each key in the order asked, for the scope
 * it is made in: that scope's end waits for all of it. Work waiting for its
 * turn can be given up, and never starts. */
export interface Lanes {
  readonly inLane: <A, E, R>(key: string, work: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** Settles once everything asked so far, of every key, has settled. */
  readonly settled: Effect.Effect<void>;
  /** Keys currently held or waited on. */
  readonly size: Effect.Effect<number>;
}
export const makeLanes: Effect.Effect<Lanes, never, Scope.Scope> = Effect.gen(function* () {
  // A lane lives while work holds or waits for it.
  const lanes = yield* RcMap.make({ lookup: (_key: string) => Semaphore.make(1) });
  const inLane: Lanes["inLane"] = (key, work) =>
    Effect.scopedWith((scope) =>
      RcMap.get(lanes, key).pipe(
        // Only the lane is borrowed here; work keeps its caller's resource scope.
        Scope.provide(scope),
        Effect.flatMap((lane) => lane.withPermits(1)(work)),
      ),
    );
  const settled = RcMap.keys(lanes).pipe(
    Effect.flatMap((keys) =>
      Effect.forEach(keys, (key) => inLane(key, Effect.void), {
        concurrency: "unbounded",
        discard: true,
      }),
    ),
  );
  yield* Effect.addFinalizer(() => settled);
  return {
    inLane,
    settled,
    size: Effect.map(RcMap.keys(lanes), (keys) => Array.from(keys).length),
  };
});

/**
 * The files of Matter's home, each in its format. A path is the file's place
 * in the home; a file, for the formats that name their files whole (a
 * conversation's, an agent's), is its full path. Every write to one file
 * takes that file's lane (`Lanes`), whichever owner asks, however it names
 * it. A write that waits for its turn can be given up, and writes nothing;
 * one whose turn came finishes. Closing the home waits for every write asked.
 */
export class HomeFiles extends Context.Service<
  HomeFiles,
  {
    /** What the file holds, or nothing when there is none. */
    readonly read: <T>(
      path: string,
      format: Stored<T>,
    ) => Effect.Effect<T | undefined, HomeFileUnreadable>;
    /** Writes `value` whole. One that doesn't fit `format` changes nothing. */
    readonly write: <T>(
      path: string,
      format: Stored<T>,
      value: NoInfer<T>,
    ) => Effect.Effect<void, Unsaved>;
    /** `read`, of a file named whole. */
    readonly readFile: <T>(
      file: string,
      format: Stored<T>,
    ) => Effect.Effect<T | undefined, HomeFileUnreadable>;
    /** `write`, of a file named whole. */
    readonly writeFile: <T>(
      file: string,
      format: Stored<T>,
      value: NoInfer<T>,
    ) => Effect.Effect<void, Unsaved>;
    /** Makes of what `file` holds (`missing` when there is none) what `change`
     * answers, read and written in one turn of its lane, and answers it: a
     * change never writes over one it didn't see. One that answers what it
     * was given writes nothing; one that fails writes nothing. */
    readonly changeFile: <T, E>(
      file: string,
      format: Stored<T>,
      missing: NoInfer<T>,
      change: (now: T) => Effect.Effect<T, E>,
    ) => Effect.Effect<T, HomeFileUnreadable | Unsaved | E>;
    /** Settles once every write to `file` asked so far has settled. */
    readonly writtenFile: (file: string) => Effect.Effect<void>;
  }
>()("@matter/HomeFiles") {
  static readonly layer = Layer.effect(
    HomeFiles,
    Effect.gen(function* () {
      const home = yield* Home;
      const { inLane } = yield* makeLanes;
      // One lane per file, whichever way it is named.
      const laneOf = (file: string) => resolve(file);
      const writeFile: HomeFiles["Service"]["writeFile"] = (file, format, value) =>
        encoded(file, format, value).pipe(
          Effect.flatMap((text) => inLane(laneOf(file), writeText(file, text))),
        );
      return {
        read: (path, format) => readStored(join(home.path, path), format),
        write: (path, format, value) => writeFile(join(home.path, path), format, value),
        readFile: readStored,
        writeFile,
        changeFile: (file, format, missing, change) =>
          inLane(
            laneOf(file),
            Effect.gen(function* () {
              const now = (yield* readStored(file, format)) ?? missing;
              const next = yield* change(now);
              if (next !== now) yield* writeText(file, yield* encoded(file, format, next));
              return next;
            }),
          ),
        writtenFile: (file) => inLane(laneOf(file), Effect.void),
      };
    }),
  );
}

/** What an owner built over the home's files runs its formats through,
 * taken as it is built, so its own methods ask for nothing more. */
export const inHomeFiles = Effect.gen(function* () {
  const files = yield* HomeFiles;
  return <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E, Exclude<R, HomeFiles>> =>
    Effect.provideService(work, HomeFiles, files);
});

/**
 * What an owner read of its file as the home opened: what it holds, or, when
 * it can't be read, `unread` (`missing` unless the owner says otherwise),
 * with the failure every write over it then fails with (`refused`). Matter
 * acts on that and never writes over a file it couldn't read; the person
 * reads why where they try to change it. `unread` differs from `missing`
 * where a first use starts something on that an unknown choice must not.
 */
export interface Opened<T, F> {
  readonly value: T;
  readonly refused: Option.Option<F>;
}
export const opened = <T, F>(
  path: string,
  format: Stored<T>,
  missing: T,
  refusal: () => F,
  unread: T = missing,
): Effect.Effect<Opened<T, F>, never, HomeFiles> =>
  HomeFiles.use((files) =>
    files.read(path, format).pipe(
      Effect.map((value): Opened<T, F> => ({ value: value ?? missing, refused: Option.none() })),
      Effect.catch((unreadable) =>
        Effect.as(Effect.logWarning(`${path} couldn't be read: ${unreadable.report}`), {
          value: unread,
          refused: Option.some(refusal()),
        }),
      ),
    ),
  );

/** A file's value as its one owner holds it in memory. */
export interface Held<T, F = never> {
  readonly current: Effect.Effect<T>;
  /** Hears each kept value in write order. */
  readonly heard: Listeners<T>["heard"];
  /** Makes of the value, as it is when this change's turn comes, what `edit`
   * answers: written first, and kept only once that is on disk, so a write
   * that fails changes nothing. `edit` answers none to leave it as it is.
   * Answers what it kept. A change asked is made, whoever stops waiting. */
  readonly change: <E>(
    edit: (now: T) => Effect.Effect<Option.Option<T>, E>,
  ) => Effect.Effect<Option.Option<T>, E | Unsaved | F>;
}

/** Holds `start`, the value read from `path` as the home opened, for the scope
 * it is asked in: that scope's end waits for every change asked. */
export const held = <T, S, F = never>(
  path: string,
  format: Stored<S>,
  start: T,
  toFormat: (value: T) => NoInfer<S>,
  refused: Option.Option<F> = Option.none(),
): Effect.Effect<Held<T, F>, never, HomeFiles | Scope.Scope> =>
  Effect.gen(function* () {
    const files = yield* HomeFiles;
    const value = yield* Ref.make(start);
    const lane = yield* Semaphore.make(1);
    const kept = listeners<T>();
    yield* Effect.addFinalizer(() => lane.withPermit(Effect.void));
    return {
      current: Ref.get(value),
      heard: kept.heard,
      change: (edit) =>
        lane
          .withPermit(
            Effect.gen(function* () {
              const next = yield* edit(yield* Ref.get(value));
              if (Option.isSome(next)) {
                if (Option.isSome(refused)) return yield* Effect.fail(refused.value);
                yield* files.write(path, format, toFormat(next.value));
                yield* Ref.set(value, next.value);
                yield* kept.tell(next.value);
              }
              return next;
            }),
          )
          .pipe(Effect.uninterruptible),
    };
  });

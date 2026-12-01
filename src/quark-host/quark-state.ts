// A quark's live state, as its process owns it for the run: each member's
// value, the operations each commit made (`src/state/delta`), and who hears
// them. A stored member's commits wait for its file; a memory member's
// don't. Windows and agents read it through `Watch` (`quark-process.ts`).

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import type { QuarkState, State, StoredOptions } from "../sdk/backend/services.ts";
import { StateMigrationFailed, StateUnreadable, StateWriteFailed } from "../sdk/failures.ts";
import {
  FileChanged,
  FileError,
  fileCause,
  missingFile,
  syncFolder,
  writeWhole,
} from "../sdk/files.ts";
import { issuesText } from "../sdk/problems.ts";
import { type AnyLiveRef, stateForm } from "../sdk/service.ts";
import type { JsonValue, Op } from "../state/delta/index.ts";
import { copyJson } from "../state/delta/json.ts";
import { record, replace } from "../state/delta/record.ts";
import { isCopyName, keepCopy } from "./state-copy.ts";

/** What a member's watcher hears: each commit's operations, as it happens. */
type Hear = (ops: readonly Op[]) => void;

/** A member as `Watch` reads it: its value now and each commit after,
 * registered at once, so no commit falls between the two. */
export interface Watched {
  readonly snapshot: unknown;
  watch(hear: Hear): { readonly snapshot: unknown; stop(): void };
}

/** The member each state handle the run made stands for. */
const owned = new WeakMap<object, Watched>();
export const watchedOf = (state: unknown): Watched | undefined =>
  typeof state === "object" && state !== null ? owned.get(state) : undefined;

/** A write once prepared: the value it makes and the operations that say so,
 * taken once it is saved. */
interface Step {
  readonly value: JsonValue;
  readonly ops: readonly Op[];
}

/** `value` as the member's schema accepts it, or the quark's bug. A state's
 * schema has no encoding (the build refuses one, `checkStateSchema`), so
 * what it accepts it keeps as it is: the value is checked strictly (an
 * unknown key fails), and decoding's copy is left. */
const checked = (ref: AnyLiveRef, value: unknown) =>
  stateForm(ref)
    .decode(value)
    .pipe(
      Effect.catch((issue) =>
        Effect.die(
          new TypeError(`${ref.service}.${ref.member} can't hold that value: ${issuesText(issue)}`),
        ),
      ),
      Effect.asVoid,
    );

/**
 * One member's owner: its value and its watchers. Writes go one at a time,
 * each prepared from the value the one before left, and run to their end
 * once begun: a caller that stops waiting doesn't stop a write, which is
 * saved and shown all the same. A value the member's schema refuses is a bug
 * of the quark's: the write dies, and nothing is saved or shown.
 */
function owner<Ref extends AnyLiveRef, E>(
  ref: Ref,
  initial: JsonValue,
  save: (value: unknown) => Effect.Effect<void, E>,
) {
  let held = initial;
  const watchers = new Set<Hear>();
  const lane = Semaphore.makeUnsafe(1);
  const change = (mutate: (draft: never) => void): Step => {
    const now = held;
    // A number, a string, a boolean or null is replaced whole.
    if (typeof now !== "object" || now === null)
      throw new TypeError(
        `${ref.service}.${ref.member} is ${now === null ? "null" : `a ${typeof now}`}, with nothing in it to change: set it`,
      );
    return record<JsonValue & object>(now, mutate as (draft: JsonValue & object) => void);
  };
  const write = (prepare: () => Step) =>
    lane
      .withPermits(1)(
        Effect.suspend(() => {
          const step = prepare();
          // A write that changes nothing saves nothing: a sync for nothing.
          if (step.ops.length === 0) return Effect.void;
          return checked(ref, step.value).pipe(
            Effect.andThen(save(step.value)),
            Effect.andThen(
              Effect.sync(() => {
                held = step.value;
                if (step.ops.length) for (const hear of watchers) hear(step.ops);
              }),
            ),
          );
        }),
      )
      .pipe(Effect.uninterruptible);
  const state = {
    ref,
    get: Effect.sync(() => held),
    set: (value: unknown) => write(() => replace(held, copyJson(value))),
    change: (mutate: (draft: never) => void) => write(() => change(mutate)),
    changes: Stream.callback<unknown>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const hear = () => Queue.offerUnsafe(queue, held);
          Queue.offerUnsafe(queue, held);
          watchers.add(hear);
          return hear;
        }),
        (hear) => Effect.sync(() => watchers.delete(hear)),
      ),
    ),
  };
  owned.set(state, {
    get snapshot() {
      return held;
    },
    watch(hear) {
      watchers.add(hear);
      return { snapshot: held, stop: () => watchers.delete(hear) };
    },
  });
  // Typed here, once: the recorder and the schema keep the values the ref names.
  return state as unknown as QuarkState<Ref, E>;
}

/** A state's file is a name in the quark's data folder, never a path. */
const fileName = (file: string) =>
  file.length > 0 && !/[/\\]/.test(file) && file !== "." && file !== "..";

/** What a stored state is given, as the run reads it: the types that
 * refused a wrong `version` or `migrate` have done their work. */
interface Stored {
  readonly file: string;
  readonly initial: unknown;
  readonly version?: number;
  readonly migrate?: (data: unknown, from: number) => unknown;
}

/** A file's text, or none where its bytes aren't UTF-8: never repaired. A
 * byte-order mark is kept, which JSON then refuses. */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The run's `State`: stored members in files of `dataDir`, one owner per
 * file, and memory members for the run alone. A stored member's file is
 * `{ version, data }`, and `data` is decoded strictly by its member's schema
 * as it starts. One that can't be read, isn't UTF-8 or that envelope, is
 * from a newer version or doesn't hold the schema's shape fails the start and
 * is left as it is. One from an older version is copied (`keepCopy`),
 * migrated, checked and saved whole; a failure on the way leaves the file as
 * it was. A missing file starts as `initial`, saved before the member is.
 */
export function quarkState(dataDir: string): typeof State.Service {
  const files = new Set<string>();
  const stored = <Ref extends AnyLiveRef, File extends string, Version extends number = 1>(
    ref: Ref,
    given: StoredOptions<Ref["schema"]["Type"], File, Version>,
  ): Effect.Effect<
    QuarkState<Ref, StateWriteFailed>,
    StateUnreadable | StateMigrationFailed | StateWriteFailed,
    Scope.Scope
  > =>
    Effect.gen(function* () {
      const options = given as Stored;
      const { file } = options;
      yield* versionChecked(ref, options);
      if (!fileName(file)) return yield* unreadable(file, "a state's file is a name, not a path");
      if (isCopyName(file))
        return yield* unreadable(file, "a state's file can't be named as a copy is");
      // Checked and taken in one step, before anything waits, so two
      // acquisitions at once can't both own it. Only the one that took it
      // gives it back: as the state's scope ends once it is the state's, or
      // at once if it fails here, so the quark can try again.
      const release = Effect.sync(() => files.delete(file));
      return yield* Effect.acquireRelease(
        Effect.sync(() => !files.has(file) && Boolean(files.add(file))).pipe(
          Effect.flatMap((taken) =>
            taken
              ? acquire(ref, options).pipe(Effect.onError(() => release))
              : unreadable(file, "another state owns it"),
          ),
        ),
        () => release,
      );
    });
  /** Reads the state's file, migrating one from an older version, or saves
   * `initial` where there is none. */
  const acquire = <Ref extends AnyLiveRef>(
    ref: Ref,
    { file, initial, version = 1, migrate }: Stored,
  ) =>
    Effect.gen(function* () {
      const path = join(dataDir, file);
      /** Writes `value` as the whole file, at this version; why it couldn't is said. */
      const put = (value: unknown, options?: Parameters<typeof writeWhole>[2]) =>
        Effect.try({
          // Inside the try: a throw is the save's failure, which the log says.
          // @effect-diagnostics-next-line globalJsonInEffect:off
          try: () => JSON.stringify({ version, data: value }),
          catch: (cause) => String(cause),
        }).pipe(
          Effect.flatMap((text) =>
            writeWhole(path, text, options).pipe(
              Effect.mapError((failure) =>
                failure instanceof FileChanged
                  ? "another writer changed the file meanwhile"
                  : String(fileCause(failure)),
              ),
            ),
          ),
        );
      // Why a write failed goes to the quark's log; its caller hears that it did.
      // An ordinary save asks for its new file's bytes to be flushed to the
      // drive before it replaces the file, so a power cut can undo the
      // rename but never leaves an empty file, which would stop the quark.
      const save = (value: unknown) =>
        put(value, { sync: true }).pipe(
          Effect.catch((why) =>
            Effect.logError(`${file} wasn't saved: ${why}`).pipe(
              Effect.andThen(Effect.fail(new StateWriteFailed({ file }))),
            ),
          ),
        );
      const bytes = yield* Effect.tryPromise({
        try: () => readFile(path),
        catch: (cause) => new FileError({ cause }),
      }).pipe(
        Effect.catchIf(
          (failure) => missingFile(failure.cause),
          () => Effect.succeed(undefined),
        ),
        Effect.catch(({ cause }) => unreadable(file, String(cause))),
      );
      if (bytes === undefined) {
        const first = copyJson(initial);
        yield* checked(ref, first);
        yield* save(first);
        return owner(ref, first, save);
      }
      const text = yield* Effect.try({
        try: () => utf8.decode(bytes),
        catch: () => "it isn't UTF-8 text",
      }).pipe(Effect.catch((why) => unreadable(file, why)));
      const stored = yield* Effect.try({
        // Inside the try: a throw is the read's failure, in JSON.parse's words.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        try: () => JSON.parse(text) as unknown,
        catch: (cause) => String(cause),
      }).pipe(
        Effect.flatMap((json) =>
          decodeEnvelope(json).pipe(
            Effect.mapError((issue) => `it isn't { "version", "data" }: ${issuesText(issue)}`),
          ),
        ),
        Effect.catch((why) => unreadable(file, why)),
      );
      if (stored.version > version)
        return yield* unreadable(
          file,
          `it was saved at version ${stored.version}, newer than this quark's ${version}`,
          { saved: stored.version, reads: version },
        );
      if (stored.version === version) {
        const existing = yield* stateForm(ref)
          .decode(stored.data)
          .pipe(Effect.catch((issue) => unreadable(file, String(issue))));
        return owner(ref, copyJson(existing), save);
      }
      const from = stored.version;
      /** Why, and what the file holds then: `replaced` once the migrated
       * file was renamed over it, whose rename the disk may not keep. */
      const failed = (why: string, copy: string | undefined, replaced?: true) =>
        Effect.logError(
          `${file} couldn't be brought from version ${from} to ${version}: ${why}${copy === undefined ? "" : `; its copy is ${copy}`}`,
        ).pipe(
          Effect.andThen(
            Effect.fail(
              new StateMigrationFailed(
                copy === undefined
                  ? { file }
                  : replaced
                    ? { file, copy, replaced }
                    : { file, copy },
              ),
            ),
          ),
        );
      // Uninterruptible, so no fiber's interruption stops it half-way. What
      // keeps the data through a kill or a power cut is the order on the
      // disk: the copy is whole and synced, its name and folder too, before
      // the migrated file is written, synced and renamed over the file, only
      // while the file still holds what was read, and then the folder is
      // synced so the rename is kept.
      const migrated = yield* Effect.gen(function* () {
        const copy = yield* keepCopy(dataDir, file, from, bytes).pipe(
          Effect.catch((failure) =>
            failed(`no copy was made: ${String(fileCause(failure))}`, undefined),
          ),
        );
        const value = yield* Effect.try({
          // `migrate` is the quark's own: a throw is its failure, in its words.
          // An older file means a version above 1, which `versionChecked` gave one.
          try: () => copyJson((migrate as NonNullable<typeof migrate>)(stored.data, from)),
          catch: (cause) => `its migrate threw: ${String(cause)}`,
        }).pipe(
          Effect.flatMap((each) =>
            stateForm(ref)
              .decode(each)
              .pipe(
                Effect.mapError(
                  (issue) => `its migrate's result doesn't fit the state: ${issuesText(issue)}`,
                ),
              ),
          ),
          Effect.catch((why) => failed(why, copy)),
        );
        yield* put(value, { over: text, sync: true }).pipe(
          Effect.catch((why) => failed(`the migrated file wasn't saved: ${why}`, copy)),
        );
        // The file is the migrated one from here: what can fail is whether
        // the disk keeps its rename.
        yield* syncFolder(dataDir).pipe(
          Effect.catch((failure) =>
            failed(
              `the migrated file replaced it, but its folder couldn't be synced: ${String(fileCause(failure))}`,
              copy,
              true,
            ),
          ),
        );
        return value;
      }).pipe(Effect.uninterruptible);
      return owner(ref, copyJson(migrated), save);
    });
  return {
    stored,
    memory: (ref, initial) =>
      Effect.suspend(() => {
        const first = copyJson(initial);
        return Effect.map(checked(ref, first), () => owner(ref, first, () => Effect.void));
      }),
  };
}

/** A stored state's file, whatever its member holds. Frozen: every file a
 * quark ever saved is one, and its version says which shape `data` has. */
const Envelope = Schema.Struct({
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  data: Schema.Json,
});
const decodeEnvelope = (json: unknown) =>
  Schema.decodeUnknownEffect(Envelope)(json, { onExcessProperty: "error" });

/** A version that isn't a whole number from 1, or one above 1 with nothing
 * to bring an older file to it, is the quark's bug. The types refuse a
 * version above 1, or one typed only as a number, with no migrate; they
 * accept 0 or 1.5 with one. This refuses those, and anything the types
 * couldn't see, as the state opens, before the file is read. */
const versionChecked = (ref: AnyLiveRef, { version = 1, migrate }: Stored): Effect.Effect<void> => {
  const name = `${ref.service}.${ref.member}`;
  if (!Number.isSafeInteger(version) || version < 1)
    return Effect.die(
      new TypeError(`${name}'s version is ${version}: it is a whole number from 1`),
    );
  if (version > 1 && typeof migrate !== "function")
    return Effect.die(
      new TypeError(
        `${name} is at version ${version} with no migrate to bring an older file to it`,
      ),
    );
  return Effect.void;
};

/** Why a state's file can't be its state goes to the quark's log; its start
 * hears that it can't, and from which versions where a newer one saved it. */
const unreadable = (file: string, why: string, newer?: { saved: number; reads: number }) =>
  Effect.logError(`${file} can't be read as the quark's state: ${why}`).pipe(
    Effect.andThen(
      Effect.fail(new StateUnreadable(newer === undefined ? { file } : { file, newer })),
    ),
  );

/** A read-only projection shares its owner's lifetime and committed snapshots. */
export function projectedState<A>(source: object, read: (snapshot: unknown) => A) {
  const watched = watchedOf(source);
  if (!watched) throw new TypeError("A projection needs a state owned by this run");
  const get = Effect.sync(() => read(watched.snapshot));
  const projected = { get };
  owned.set(projected, {
    get snapshot() {
      return read(watched.snapshot);
    },
    watch(hear) {
      let previous: A;
      const subscription = watched.watch(() => {
        const value = read(watched.snapshot);
        if (Object.is(previous, value)) return;
        previous = value;
        hear([["r", value as never]]);
      });
      previous = read(subscription.snapshot);
      return { snapshot: previous, stop: subscription.stop };
    },
  });
  return projected;
}

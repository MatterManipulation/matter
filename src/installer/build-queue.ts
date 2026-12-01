import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { FileError } from "../sdk/files.ts";

/** A build waiting its turn: what it holds once it runs, and its start. */
interface Waiting {
  readonly keys: readonly string[];
  readonly start: Deferred.Deferred<void>;
}

interface Turns {
  readonly running: number;
  readonly held: ReadonlySet<string>;
  readonly waiting: readonly Waiting[];
}

/** `turns` with each waiting build started whose keys are all free, in the
 * order asked, while a place is free: the turns after, and who started. */
function started(turns: Turns, places: number): [Turns, Waiting[]] {
  let { running, held, waiting } = turns;
  const starting: Waiting[] = [];
  for (;;) {
    if (running >= places) break;
    const ready = waiting.find((each) => !each.keys.some((key) => held.has(key)));
    if (!ready) break;
    starting.push(ready);
    running += 1;
    held = new Set([...held, ...ready.keys]);
    waiting = waiting.filter((each) => each !== ready);
  }
  return [{ running, held, waiting }, starting];
}

/**
 * Builds take turns: at most `places` at once, in the order asked, never two
 * that share a key at once (`buildKeys`). One whose key is taken waits
 * without taking a place, and the first waiting build whose keys are all
 * free takes the place that frees. A wait ends with its caller's
 * interruption: a build cancelled while it waits never runs.
 */
export const makeBuildQueue = (places: number) =>
  Effect.map(Ref.make<Turns>({ running: 0, held: new Set(), waiting: [] }), (turns) => {
    const advance = (change: (now: Turns) => Turns) =>
      Effect.flatMap(
        Ref.modify(turns, (now) => {
          const [next, starting] = started(change(now), places);
          return [starting, next] as const;
        }),
        (starting) => Effect.forEach(starting, (each) => Deferred.succeed(each.start, undefined)),
      );
    const leave = (entry: Waiting, ran: boolean) =>
      advance((now) =>
        ran
          ? {
              running: now.running - 1,
              held: new Set([...now.held].filter((key) => !entry.keys.includes(key))),
              waiting: now.waiting,
            }
          : { ...now, waiting: now.waiting.filter((each) => each !== entry) },
      );
    return {
      /** Runs `build` in its turn among builds holding `keys`. */
      inTurn:
        (keys: readonly string[]) =>
        <A, E, R>(build: Effect.Effect<A, E, R>) =>
          Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const entry: Waiting = { keys, start: yield* Deferred.make<void>() };
              yield* advance((now) => ({ ...now, waiting: [...now.waiting, entry] }));
              // Interrupted while it waits, it leaves the queue; if its turn
              // came meanwhile, the place it took frees for the next.
              yield* restore(Deferred.await(entry.start)).pipe(
                Effect.onInterrupt(() =>
                  Effect.flatMap(Deferred.isDone(entry.start), (ran) => leave(entry, ran)),
                ),
              );
              return yield* restore(build).pipe(Effect.ensuring(leave(entry, true)));
            }),
          ),
    };
  });

/** What no two builds hold at once: their quark, so one never builds over
 * another of it, and a folder a build installs packages and kit links into,
 * by its real path, so two spellings of one folder are one. */
export const buildKeys = (quark: string, folder?: string) =>
  Effect.gen(function* () {
    // Strings, which stringify can't refuse.
    // @effect-diagnostics-next-line globalJsonInEffect:off
    const keys = [JSON.stringify(["quark", quark])];
    if (folder !== undefined)
      keys.push(
        // @effect-diagnostics-next-line globalJsonInEffect:off
        JSON.stringify([
          "folder",
          yield* Effect.tryPromise({
            try: () => realpath(folder),
            catch: (cause) => new FileError({ cause }),
          }).pipe(Effect.catch(() => Effect.succeed(resolve(folder)))),
        ]),
      );
    return keys;
  });

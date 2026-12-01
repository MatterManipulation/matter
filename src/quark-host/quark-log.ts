import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { Home } from "../home/home.ts";
import { matterLine, matterLogFile } from "../home/matter-log-line.ts";
import { type Listeners, listeners } from "../listeners.ts";
import type { WireFailure } from "../sdk/errors.ts";
import { fileCause, replace } from "../sdk/files.ts";
import { type LogLevel, logLine } from "../sdk/log-entries.ts";

/** Past this, a log becomes `.1`, the older ones move up, and five are kept,
 * so no log Matter keeps passes 6 MB. */
const LOG_ROTATE_BYTES = 1_048_576;
const LOG_KEPT = 5;

/** Where each quark's log of what Matter knows is: when it started,
 * stopped or failed, and why. */
export const logFile = (home: string, quarkId: string) => join(home, "logs", `${quarkId}.log`);
/** Where each quark's own log is: what it writes through `environment.log`. */
export const quarkOwnLog = (home: string, quarkId: string) =>
  join(home, "logs", `${quarkId}.quark.log`);
/** Where Matter's agent's log is. No quark ID starts with `_`. */
export const agentLogFile = (home: string) => join(home, "logs", "_agent.log");

const rotate = Effect.fn("Log.rotate")(function* (path: string) {
  for (let kept = LOG_KEPT - 1; kept >= 1; kept -= 1)
    yield* Effect.ignore(replace(`${path}.${kept}`, `${path}.${kept + 1}`));
  yield* replace(path, `${path}.1`).pipe(Effect.catch((failure) => Effect.die(fileCause(failure))));
});

/** One serial lane keeps writes and reads in the order requested. A failed
 * write, or a listener that throws, never stops the lines after it. */
export function logWriter() {
  const lane = Semaphore.makeUnsafe(1);
  const sizes = new Map<string, number>();
  const made = new Set<string>();
  const appendNow = (path: string, text: string) =>
    Effect.gen(function* () {
      const directory = dirname(path);
      if (!made.has(directory)) {
        yield* Effect.promise(() => mkdir(directory, { recursive: true, mode: 0o700 }));
        made.add(directory);
      }
      let size =
        sizes.get(path) ??
        (yield* Effect.tryPromise(() => stat(path)).pipe(
          Effect.map((info) => info.size),
          Effect.orElseSucceed(() => 0),
        ));
      if (size >= LOG_ROTATE_BYTES) {
        yield* rotate(path);
        size = 0;
      }
      yield* Effect.promise(() => appendFile(path, text, { mode: 0o600 }));
      sizes.set(path, size + Buffer.byteLength(text));
    });
  return {
    settled: () => lane.withPermit(Effect.void),
    append: (path: string, text: string, written?: () => void) =>
      lane
        .withPermit(
          Effect.ignoreCause(appendNow(path, text)).pipe(
            Effect.andThen(Effect.ignoreCause(Effect.sync(() => written?.()))),
          ),
        )
        .pipe(Effect.uninterruptible),
    after: <A, E>(read: Effect.Effect<A, E>) => lane.withPermit(read),
  };
}

/** Matter's agent's log, `<home>/logs/_agent.log`. */
export function agentLog(home: string) {
  const writer = logWriter();
  return {
    settled: writer.settled,
    write: (line: string, detail?: string) =>
      writer.append(agentLogFile(home), matterLine(line, detail)),
  };
}

/** Matter's own log, `<home>/logs/_matter.log`: what went wrong in main that no window shows. */
export function matterLog(home: string) {
  const writer = logWriter();
  return {
    write: (line: string, detail?: string) =>
      writer.append(matterLogFile(home), matterLine(line, detail)),
  };
}

/** The most entries a quark's log takes in a second; past it, they are
 * dropped, and one line says how many. */
const ENTRIES_PER_SECOND = 100;

/** One line of a quark's own log, once it is on disk. */
export interface QuarkLogLine {
  readonly quarkId: string;
  readonly line: string;
}

/** A quark's entries in its current second: how many came, and how many
 * were dropped past the budget. */
interface Budget {
  readonly second: number;
  readonly count: number;
  readonly dropped: number;
}

/**
 * Each quark's two logs, with one writer for both, for as long as Matter
 * runs: `<home>/logs/<id>.log`, what Matter knows of it (when it started,
 * stopped or failed, and why, with a crash's stack or what Node printed
 * before it said anything; nothing a quark prints, a credential among it,
 * lands there); and `<home>/logs/<id>.quark.log`, its own, what it writes
 * through `environment.log`, in one format, at most 100 entries a second. A
 * quark never names a path. Writing never fails its caller; the layer's end
 * says what was dropped and waits for every line asked.
 */
export class QuarkLogs extends Context.Service<
  QuarkLogs,
  {
    /** Where Matter's log of a quark is. */
    readonly knownFile: (quarkId: string) => string;
    /** A line of Matter's own about a quark, with a stack or what a process printed under it. */
    readonly known: (quarkId: string, line: string, detail?: string) => Effect.Effect<void>;
    /** A line of Matter's agent's log (`_agent.log`): what its process printed, why it ended. */
    readonly agent: (line: string, detail?: string) => Effect.Effect<void>;
    /** An entry of the quark's own, within its budget. */
    readonly write: (
      quarkId: string,
      level: LogLevel,
      message: string,
      fields: string | undefined,
    ) => Effect.Effect<void>;
    /** Main's failure, which the quark's budget never drops. */
    readonly failure: (quarkId: string, failure: WireFailure) => Effect.Effect<void>;
    /** A quark's last lines, exactly as written by now: a line told after
     * this answers is not in it. */
    readonly read: (quarkId: string, lines: number) => Effect.Effect<string[]>;
    /** Matter's own log's newest lines (`_matter.log`), within `MATTER_LOG_SHOWN`. */
    readonly matterTail: Effect.Effect<string[]>;
    /** Hears each line of a quark's own log once it is on disk. */
    readonly lines: Listeners<QuarkLogLine>["heard"];
    /** Settles once every line asked so far is on disk. */
    readonly settled: Effect.Effect<void>;
  }
>()("@matter/QuarkLogs") {
  static readonly layer: Layer.Layer<QuarkLogs, never, Home> = Layer.effect(
    QuarkLogs,
    Effect.gen(function* () {
      const { path: home } = yield* Home;
      const writer = logWriter();
      const told = listeners<QuarkLogLine>();
      const budgets = yield* Ref.make(new Map<string, Budget>());
      /** Each quark's wait for its second to end, to say what it dropped. */
      const owing = yield* FiberMap.make<string>();
      const scope = yield* Effect.scope;
      const enqueue = (work: Effect.Effect<void>) =>
        work.pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid);
      // Asked in order, now; told once it is on disk, so a read that runs
      // after it has it, and one told after a read's answer isn't in that
      // answer; `settled` settles only once it is told.
      const append = (quarkId: string, line: string) =>
        enqueue(
          writer.append(quarkOwnLog(home, quarkId), line, () =>
            told.tellNow({ quarkId, line: line.slice(0, -1) }),
          ),
        );
      /** Says how many were dropped, once their second is over. */
      const owed = (quarkId: string) =>
        Effect.gen(function* () {
          const dropped = yield* Ref.modify(budgets, (all) => {
            const budget = all.get(quarkId);
            if (!budget?.dropped) return [0, all] as const;
            return [budget.dropped, new Map(all).set(quarkId, { ...budget, dropped: 0 })] as const;
          });
          if (!dropped) return;
          const now = yield* Clock.currentTimeMillis;
          yield* append(
            quarkId,
            logLine(
              new Date(now),
              "warn",
              `Matter dropped ${dropped} ${dropped === 1 ? "entry" : "entries"}: more than ${ENTRIES_PER_SECOND} came in a second.`,
              undefined,
            ),
          );
        });
      // Nothing is owed past Matter's end, and every line asked is on disk.
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          yield* FiberMap.clear(owing);
          for (const quarkId of (yield* Ref.get(budgets)).keys()) yield* owed(quarkId);
          yield* writer.settled();
        }),
      );
      return QuarkLogs.of({
        knownFile: (quarkId) => logFile(home, quarkId),
        known: (quarkId, line, detail) =>
          enqueue(writer.append(logFile(home, quarkId), matterLine(line, detail))),
        agent: (line, detail) =>
          enqueue(writer.append(agentLogFile(home), matterLine(line, detail))),
        write: (quarkId, level, message, fields) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            const second = Math.floor(now / 1000);
            const before = (yield* Ref.get(budgets)).get(quarkId);
            if (before && before.second !== second) {
              yield* FiberMap.remove(owing, quarkId);
              yield* owed(quarkId);
            }
            const kept = yield* Ref.modify(budgets, (all) => {
              const now = all.get(quarkId);
              const budget = now && now.second === second ? now : { second, count: 0, dropped: 0 };
              const count = budget.count + 1;
              const over = count > ENTRIES_PER_SECOND;
              const next = { second, count, dropped: budget.dropped + (over ? 1 : 0) };
              return [!over, new Map(all).set(quarkId, next)] as const;
            });
            if (!kept) {
              yield* FiberMap.run(
                owing,
                quarkId,
                Effect.andThen(Effect.sleep(1000 - (now % 1000)), owed(quarkId)),
                { onlyIfMissing: true },
              );
              return;
            }
            yield* append(quarkId, logLine(new Date(now), level, message, fields));
          }),
        failure: (quarkId, { message, ...fields }) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis;
            yield* append(
              quarkId,
              // A wire failure's fields, JSON already: they stringify.
              // @effect-diagnostics-next-line globalJsonInEffect:off
              logLine(new Date(now), "error", message, JSON.stringify(fields)),
            );
          }),
        read: (quarkId, lines) =>
          // Its own log, which its writer keeps: a read that fails is Matter's bug.
          writer.after(tailOf(quarkOwnLog(home, quarkId), lines)),
        // Written by the shell and the server's own writer, never this one's:
        // a read sees what is on disk now.
        matterTail: Effect.map(tailOf(matterLogFile(home), MATTER_LOG_SHOWN.lines), within),
        lines: told.heard,
        settled: writer.settled(),
      });
    }),
  );
}

/** The last `lines` lines of a log, reaching into its rotated files, newest
 * first, until it has them; empty when there is none yet. */
const logLines = (file: string) =>
  Effect.tryPromise(() => readFile(file, "utf8")).pipe(
    Effect.map((text) => text.split("\n").filter(Boolean)),
    Effect.catch(({ cause }) =>
      (cause as NodeJS.ErrnoException).code === "ENOENT"
        ? Effect.succeed([] as string[])
        : Effect.die(cause),
    ),
  );
const tailOf = Effect.fn("Log.tail")(function* (path: string, lines: number) {
  let found = yield* logLines(path);
  for (let kept = 1; kept <= LOG_KEPT && found.length < lines; kept += 1)
    found = [...(yield* logLines(`${path}.${kept}`)), ...found];
  return found.slice(-lines);
});

/** How much of a log one page holds: most of a failure's lines in one
 * answer, two logs of them well within an agent's bound. */
const LOG_PAGE = { lines: 200, bytes: 8_192 };
/** The longest line a page shows whole; one longer is cut, saying so. */
const LOG_LINE_BYTES = 2_048;

/** A line as a page shows it: whole, or cut at a character's start with its
 * full length said. */
function shownLine(line: string): string {
  const bytes = Buffer.byteLength(line, "utf8");
  if (bytes <= LOG_LINE_BYTES) return line;
  const kept = Buffer.from(line, "utf8").subarray(0, LOG_LINE_BYTES).toString("utf8");
  return `${kept.replace(/\uFFFD$/, "")}… (cut: this line is ${bytes} bytes)`;
}

/** How much of Matter's own log a window reads (`matter.matterLog.read`): its
 * newest lines, each cut as an agent's page cuts it, within this many lines
 * and bytes, so one answer stays a small frame of the page's socket. */
export const MATTER_LOG_SHOWN = { lines: 500, bytes: 131_072 };

/** The newest of `lines`, each cut (`shownLine`), within `MATTER_LOG_SHOWN.bytes`. */
function within(lines: readonly string[]): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const line = shownLine(lines[at] ?? "");
    bytes += Buffer.byteLength(line, "utf8") + 1;
    if (bytes > MATTER_LOG_SHOWN.bytes) break;
    kept.unshift(line);
  }
  return kept;
}

/** One page of a log as an agent reads it: its newest lines, reaching into
 * its rotated files, but the `before` newest it has read, within `LOG_PAGE`;
 * `before` again counts the lines read so far while older ones remain.
 * Counted from the end, a line written meanwhile repeats one of the next
 * page rather than skipping any, and a rotation moves nothing. */
export const pageOf = Effect.fn("Log.page")(function* (path: string, before = 0) {
  const files = [path, ...Array.from({ length: LOG_KEPT }, (_, at) => `${path}.${at + 1}`)];
  const lines = (yield* Effect.forEach(files, logLines, { concurrency: LOG_KEPT + 1 }))
    .reverse()
    .flat();
  const page: string[] = [];
  let bytes = 0;
  for (let at = lines.length - 1 - before; at >= 0 && page.length < LOG_PAGE.lines; at -= 1) {
    const line = shownLine(lines[at] ?? "");
    bytes += Buffer.byteLength(line, "utf8") + 1;
    if (page.length && bytes > LOG_PAGE.bytes) break;
    page.unshift(line);
  }
  const seen = before + page.length;
  const text = page.join("\n");
  return seen < lines.length ? { text, before: seen } : { text };
});

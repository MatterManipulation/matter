// Adapted from T3 Code (MIT, © T3 Tools Inc.): packages/provider-pi/src/server/rpc.ts
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { EngineEnded, endedReport, type Launched } from "./engine.ts";

/** One JSON object Pi wrote or reads. */
export type PiRecord = { readonly [key: string]: unknown };

export const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null ? (record as PiRecord)[key] : undefined;

export const text = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" ? value : undefined;
};

export const nonEmptyText = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" && value.length > 0 ? value : undefined;
};

export const list = (record: unknown, key: string): unknown[] => {
  const value = field(record, key);
  return Array.isArray(value) ? value : [];
};

/** Pi answered a command with `success: false`: `error` is its own words. */
export class PiCommandFailed extends Data.TaggedError("PiCommandFailed")<{
  readonly command: string;
  readonly error: string;
}> {}

export interface PiConnection {
  /** A command and its response's `data`, matched by the command's `id`.
   * `inline` makes a record of Matter's own from a successful response's
   * `data`, put among `records` where the response came: after what Pi wrote
   * before it, ahead of what it wrote after. */
  readonly request: (
    command: PiRecord,
    inline?: (data: unknown) => PiRecord | undefined,
  ) => Effect.Effect<unknown, PiCommandFailed | EngineEnded>;
  /** A record that has no response, such as a dialog's answer. */
  readonly send: (record: PiRecord) => Effect.Effect<void>;
  /** Every other record Pi writes, in order; failed with `ENGINE_ENDED`,
   * `detail.report` saying how, once its output closes. */
  readonly records: Queue.Dequeue<PiRecord, EngineEnded>;
  readonly track: Effect.Effect<void>;
}

/** The most of Pi's records waiting for the session's reader. */
const RECORDS_WAITING = 4096;

/** The longest record Matter reads: Pi keeps images and file contents in
 * single records, and anything longer is dropped and logged. */
const MAX_RECORD = 64 * 1024 * 1024;

/** Splits Pi's output into records on LF alone, as its protocol says:
 * U+2028 and U+2029 are valid inside its JSON strings. A trailing CR goes. */
export function framer() {
  let buffer = "";
  let dropping = false;
  return (chunk: string): { lines: string[]; dropped: number } => {
    const lines: string[] = [];
    let dropped = 0;
    let start = 0;
    while (start <= chunk.length) {
      const end = chunk.indexOf("\n", start);
      const piece = chunk.slice(start, end < 0 ? chunk.length : end);
      if (!dropping) {
        if (buffer.length + piece.length > MAX_RECORD) {
          dropping = true;
          buffer = "";
          dropped++;
        } else buffer += piece;
      }
      if (end < 0) break;
      if (!dropping && buffer.length > 0)
        lines.push(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
      buffer = "";
      dropping = false;
      start = end + 1;
    }
    return { lines, dropped };
  };
}

function parse(line: string): PiRecord | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as PiRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Pi's words for a failure, cut to what a log line holds. */
const errorText = (error: unknown) => {
  const text = typeof error === "string" ? error : (JSON.stringify(error) ?? "no reason given");
  return text.length > 500 ? `${text.slice(0, 499)}…` : text;
};

/** Speaks Pi's RPC protocol over `pi` for the scope. */
export const connect = Effect.fn("PiRpc.connect")(function* (pi: Launched) {
  const records = yield* Queue.dropping<PiRecord, EngineEnded>(RECORDS_WAITING);
  // Full, the session's reader fell that far behind: Pi's output keeps being
  // read, for the responses its reader waits on, and the session fails.
  const offer = Effect.fnUntraced(function* (record: PiRecord) {
    if (yield* Queue.offer(records, record)) return;
    yield* Queue.fail(
      records,
      new EngineEnded({
        message: "Pi wrote more than Matter could read",
        detail: { report: `more than ${RECORDS_WAITING} records waited to be read` },
      }),
    );
  });
  type Answer = {
    readonly answer: Deferred.Deferred<unknown, PiCommandFailed | EngineEnded>;
    readonly inline?: ((data: unknown) => PiRecord | undefined) | undefined;
  };
  // Each request waiting for its response; the failure Pi's end gave them all once it ended.
  const pending = yield* Ref.make<ReadonlyMap<string, Answer> | EngineEnded>(new Map());
  const ids = yield* Ref.make(0);
  const forget = (id: string) =>
    Ref.update(pending, (now) => {
      if (now instanceof EngineEnded) return now;
      const next = new Map(now);
      next.delete(id);
      return next;
    });

  const route = Effect.fnUntraced(function* (record: PiRecord) {
    const id = record.id;
    if (record.type === "response" && typeof id === "string") {
      const now = yield* Ref.get(pending);
      const waiting = now instanceof EngineEnded ? undefined : now.get(id);
      if (waiting) {
        yield* forget(id);
        const own = record.success === true ? waiting.inline?.(record.data) : undefined;
        if (own) yield* offer(own);
        yield* record.success === true
          ? Deferred.succeed(waiting.answer, record.data)
          : Deferred.fail(
              waiting.answer,
              new PiCommandFailed({
                command: String(record.command ?? "request"),
                error: errorText(record.error),
              }),
            );
        return;
      }
    }
    yield* offer(record);
  });

  const ended = Effect.fnUntraced(function* () {
    const report = endedReport(yield* pi.exited);
    const failure = new EngineEnded({ message: "Pi stopped", detail: { report } });
    const waiting = yield* Ref.getAndSet(pending, failure);
    if (!(waiting instanceof EngineEnded))
      for (const { answer } of waiting.values()) yield* Deferred.fail(answer, failure);
    yield* Queue.fail(records, failure);
  });

  const frame = framer();
  const lines = Effect.fnUntraced(function* (chunk: string) {
    const { lines, dropped } = frame(chunk);
    if (dropped > 0) yield* Effect.logWarning(`Pi wrote ${dropped} record(s) too long to read`);
    for (const line of lines) {
      const record = parse(line);
      if (record) yield* route(record);
      else yield* Effect.logDebug("Pi wrote a line that isn't a record");
    }
  });
  yield* pi.output.pipe(
    Stream.decodeText(),
    Stream.runForEach(lines),
    // A last record without its LF still counts.
    Effect.andThen(Effect.suspend(() => lines("\n"))),
    Effect.andThen(ended()),
    Effect.forkScoped,
  );

  const send = (record: PiRecord) => pi.write(`${JSON.stringify(record)}\n`);
  const request = Effect.fn("PiRpc.request")(function* (
    command: PiRecord,
    inline?: (data: unknown) => PiRecord | undefined,
  ) {
    const id = `m${yield* Ref.getAndUpdate(ids, (n) => n + 1)}`;
    const answer = yield* Deferred.make<unknown, PiCommandFailed | EngineEnded>();
    const gone = yield* Ref.modify(pending, (now) =>
      now instanceof EngineEnded
        ? [now, now]
        : [undefined, new Map(now).set(id, { answer, inline })],
    );
    if (gone) return yield* gone;
    yield* send({ ...command, id });
    return yield* Deferred.await(answer).pipe(Effect.onInterrupt(() => forget(id)));
  });

  return {
    request,
    send,
    records: Queue.asDequeue(records),
    track: pi.track,
  } satisfies PiConnection;
});

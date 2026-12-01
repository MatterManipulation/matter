// OpenCode's server for the OpenCode driver's tests, replaying traffic a real
// `opencode serve` (2.2.6) had with the driver, recorded in
// `tests/fixtures/opencode/*.jsonl`: one entry per line, in order, each the
// server starting, an event it sent, a request with its answer, or its
// process ending. Each request the driver makes must be the next one
// recorded, with the body recorded, or one `extra` answers; each event goes out once every request
// recorded before it was made.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Connection, Reply } from "../src/agent/drivers/opencode-server.ts";
import { OpenCodeServer } from "../src/agent/drivers/opencode-server.ts";
import { withoutTime } from "./sent-time.ts";

export type Entry =
  | { start: { folder: string } }
  | { event: unknown }
  | { http: { method: string; path: string; sent?: unknown; status: number; answer: unknown } }
  | { exited: string };

/** A request the driver made, as it made it. */
export interface Made {
  readonly method: string;
  readonly path: string;
  readonly sent?: unknown;
}

const FIXTURES = join(import.meta.dirname, "fixtures", "opencode");

export const fixture = (name: string): Entry[] =>
  readFileSync(join(FIXTURES, `${name}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Entry);

/** The IDs the driver makes up for its prompts, put where the recording had
 * the ones it made then. */
const swap = (value: unknown, ids: ReadonlyMap<string, string>): unknown => {
  if (!ids.size) return value;
  let text = JSON.stringify(value);
  for (const [recorded, now] of ids) text = text.replaceAll(recorded, now);
  return JSON.parse(text);
};

export interface Replay {
  readonly layer: Layer.Layer<OpenCodeServer>;
  /** Every request the driver made, in order. */
  readonly made: Effect.Effect<readonly Made[]>;
  /** Every folder a server was started in. */
  readonly started: Effect.Effect<readonly string[]>;
  /** The recorded requests the driver hasn't made yet, over every server started. */
  readonly unmade: Effect.Effect<readonly string[]>;
}

/** A server that replays `name`, one recording per start, in order (or a
 * scene of the test's own, made from one); a start past them fails the test. */
export const replay = (
  names: readonly (string | Entry[])[],
  extra?: (made: Made) => Reply | undefined,
): Effect.Effect<Replay> =>
  Effect.gen(function* () {
    const made = yield* Ref.make<Made[]>([]);
    const waiting = yield* Ref.make<Effect.Effect<readonly string[]>[]>([]);
    const started = yield* Ref.make<string[]>([]);
    const left = yield* Ref.make(
      names.map((name) => (typeof name === "string" ? fixture(name) : name)),
    );
    const layer = Layer.succeed(
      OpenCodeServer,
      OpenCodeServer.of({
        start: (folder) =>
          Effect.gen(function* () {
            yield* Ref.update(started, (all) => [...all, folder]);
            const entries = yield* Ref.modify(left, ([first, ...rest]) => [first, rest] as const);
            if (!entries)
              return yield* Effect.die(new Error(`No recording left for a server in ${folder}`));
            const opened = yield* connection(entries, made, extra);
            yield* Ref.update(waiting, (all) => [...all, opened.unmade]);
            return opened.connection;
          }),
      }),
    );
    return {
      layer,
      made: Ref.get(made),
      started: Ref.get(started),
      unmade: Ref.get(waiting).pipe(
        Effect.flatMap((all) => Effect.all(all)),
        Effect.map((lists) => lists.flat()),
      ),
    };
  });

const connection = (
  entries: readonly Entry[],
  made: Ref.Ref<Made[]>,
  extra: ((made: Made) => Reply | undefined) | undefined,
) =>
  Effect.gen(function* () {
    const ids = new Map<string, string>();
    // Each entry with the gate its turn waits on: a request's, once it is made.
    const plan = yield* Effect.forEach(entries, (entry) =>
      Deferred.make<void>().pipe(Effect.map((gate) => ({ entry, gate }))),
    );
    const https = plan.flatMap(({ entry, gate }) =>
      "http" in entry ? [{ http: entry.http, gate }] : [],
    );
    const next = yield* Ref.make(0);
    const events = yield* Effect.acquireRelease(
      Queue.unbounded<unknown, Cause.Done>(),
      Queue.shutdown,
    );
    const exited = yield* Deferred.make<string>();
    // The server's side: each event once the requests before it were made.
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        for (const { entry, gate } of plan) {
          if ("event" in entry) yield* Queue.offer(events, swap(entry.event, ids));
          else if ("http" in entry) yield* Deferred.await(gate);
          else if ("exited" in entry) {
            yield* Deferred.succeed(exited, entry.exited);
            yield* Queue.end(events);
          }
        }
      }),
    );
    const request: Connection["request"] = (method, path, sent) =>
      Effect.gen(function* () {
        const asked: Made = { method, path, ...(sent === undefined ? {} : { sent }) };
        yield* Ref.update(made, (all) => [...all, asked]);
        const index = yield* Ref.get(next);
        const step = https[index];
        const recorded = step?.http;
        const expected =
          recorded && (swap({ method: recorded.method, path: recorded.path }, ids) as Made);
        if (step && recorded && expected?.method === method && expected.path === path) {
          // A prompt's ID is the driver's own: the recording's stands for it from here on.
          const was = (recorded.sent as { id?: unknown } | undefined)?.id;
          const now = (sent as { id?: unknown } | undefined)?.id;
          if (typeof was === "string" && typeof now === "string" && was !== now) ids.set(was, now);
          const body = recorded.sent === undefined ? undefined : swap(recorded.sent, ids);
          const { text } = (sent ?? {}) as { text?: unknown };
          const asRecorded =
            typeof text === "string" ? { ...(sent as object), text: withoutTime(text) } : sent;
          if (!isDeepStrictEqual(body, asRecorded))
            return yield* Effect.die(
              new Error(
                `${method} ${path} sent ${JSON.stringify(sent)}; the recording sent ${JSON.stringify(body)}`,
              ),
            );
          yield* Ref.set(next, index + 1);
          yield* Deferred.succeed(step.gate, undefined);
          return { status: recorded.status, body: swap(recorded.answer, ids) } satisfies Reply;
        }
        const answer = extra?.(asked);
        if (answer) return answer;
        return yield* Effect.die(
          new Error(
            `Unexpected ${method} ${path}; the recording's next is ${expected ? `${expected.method} ${expected.path}` : "none"}`,
          ),
        );
      });
    const connection: Connection = {
      request,
      events: Stream.fromQueue(events),
      exited: Deferred.await(exited),
      track: Effect.void,
    };
    const unmade = Ref.get(next).pipe(
      Effect.map((index) => https.slice(index).map(({ http }) => `${http.method} ${http.path}`)),
    );
    return { connection, unmade };
  });

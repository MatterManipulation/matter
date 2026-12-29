import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { Ended, EngineLauncher, Launch } from "../src/agent/drivers/engine.ts";

/** One line of a recording: what the driver wrote (`in`), what the engine
 * did (`out`), or the engine ending on its own. */
export type Item<Line> = { in: Line } | { out: Line } | { exit: string };

/** The lines of the recording `name` in `tests/fixtures/<folder>`. */
export const recordingIn =
  <Line>(folder: string) =>
  (name: string): Item<Line>[] =>
    readFileSync(join(import.meta.dirname, "fixtures", folder, `${name}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Item<Line>);

/** Text as it stands inside a JSON string, so a Windows path's backslashes are escaped. */
export const inJson = (value: string) => JSON.stringify(value).slice(1, -1);

/**
 * An engine that speaks a JSON line at a time, replayed: each launch plays
 * the next recording. What the engine wrote before the driver's next line
 * comes at once; each line the driver writes must be the recorded one or the
 * test dies naming both. An ID the driver makes (`ownsId`) isn't compared, and
 * the engine's answers carry it; any other line is compared whole. A
 * recording ending in `exit` is the engine ending on its own; one that
 * doesn't stays open until its scope ends.
 */
export function replayed<Line extends Record<string, unknown>>(
  names: readonly (string | Item<Line>[])[],
  engine: {
    readonly name: string;
    readonly recording: (name: string) => Item<Line>[];
    /** A line's JSON with the recording's placeholders filled for this launch. */
    readonly fill: (text: string, start: Launch) => string;
    /** Whether the ID of a line the driver wrote is the driver's own to make. */
    readonly ownsId: (line: Line) => boolean;
    /** The line the driver wrote as a recording has it. */
    readonly asRecorded?: (line: Line) => Line;
  },
) {
  const { fill, ownsId, asRecorded = (line) => line } = engine;
  const queue = [...names];
  const launched: Launch[] = [];
  const remainders: (() => Item<Line>[])[] = [];
  const launch: EngineLauncher["Service"]["launch"] = (start) =>
    Effect.gen(function* () {
      const name = queue.shift();
      if (name === undefined)
        return yield* Effect.die(new Error(`${engine.name} started more often than recorded`));
      launched.push(start);
      const items = typeof name === "string" ? engine.recording(name) : name;
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<Ended>();
      const ids = new Map<unknown, unknown>();
      const encoder = new TextEncoder();
      let at = 0;
      let done = false;
      remainders.push(() => items.slice(at));
      const flush = () => {
        while (!done && at < items.length) {
          const item = items[at] as Item<Line>;
          if ("in" in item) return;
          at += 1;
          if ("exit" in item) {
            done = true;
            Deferred.doneUnsafe(
              exited,
              Effect.succeed({
                code: Number(/code (\d+)/.exec(item.exit)?.[1] ?? 0),
                signal: /ended by (\w+)/.exec(item.exit)?.[1] ?? null,
              }),
            );
            Queue.endUnsafe(output);
            return;
          }
          const line = item.out;
          // A request of the engine's names its own ID, whatever the driver's are.
          const answers = !("method" in line) && ids.has(line.id);
          const text = JSON.stringify(answers ? { ...line, id: ids.get(line.id) } : line);
          Queue.offerUnsafe(output, encoder.encode(`${fill(text, start)}\n`));
        }
      };
      flush();
      return {
        output: Stream.fromQueue(output),
        write: (data: string | Uint8Array) =>
          Effect.suspend(() => {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            const got = JSON.parse(text) as Line;
            const next = items[at];
            const want = next && "in" in next ? next.in : undefined;
            const own = ownsId(got);
            const compared = (line: Line) =>
              JSON.stringify(own ? { ...line, id: undefined } : line);
            if (!want || fill(compared(want), start) !== compared(asRecorded(got)))
              throw new Error(
                `${typeof name === "string" ? name : "scene"}: ${engine.name} got ${text.trim()}, recorded ${JSON.stringify(want)}`,
              );
            if (own && want.id !== undefined) ids.set(want.id, got.id);
            at += 1;
            flush();
            return Effect.void;
          }),
        exited: Deferred.await(exited),
        track: Effect.void,
      };
    });
  return { launch, launched, unmade: Effect.sync(() => remainders.flatMap((read) => read())) };
}

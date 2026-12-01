import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type { Ended, EngineLauncher, Launch } from "../src/agent/drivers/engine.ts";
import type { PiRecord } from "../src/agent/drivers/pi-rpc.ts";
import { withoutTime } from "./sent-time.ts";

/** One line of a recording (`tests/fixtures/pi/record.ts`). */
export type Item = { in: PiRecord } | { out: PiRecord } | { exit: string };

/** A recording's lines, for a test that changes one. */
export const recording = (name: string): Item[] =>
  readFileSync(join(import.meta.dirname, "fixtures", "pi", `${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Item);

/** A recording's opening, through Pi's answer to the session's last read of
 * its start (its second `get_commands`: the gate's check, then what it offers),
 * for a scene of the test's own that Pi's recordings don't hold. */
export const opening = (name: string): Item[] => {
  const items = recording(name);
  const reads = items.flatMap((item, at) =>
    "in" in item && item.in.type === "get_commands" ? [at] : [],
  );
  return items.slice(0, (reads[1] ?? items.length) + 2);
};

/** What a recording's placeholders stand for here: `<root>` is the test's folder. */
export interface Places {
  readonly root: string;
}

/** Every session file a recording's Pi names, its placeholders filled. */
export function sessionFiles(name: string, places: Places): string[] {
  const text = JSON.stringify(recording(name)).replaceAll("<root>", places.root);
  return [
    ...new Set([...text.matchAll(/"sessionFile":"([^"]+)"/g)].map((match) => match[1] ?? "")),
  ];
}

/**
 * Pi, replayed: each launch plays the next recording. What Pi wrote before
 * the driver's next command comes at once; each command the driver writes must
 * be the recorded one, its `id` aside (a dialog's answer included, which Pi
 * matched by the dialog's own ID), or the test dies naming both; Pi's
 * responses carry the driver's IDs. A recording ending in `exit` is Pi
 * ending on its own; one that doesn't stays open until its scope ends.
 */
export function recordedPi(
  names: readonly (string | Item[])[],
  places: Places,
  /** Runs once each command the driver wrote is replayed, as the recording's did. */
  written: (record: PiRecord) => Effect.Effect<void> = () => Effect.void,
) {
  const queue = [...names];
  const launched: Launch[] = [];
  const remainders: (() => Item[])[] = [];
  const launch: EngineLauncher["Service"]["launch"] = (start) =>
    Effect.gen(function* () {
      const name = queue.shift();
      if (name === undefined)
        return yield* Effect.die(new Error("Pi started more often than recorded"));
      launched.push(start);
      const items = typeof name === "string" ? recording(name) : name;
      const gate = start.args.includes("--extension")
        ? start.args[start.args.lastIndexOf("--extension") + 1]
        : undefined;
      // Into JSON text, so a Windows path's backslashes are escaped.
      const inJson = (value: string) => JSON.stringify(value).slice(1, -1);
      const fill = (text: string) =>
        text
          .replaceAll("<root>", inJson(places.root))
          .replaceAll("<gate>", inJson(gate ?? "<no gate>"));
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<Ended>();
      const ids = new Map<string, string>();
      const encoder = new TextEncoder();
      let at = 0;
      let done = false;
      remainders.push(() => items.slice(at));
      const flush = () => {
        while (!done && at < items.length) {
          const item = items[at] as Item;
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
          const record = item.out;
          const id = typeof record.id === "string" ? ids.get(record.id) : undefined;
          const line = fill(JSON.stringify(id ? { ...record, id } : record));
          Queue.offerUnsafe(output, encoder.encode(`${line}\n`));
        }
      };
      flush();
      return {
        output: Stream.fromQueue(output),
        write: (data: string | Uint8Array) =>
          Effect.suspend(() => {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            const got = JSON.parse(text) as PiRecord;
            const next = items[at];
            const want = next && "in" in next ? next.in : undefined;
            const { id: gotId, ...gotAll } = got;
            const gotRest =
              typeof got.message === "string"
                ? { ...gotAll, message: withoutTime(got.message) }
                : gotAll;
            const { id: wantId, ...wantRest } = want ?? {};
            const isAnswer = got.type === "extension_ui_response";
            if (
              !want ||
              fill(JSON.stringify(isAnswer ? want : wantRest)) !==
                JSON.stringify(isAnswer ? got : gotRest)
            )
              throw new Error(
                `${typeof name === "string" ? name : "scene"}: Pi got ${text.trim()}, recorded ${JSON.stringify(want)}`,
              );
            if (typeof wantId === "string" && typeof gotId === "string") ids.set(wantId, gotId);
            at += 1;
            flush();
            return written(got);
          }),
        exited: Deferred.await(exited),
        track: Effect.void,
      };
    });
  return { launch, launched, unmade: Effect.sync(() => remainders.flatMap((read) => read())) };
}

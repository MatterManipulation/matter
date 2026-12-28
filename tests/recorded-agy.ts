import { readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { antigravityDriver } from "../src/agent/drivers/antigravity.ts";
import {
  type Ended,
  EngineLauncher,
  type Launch,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";

type Message = Record<string, unknown>;
/** One line of a recording (`tests/fixtures/antigravity/README.md`). */
export type Item = { in: Message } | { out: Message } | { exit: string };

/** A recording's lines, for a test that changes one. */
export const recording = (name: string): Item[] =>
  readFileSync(join(import.meta.dirname, "fixtures", "antigravity", `${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Item);

/** The recording's lines up to and including the first that `match` finds. */
export const through = (items: readonly Item[], match: (item: Item) => boolean): Item[] => {
  const at = items.findIndex(match);
  if (at < 0) throw new Error("The recording holds no such line");
  return items.slice(0, at + 1);
};
/** Matter's line sending `method`, or `agy`'s answering the request `id`. */
export const sends = (method: string) => (item: Item) => "in" in item && item.in.method === method;
export const answers = (id: number) => (item: Item) =>
  "out" in item && item.out.id === id && !("method" in item.out);

/** The temporary folder a launch was given. */
export const tempOf = (start: Launch): string => start.env.TMPDIR ?? start.env.TMP ?? "";

/** What a recording's placeholders stand for here; `<skills>` is the skills
 * folder in the launch's own temporary folder. */
export interface Places {
  readonly root: string;
  readonly endpoint?: string;
  readonly token?: string;
}

/**
 * `agy`, replayed: each launch plays the next recording. What `agy` wrote
 * before the driver's next line comes at once; each line the driver writes
 * must be the recorded one, a request's `id` aside, or the test dies naming
 * both, and `agy`'s answers carry the driver's IDs. An answer to a request of
 * `agy`'s is compared whole, its ID included. A recording ending in `exit` is
 * `agy` ending on its own; one that doesn't stays open until its scope ends.
 */
export function recordedAgy(names: readonly (string | Item[])[], places: Places) {
  const queue = [...names];
  const launched: Launch[] = [];
  const remainders: (() => Item[])[] = [];
  // Into JSON text, so a Windows path's backslashes are escaped.
  const inJson = (value: string) => JSON.stringify(value).slice(1, -1);
  const fill = (text: string, start: Launch) =>
    text
      .replaceAll("<root-url>", pathToFileURL(places.root).href)
      .replaceAll("<root>/", inJson(`${places.root}${sep}`))
      .replaceAll("<root>", inJson(places.root))
      .replaceAll("<skills>", inJson(join(tempOf(start), "skills")))
      .replaceAll("<endpoint>", inJson(places.endpoint ?? "<no endpoint>"))
      .replaceAll("<token>", inJson(places.token ?? "<no token>"));
  const launch: EngineLauncher["Service"]["launch"] = (start) =>
    Effect.gen(function* () {
      const name = queue.shift();
      if (name === undefined)
        return yield* Effect.die(new Error("agy started more often than recorded"));
      launched.push(start);
      const items = typeof name === "string" ? recording(name) : name;
      const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const exited = yield* Deferred.make<Ended>();
      const ids = new Map<unknown, unknown>();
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
                signal: null,
              }),
            );
            Queue.endUnsafe(output);
            return;
          }
          const message = item.out;
          const answer = !("method" in message) && ids.has(message.id);
          const line = fill(
            JSON.stringify(answer ? { ...message, id: ids.get(message.id) } : message),
            start,
          );
          Queue.offerUnsafe(output, encoder.encode(`${line}\n`));
        }
      };
      flush();
      return {
        output: Stream.fromQueue(output),
        write: (data: string | Uint8Array) =>
          Effect.suspend(() => {
            const text = typeof data === "string" ? data : new TextDecoder().decode(data);
            const got = JSON.parse(text) as Message;
            const next = items[at];
            const want = next && "in" in next ? next.in : undefined;
            const request = "method" in got;
            const { id: gotId, ...gotRest } = got;
            const { id: wantId, ...wantRest } = want ?? {};
            if (
              !want ||
              fill(JSON.stringify(request ? wantRest : want), start) !==
                JSON.stringify(request ? gotRest : got)
            )
              throw new Error(
                `${typeof name === "string" ? name : "scene"}: agy got ${text.trim()}, recorded ${JSON.stringify(want)}`,
              );
            if (request && wantId !== undefined) ids.set(wantId, gotId);
            at += 1;
            flush();
            return Effect.void;
          }),
        exited: Deferred.await(exited),
        track: Effect.void,
      };
    });
  return {
    launch,
    launched,
    unmade: Effect.sync(() => remainders.flatMap((read) => read())),
  };
}

/** The driver over `agy`, with no limits: its launches make their folders in `temps`. */
export const driverOn = (
  agy: EngineLauncher["Service"],
  temps: string,
  brain = join(temps, "brain"),
) =>
  Effect.runSync(
    antigravityDriver({
      binary: "/agy",
      env: { PATH: "/bin", DISPLAY: ":1" },
      temps,
      brain,
      limits: () => Effect.succeed(undefined),
    }).pipe(Effect.provideService(EngineLauncher, agy)),
  );

/** The model every recording chose, Gemini 3.8 Flash, the cheapest then; the
 * cheapest now is Gemini 4 Hydrogen (`tests/fixtures/antigravity/README.md`). */
const CHEAP = { model: "gemini-3.8-flash", thought_level: "low" };
export const startIn = (root: string, more: Partial<SessionStart> = {}): SessionStart => ({
  folder: root,
  mode: "asks",
  choices: CHEAP,
  ...more,
});

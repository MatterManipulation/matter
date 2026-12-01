import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { Connection } from "../src/door/connection.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { Bindings } from "../src/quark-host/bindings.ts";
import { Gluons } from "../src/quark-host/gluon-hub.ts";
import {
  type GluonWatch,
  startWatch,
  stepWatch,
  type WatchInput,
} from "../src/quark-host/gluon-watch.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Router } from "../src/quark-host/router.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { GLUON_SEARCH_SUPERSEDED, type GluonState } from "../src/sdk/gluons.ts";
import { testSides } from "./test-connection.ts";

const titled = (title: string): GluonState => ({ type: "described", description: { title } });
/** Runs inputs through a watch, collecting what it asks, cancels and tells its watchers. */
function run(start: ReturnType<typeof startWatch>, inputs: WatchInput[]) {
  let watch: GluonWatch = start.watch;
  const asked = start.ask === undefined ? [] : [start.ask];
  const cancelled: number[] = [];
  const told: (GluonState | null)[] = [];
  for (const input of inputs) {
    const step = stepWatch(watch, input);
    watch = step.watch;
    if (step.ask !== undefined) asked.push(step.ask);
    if (step.cancel !== undefined) cancelled.push(step.cancel);
    if (step.told) told.push(watch.state);
  }
  return { watch, asked, cancelled, told };
}

it.effect("a watch describes once its owner runs, and tells its watchers only what changed", () =>
  Effect.sync(() => {
    expect(startWatch("down")).toMatchObject({ told: false });
    expect(startWatch("down").ask).toBeUndefined();
    const { asked, told } = run(startWatch("up"), [
      { type: "answered", ask: 1, state: titled("Groceries") },
      { type: "changed" },
      // The same description again: nothing to tell.
      { type: "answered", ask: 2, state: titled("Groceries") },
    ]);
    expect(asked).toEqual([1, 2]);
    expect(told).toEqual([titled("Groceries")]);
  }),
);

it.effect(
  "changes during a describe ask once more after it, and a late answer to an earlier ask is dropped",
  () =>
    Effect.sync(() => {
      const { asked, told, watch } = run(startWatch("up"), [
        { type: "changed" },
        { type: "changed" },
        // The first describe answers: it shows, and one more is asked for both changes.
        { type: "answered", ask: 1, state: titled("Draft") },
        { type: "answered", ask: 1, state: titled("Late") },
        { type: "answered", ask: 2, state: titled("Final") },
      ]);
      expect(asked).toEqual([1, 2]);
      expect(told).toEqual([titled("Draft"), titled("Final")]);
      expect(watch.asking).toBeUndefined();
    }),
);

it.effect(
  "an owner that stops clears what it said and cancels its describe; once back it describes again",
  () =>
    Effect.sync(() => {
      const { asked, cancelled, told } = run(startWatch("up"), [
        { type: "answered", ask: 1, state: titled("Groceries") },
        { type: "changed" },
        { type: "owner", owner: "down" },
        // A change can't come while it is down, and its describe's answer is dropped.
        { type: "answered", ask: 2, state: titled("Stale") },
        { type: "owner", owner: "up" },
        { type: "answered", ask: 3, state: titled("Groceries") },
      ]);
      expect(asked).toEqual([1, 2, 3]);
      expect(cancelled).toEqual([2]);
      expect(told).toEqual([titled("Groceries"), null, titled("Groceries")]);
      // Nothing was said yet: an owner stopping has nothing to clear.
      expect(run(startWatch("up"), [{ type: "owner", owner: "down" }]).told).toEqual([]);
    }),
);

it.effect("an installation no longer installed is gone without asking", () =>
  Effect.sync(() => {
    const gone = startWatch("gone");
    expect(gone.ask).toBeUndefined();
    expect(gone.watch.state).toEqual({ type: "gone" });
    const { cancelled, told, asked } = run(startWatch("up"), [
      { type: "owner", owner: "gone" },
      { type: "changed" },
    ]);
    expect(asked).toEqual([1]);
    expect(cancelled).toEqual([1]);
    expect(told).toEqual([{ type: "gone" }]);
  }),
);

it.effect(
  "the person asking again for a gluon its owner failed to describe clears the failure and describes it again, once",
  () =>
    Effect.sync(() => {
      const failed: GluonState = {
        type: "failed",
        problem: { message: "Canvas can't be reached" },
      };
      const { asked, told, watch } = run(startWatch("up"), [
        { type: "answered", ask: 1, state: failed },
        { type: "retry" },
        // Pressed again while it asks: the describe in flight answers for both.
        { type: "retry" },
        { type: "answered", ask: 2, state: titled("Checkout") },
        // Nothing failed: nothing to ask again.
        { type: "retry" },
      ]);
      expect(asked).toEqual([1, 2]);
      expect(told).toEqual([failed, null, titled("Checkout")]);
      expect(watch.asking).toBeUndefined();
      // A failure while a change's describe is in flight shows asking, and that describe answers.
      const during = run(startWatch("up"), [
        { type: "answered", ask: 1, state: failed },
        { type: "changed" },
        { type: "retry" },
      ]);
      expect(during.asked).toEqual([1, 2]);
      expect(during.told).toEqual([failed, null]);
      // An owner that doesn't run is asked nothing.
      const down = run(startWatch("up"), [
        { type: "answered", ask: 1, state: failed },
        { type: "owner", owner: "down" },
        { type: "retry" },
      ]);
      expect(down.asked).toEqual([1]);
    }),
);

/** The host boundary holds each request until the test supplies its answer. */
function mailbox<T>() {
  const values: T[] = [];
  let waiting: ((value: T) => void) | undefined;
  return {
    put(value: T) {
      if (waiting) {
        const take = waiting;
        waiting = undefined;
        take(value);
      } else values.push(value);
    },
    take: () =>
      Effect.promise(() => {
        if (values.length) return Promise.resolve(values.shift() as T);
        return new Promise<T>((resolve) => {
          waiting = resolve;
        });
      }),
  };
}

type Request = {
  quark: string;
  member: "find" | "describe";
  input: unknown;
  signal: AbortSignal;
  answer: (answer: unknown) => void;
  fail: (error: unknown) => void;
};

/** The hub over a router that holds each request until the test answers
 * it, and the host's published state, which the test moves. */
const hostBoundary = Effect.gen(function* () {
  const requests = mailbox<Request>();
  const calls: Request[] = [];
  const installed: InstalledQuark[] = ["notes", "other"].map((id) => ({
    installation: `${id}-installation`,
    revision: "r1",
    enabled: true,
    directory: `/${id}`,
    source: { kind: "folder", path: id },
    manifest: {
      id,
      title: id,
      version: "1.0.0",
      kit: "2026.11.30.05",
      description: "Test gluons",
      icon: "icon.svg",
      operations: [],
      gluons: {
        note: { title: "Notes", place: "home", param: "id" },
        list: { title: "Lists", place: "home", param: "id" },
      },
    },
  }));
  const statesContext = yield* Layer.build(QuarkStates.layer({ installed }));
  const states = Context.get(statesContext, QuarkStates);
  const setStatus = (id: string, status: QuarkDescriptor["status"]) =>
    states.update((state) => ({
      ...state,
      quarks: state.quarks.map(
        (quark): QuarkDescriptor =>
          quark.manifest.id !== id
            ? quark
            : status === "ready"
              ? { ...quark, status, run: "none" }
              : ({ ...quark, status } as QuarkDescriptor),
      ),
    }));
  yield* states.update((state) => ({ ...state, hostStatus: "ready" }));
  yield* setStatus("notes", "ready");
  yield* setStatus("other", "ready");
  const router = {
    gluons: (target: string, member: "find" | "describe", input: unknown) =>
      Effect.callback<unknown, Error>((resume, signal) => {
        const request: Request = {
          quark: target,
          member,
          input,
          signal,
          answer: (answer) => resume(Effect.succeed(answer)),
          fail: (error) => resume(Effect.fail(error as Error)),
        };
        calls.push(request);
        requests.put(request);
      }),
  } as unknown as Router["Service"];
  const logs = {
    write: () => Effect.void,
  } as unknown as QuarkLogs["Service"];
  const hub = Context.get(
    yield* Layer.build(Gluons.layer).pipe(
      Effect.provide(
        Context.mergeAll(
          statesContext,
          Context.make(Router, router),
          Context.make(QuarkLogs, logs),
          // A watch and a search reach no binding; a held reference would.
          Context.make(Bindings, {} as unknown as Bindings["Service"]),
        ),
      ),
    ),
    Gluons,
  );
  /** Its installation is no longer installed. */
  const uninstall = (installation: string) =>
    Effect.andThen(
      Ref.update(states.installed, (all) =>
        all.filter((quark) => quark.installation !== installation),
      ),
      states.update((state) => state),
    );
  return { hub, calls, requests, setStatus, uninstall };
});
const address = (owner = "notes", kind = "note", id = "a") => ({
  quark: { id: owner, installation: `${owner}-installation` },
  kind,
  id,
});

it.effect(
  "the hub shares a watch, clears it on stop, retries once and marks a removed installation gone",
  () =>
    Effect.gen(function* () {
      const { hub, requests, calls, setStatus, uninstall } = yield* hostBoundary;
      yield* setStatus("notes", "starting");
      const heard = mailbox<GluonState | null>();
      const states: (GluonState | null)[] = [];
      const gluon = address();
      yield* hub.watch(gluon, (state) => {
        states.push(state);
        heard.put(state);
      });
      expect(calls).toHaveLength(0);
      yield* setStatus("notes", "ready");
      const first = yield* requests.take();
      const secondWatcher: (GluonState | null)[] = [];
      yield* hub.watch(gluon, (state) => secondWatcher.push(state));
      expect(calls).toHaveLength(1);
      first.answer({ title: "First" });
      expect(yield* heard.take()).toEqual(titled("First"));
      expect(secondWatcher).toEqual([titled("First")]);
      yield* hub.changed(gluon.quark, gluon.kind, gluon.id);
      const interrupted = yield* requests.take();
      yield* setStatus("notes", "disabled");
      expect(yield* heard.take()).toBeNull();
      expect(interrupted.signal.aborted).toBe(true);
      interrupted.answer({ title: "Late" });
      yield* setStatus("notes", "ready");
      const restarted = yield* requests.take();
      restarted.fail(new Error("Unavailable"));
      expect(yield* heard.take()).toMatchObject({ type: "failed" });
      // The person asks again from a connection that shows it.
      const showing = yield* Connection.make("window", testSides().sides);
      const asShowing = Effect.provideService(Connection, showing);
      yield* asShowing(hub.show([gluon]));
      yield* asShowing(hub.retry(gluon));
      yield* asShowing(hub.retry(gluon));
      expect(yield* heard.take()).toBeNull();
      const retried = yield* requests.take();
      retried.answer({ title: "Recovered" });
      expect(yield* heard.take()).toEqual(titled("Recovered"));
      expect(calls).toHaveLength(4);
      yield* uninstall(gluon.quark.installation);
      expect(yield* heard.take()).toEqual({ type: "gone" });
      yield* hub.changed(gluon.quark, gluon.kind);
      yield* asShowing(hub.retry(gluon));
      expect(calls).toHaveLength(4);
      expect(states).toEqual([
        titled("First"),
        null,
        expect.objectContaining({ type: "failed" }),
        null,
        titled("Recovered"),
        { type: "gone" },
      ]);
      const gone: (GluonState | null)[] = [];
      yield* hub.watch(address("notes", "note", "removed"), (state) => gone.push(state));
      expect(gone).toEqual([{ type: "gone" }]);
      expect(calls).toHaveLength(4);
    }).pipe(Effect.scoped),
);

it.effect(
  "a whole-kind change describes only watched items of that owner's kind and installation",
  () =>
    Effect.gen(function* () {
      const { hub, requests, calls } = yield* hostBoundary;
      const heard = mailbox<GluonState | null>();
      const items = [
        address(),
        address("notes", "note", "b"),
        address("notes", "list"),
        address("other"),
      ];
      for (const item of items) yield* hub.watch(item, heard.put);
      for (const item of items) {
        const request = yield* requests.take();
        expect(request.member).toBe("describe");
        expect(request.input).toEqual({ kind: item.kind, id: item.id });
        request.answer({ title: `${request.quark} ${item.kind} ${item.id}` });
        yield* heard.take();
      }
      yield* hub.changed({ id: "notes", installation: "old-installation" }, "note");
      yield* hub.changed(address().quark, "note");
      for (const id of ["a", "b"]) {
        const request = yield* requests.take();
        expect(request.quark).toBe("notes");
        expect(request.input).toEqual({ kind: "note", id });
        request.answer({ title: `Changed ${id}` });
        expect(yield* heard.take()).toEqual(titled(`Changed ${id}`));
      }
      expect(calls).toHaveLength(6);
    }).pipe(Effect.scoped),
);

for (const outcome of ["answers", "fails"] as const) {
  it.effect(
    `a newer search supersedes one that ${outcome} late without losing the latest search`,
    () =>
      Effect.gen(function* () {
        const { hub, requests } = yield* hostBoundary;
        const search = (quark: string, query: string) =>
          Effect.forkChild(
            hub.search(quark, { query, limit: 5 }).pipe(
              Effect.match({
                onSuccess: (page) => ({ page }),
                onFailure: (error) => ({ error }),
              }),
            ),
          );
        const first = yield* search("notes", "first");
        const older = yield* requests.take();
        const independent = yield* search("other", "independent");
        const other = yield* requests.take();
        const second = yield* search("notes", "second");
        const newer = yield* requests.take();
        expect(older.signal.aborted).toBe(true);
        expect(other.signal.aborted).toBe(false);
        if (outcome === "answers") older.answer({ items: [], more: false });
        else older.fail(new Error("Late failure"));
        expect(yield* Fiber.join(first)).toMatchObject({
          error: { code: GLUON_SEARCH_SUPERSEDED },
        });
        const third = yield* search("notes", "third");
        const latest = yield* requests.take();
        expect(newer.signal.aborted).toBe(true);
        newer.answer({ items: [], more: false });
        expect(yield* Fiber.join(second)).toMatchObject({
          error: { code: GLUON_SEARCH_SUPERSEDED },
        });
        expect(latest.member).toBe("find");
        expect(latest.input).toEqual({ query: "third", limit: 5 });
        latest.answer({ items: [{ kind: "note", id: "fresh", title: "Fresh" }], more: false });
        other.answer({ items: [], more: false });
        expect(yield* Fiber.join(third)).toEqual({
          page: {
            items: [
              {
                quark: { ...address().quark, title: "notes" },
                kind: "note",
                id: "fresh",
                title: "Fresh",
              },
            ],
            more: false,
          },
        });
        expect(yield* Fiber.join(independent)).toEqual({
          page: { items: [], more: false },
        });
      }).pipe(Effect.scoped),
  );
}

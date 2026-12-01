// The person's message sent again under its own ID is never a second message,
// in every state a message can be in when the page sends it again: a page that
// lost its computer with a message on its way, or one that waited, sends it
// once more under that ID once the computer is back. Each test sends through a
// conversation's feed over a real session and its journal, a fake engine
// behind it, as Matter's agent's, a quark agent's and a helper's all do.
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import type { Steer } from "../src/agent/drivers/engine.ts";
import { makeOwnConversations } from "../src/agent/own-conversations.ts";
import { saveEngine } from "../src/home/conversation-files.ts";
import { helperFiles } from "../src/home/helpers.ts";
import type { HelperConversation } from "../src/sdk/conversations.ts";
import { fed } from "./fed-session.ts";
import { wholeFiles } from "./home.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import { tempFolder } from "./temp-folder.ts";

/** An engine whose turn runs until the test ends it, answering each steer as `steer` says. */
const steering = (steered: Queue.Queue<Steer>, outcome: "joined" | "not-taken") => ({
  session: () =>
    Effect.succeed({
      steer: (input: Steer) =>
        Queue.offer(steered, input).pipe(Effect.as({ kind: outcome } as const)),
    }),
});

it.effect("sent again while it waits queued behind the running turn: one message, one turn", () =>
  Effect.gen(function* () {
    const steered = yield* Queue.unbounded<Steer>();
    const h = yield* fed(steering(steered, "not-taken"));
    yield* h.send("first", "build it");
    const connection = yield* h.opened;
    const first = yield* Queue.take(connection.prompts);
    yield* h.send("m", "then this");
    yield* Queue.take(steered);
    // The page lost its computer and sends it again, under its ID.
    yield* h.send("m", "then this");
    yield* h.finish(connection, first.turn);
    const next = yield* Queue.take(connection.prompts);
    expect(textOf(next)).toBe("then this");
    yield* h.finish(connection, next.turn);
    yield* h.whenView((view) => !view.running && view.queued.length === 0);
    // Counted once all has settled: never steered or prompted again.
    expect(yield* Queue.size(steered)).toBe(0);
    expect(yield* Queue.size(connection.prompts)).toBe(0);
    expect(yield* h.recordsOf("m")).toHaveLength(1);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect("sent again after it was steered into the turn running: one message, steered once", () =>
  Effect.gen(function* () {
    const steered = yield* Queue.unbounded<Steer>();
    const h = yield* fed(steering(steered, "joined"));
    yield* h.send("first", "build it");
    const connection = yield* h.opened;
    const first = yield* Queue.take(connection.prompts);
    yield* h.send("m", "use pnpm");
    expect(textOf(yield* Queue.take(steered))).toBe("use pnpm");
    yield* h.send("m", "use pnpm");
    yield* h.finish(connection, first.turn);
    yield* h.whenView((view) => !view.running && view.queued.length === 0);
    // Counted once all has settled: never steered or prompted again.
    expect(yield* Queue.size(steered)).toBe(0);
    expect(yield* Queue.size(connection.prompts)).toBe(0);
    expect(yield* h.recordsOf("m")).toHaveLength(1);
  }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "sent again while the disk refuses its journal, and once more after: one message, sent once",
  () =>
    Effect.gen(function* () {
      const h = yield* fed();
      h.disk.refusing = true;
      expect(yield* Effect.flip(h.send("m", "save this"))).toMatchObject({
        code: "AGENT_JOURNAL_FAILED",
      });
      // Again while the disk is full, then once it has room.
      yield* h.send("m", "save this").pipe(Effect.ignore);
      h.disk.refusing = false;
      yield* h.send("m", "save this").pipe(Effect.ignore);
      yield* h.session.retryWrites();
      const connection = yield* h.opened;
      const turn = yield* Queue.take(connection.prompts);
      expect(textOf(turn)).toBe("save this");
      yield* h.finish(connection, turn.turn);
      yield* h.whenView((view) => !view.running && view.queued.length === 0);
      // Counted once all has settled: one record of his words, one turn.
      expect(yield* Queue.size(connection.prompts)).toBe(0);
      const said = (yield* h.session.transcript()).filter(
        (entry) => entry.kind === "user" && entry.text === "save this",
      );
      expect(said).toHaveLength(1);
      // As its file reads in a process started again: one message.
      const reread = yield* fed({}, { written: h.disk.text });
      expect(yield* reread.recordsOf("m")).toHaveLength(1);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect(
  "sent again after the agent process started again: its journal holds it, and nothing goes",
  () =>
    Effect.gen(function* () {
      const before = yield* fed();
      yield* before.send("m", "build it");
      const connection = yield* before.opened;
      const turn = yield* Queue.take(connection.prompts);
      yield* before.finish(connection, turn.turn);
      // A new process over the same journal.
      const after = yield* fed({}, { written: before.disk.text });
      yield* after.send("m", "build it");
      // As it was: taken in its turn, nothing queued again.
      const [record] = yield* after.recordsOf("m");
      expect(record?.kind === "user" && record.delivery?.state).toBe("accepted");
      expect((yield* after.session.view).queued).toEqual([]);
      expect(yield* after.recordsOf("m")).toHaveLength(1);
    }).pipe(Effect.provide(wholeFiles)),
);

it.effect("sent again to a helper's conversation: one message, one turn", () =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("same-id-helper"));
    const made: Effect.Success<ReturnType<typeof sessionHarness>>[] = [];
    const conversations = yield* makeOwnConversations({
      home,
      emitMs: 10,
      restMs: 60_000,
      helperPlace: () => Effect.succeed({ folder: join(home, "workshop") }),
      reading: () => Effect.succeed(undefined),
      helperChanged: () => Effect.void,
      helperMode: () => Effect.void,
      make: (_conversation, _engine, { hooks, scope }) =>
        sessionHarness(
          {},
          {
            feed: {
              entries: (batch) => hooks.entries(batch),
              settle: (id, problem) => hooks.kept(id, problem),
            },
          },
        ).pipe(
          Effect.tap((harness) => Effect.sync(() => made.push(harness))),
          Effect.map((harness) => harness.session),
          Scope.provide(scope),
        ),
      changed: () => {},
      log: () => {},
    });
    const helper: HelperConversation = {
      kind: "helper",
      parent: { kind: "matter" },
      helper: "c".repeat(32),
    };
    yield* saveEngine(helperFiles(home, helper), "claude");
    const send = () =>
      conversations.deliver(helper, {
        kind: "window",
        request: { op: "send", id: "m", text: "look into it" },
      });
    yield* send();
    const harness = made[0];
    if (!harness) throw new Error("No helper session was made");
    const connection = yield* harness.opened;
    const turn = yield* Queue.take(connection.prompts);
    expect(textOf(turn)).toBe("look into it");
    yield* send();
    yield* harness.finish(connection, turn.turn);
    yield* harness.whenView((view) => !view.running && view.queued.length === 0);
    // Counted once all has settled: never prompted again.
    expect(yield* Queue.size(connection.prompts)).toBe(0);
    const records = (yield* harness.session.transcript()).filter(
      (entry) => entry.kind === "user" && entry.id === "m",
    );
    expect(records).toHaveLength(1);
  }).pipe(Effect.provide(wholeFiles)),
);

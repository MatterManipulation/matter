// A Send through a real session (the fake engine), read as the page reads it
// at every change: the journal's entries with what waits in its queue, and
// its state. The live row it draws (`turnActivity`) says the turn starts
// from the moment the journal holds the message until the engine's start is
// written, then that it works, with no moment of nothing between; and where
// the queue is held by what the conversation shows as a failure or a step
// for the person (signed out, a start that failed, a journal that can't be
// written), it says nothing, never "Starting" beside it or for ever.
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { EngineStartFailed } from "../src/agent/drivers/engine.ts";
import { publicEntries, publicState } from "../src/agent/public-agent.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { turnActivity } from "../src/ui/conversation/outbox.ts";
import { sessionHarness } from "./session-harness.ts";

const AGENT = { id: "claude", name: "Claude" };
type Harness = Effect.Success<ReturnType<typeof sessionHarness>>;

/** What the page reads at each change of a session, and the row it draws. */
function watcher() {
  const read: { entries: AgentEntry[]; state: AgentState; phase: string }[] = [];
  let reader: () => void = () => {};
  return {
    read,
    /** Reads now, as the page does at a change. */
    look: () => reader(),
    /** Reads `h`'s session from now on. */
    follow: (h: Harness, run: <A>(effect: Effect.Effect<A>) => A) => {
      reader = () => {
        const view = run(h.session.view);
        const written = h.transcript.list();
        const ids = new Set(written.map((entry) => entry.id));
        const entries = publicEntries([
          ...written,
          ...view.queued.filter((entry) => !ids.has(entry.id)),
        ]);
        const state = publicState(view, false);
        const kept = new Set(entries.map((entry) => entry.id));
        const active = turnActivity(entries, kept, state, AGENT);
        const phase = !active ? "none" : (active.starting ?? "working");
        const last = read.at(-1);
        if (
          last?.phase !== phase ||
          last.state.connection !== state.connection ||
          (last.state.journalProblem === undefined) !== (state.journalProblem === undefined)
        )
          read.push({ entries, state, phase });
      };
    },
  };
}

/** The rows drawn while the conversation showed what `held` says. */
const rowsWhile = (
  read: ReturnType<typeof watcher>["read"],
  held: (state: AgentState) => boolean,
) => new Set(read.filter(({ state }) => held(state)).map(({ phase }) => phase));

it.effect(
  "a sent message's row says Starting from when the journal holds it until its turn's start is written, then Working, with no gap",
  () =>
    Effect.gen(function* () {
      const w = watcher();
      const h = yield* sessionHarness({}, { onChanged: w.look });
      w.follow(h, Effect.runSyncWith(yield* Effect.context<never>()));
      yield* h.session.open();
      const c = yield* h.opened;
      w.look();
      yield* h.session.send({ text: "Hello" });
      const prompt = yield* Queue.take(c.prompts);
      yield* h.whenEntry((entry) => entry.kind === "start");
      yield* h.finish(c, prompt.turn);
      w.look();
      const phases = w.read.map(({ phase }) => phase).filter((p, i, all) => p !== all[i - 1]);
      expect(phases).toEqual(["none", "starting", "working", "none"]);
      // What the journal held as the row first said so, as the unit tests feed it.
      const held = w.read
        .find(({ phase }) => phase === "starting")
        ?.entries.find((entry) => entry.kind === "message" && entry.from.kind === "person");
      expect(held?.kind === "message" ? held.delivery.state : undefined).toBe("queued");
    }),
);

it.effect(
  "signed out, a message kept in the queue draws no row: the conversation asks to sign in",
  () =>
    Effect.gen(function* () {
      const w = watcher();
      const h = yield* sessionHarness(
        { identity: Effect.succeed({ signedIn: false }) },
        { onChanged: w.look },
      );
      w.follow(h, Effect.runSyncWith(yield* Effect.context<never>()));
      yield* h.session.open();
      yield* h.session.send({ text: "Hello" });
      // The send asks the engine again; it is still signed out.
      yield* h.whenView((view) => view.connection.state === "needsSignIn");
      w.look();
      expect(w.read.at(-1)?.state.connection).toBe("needsSignIn");
      expect(rowsWhile(w.read, (state) => state.connection === "needsSignIn")).toEqual(
        new Set(["none"]),
      );
    }),
);

it.effect(
  "a start that failed draws no row for a message kept in the queue: the conversation says why",
  () =>
    Effect.gen(function* () {
      const w = watcher();
      const h = yield* sessionHarness(
        { session: () => Effect.fail(new EngineStartFailed({ message: "Claude didn't start" })) },
        { onChanged: w.look },
      );
      w.follow(h, Effect.runSyncWith(yield* Effect.context<never>()));
      yield* h.session.open();
      yield* h.whenView((view) => view.connection.state === "failed");
      yield* h.session.send({ text: "Hello" });
      // The send starts the engine again; it fails again.
      yield* h.whenView((view) => view.connection.state === "failed");
      w.look();
      expect(w.read.at(-1)?.state.connection).toBe("failed");
      expect(rowsWhile(w.read, (state) => state.connection === "failed")).toEqual(
        new Set(["none"]),
      );
    }),
);

it.effect(
  "a message the journal can't write waits in the queue and draws no row until Try again writes it",
  () =>
    Effect.gen(function* () {
      const w = watcher();
      const h = yield* sessionHarness({}, { onChanged: w.look });
      w.follow(h, Effect.runSyncWith(yield* Effect.context<never>()));
      yield* h.session.open();
      const c = yield* h.opened;
      h.disk.refusing = true;
      yield* h.session.send({ text: "Hello" });
      w.look();
      expect(w.read.at(-1)?.state.journalProblem).toBeDefined();
      expect(rowsWhile(w.read, (state) => state.journalProblem !== undefined)).toEqual(
        new Set(["none"]),
      );
      // Written once Try again can: it starts, and its row with it.
      h.disk.refusing = false;
      yield* h.session.retryWrites();
      const prompt = yield* Queue.take(c.prompts);
      yield* h.finish(c, prompt.turn);
      expect(w.read.map(({ phase }) => phase)).toContain("working");
    }),
);

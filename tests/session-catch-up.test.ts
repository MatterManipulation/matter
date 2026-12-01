import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness, textOf } from "./session-harness.ts";
import {
  agentEntry,
  history,
  reply,
  resume,
  userEntry,
  writtenOf,
} from "./session-port-helpers.ts";

it.effect(
  "an engine new to the conversation reads what was said before its first prompt, once",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { written: history });
      yield* h.session.send({ text: "And the hotel?" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toContain("[The person]: Plan a trip");
      expect(textOf(p)).toContain("[Codex]: Lisbon it is.");
      expect(textOf(p).endsWith("And the hotel?")).toBe(true);
      yield* h.finish(c, p.turn);
      yield* h.session.send({ text: "Thanks" });
      expect(textOf(yield* Queue.take(c.prompts))).toBe("Thanks");
    }),
);

it.effect(
  "a command sent first still runs as one, and what the engine missed goes with the next message",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { written: history });
      yield* h.session.send({ text: "/compact" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("/compact");
      yield* h.finish(c, p.turn);
      yield* h.session.send({ text: "Thanks" });
      const next = textOf(yield* Queue.take(c.prompts));
      expect(next).toContain("[Codex]: Lisbon it is.");
      expect(next.endsWith("Thanks")).toBe(true);
    }),
);

it.effect(
  "words starting with / sent with a file are a message, and what the engine missed goes with them",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({}, { written: history });
      yield* h.session.send({
        text: "/src/x.ts still fails, see this",
        attachments: [
          {
            id: "7c6b1d1e-0000-4000-8000-000000000005",
            name: "shot.png",
            kind: "image",
            type: "image/png",
            size: 1,
          },
        ],
      });
      const c = yield* h.opened;
      const text = textOf(yield* Queue.take(c.prompts));
      expect(text).toContain("[Codex]: Lisbon it is.");
      expect(text).toContain("/src/x.ts still fails");
    }),
);

it.effect("what a command went ahead of is still read after a Reconnect or a restart", () =>
  Effect.gen(function* () {
    for (const action of ["reconnect", "restart", "leave"] as const) {
      const first = yield* sessionHarness({}, { written: history });
      yield* first.session.send({ text: "/compact" });
      const c = yield* first.opened;
      const p = yield* Queue.take(c.prompts);
      expect(textOf(p)).toBe("/compact");
      yield* first.finish(c, p.turn);
      if (action === "leave") {
        yield* first.session.leave();
        expect(first.saved().seen).toBeNull();
        continue;
      }
      let back = first;
      if (action === "reconnect") yield* first.session.reconnect();
      else {
        yield* first.session.close("Matter is quitting");
        back = yield* sessionHarness({}, { saved: first.saved(), written: first.disk.text });
        yield* back.session.open();
      }
      const next = yield* back.opened;
      expect(next.start).toMatchObject({ resume: "fake-1" });
      yield* back.session.send({ text: "Thanks" });
      expect(textOf(yield* Queue.take(next.prompts))).toContain("[Codex]: Lisbon it is.");
    }
  }),
);

it.effect(
  "what the engine says on its own is the session's: taken up again, it isn't told its own words",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "Hi" });
      const c = yield* first.opened;
      const p = yield* Queue.take(c.prompts);
      yield* first.finish(c, p.turn);
      yield* c.emit({
        kind: "text",
        turn: null,
        message: "own",
        delta: "Answered another session.",
      });
      yield* first.whenEntry((e) => e.kind === "agent" && e.text === "Answered another session.");
      yield* first.session.close("Matter is quitting");
      const back = yield* sessionHarness({}, { saved: first.saved(), written: first.disk.text });
      expect(yield* reply(back, "Next")).toBe("Next");
    }),
);

it.effect(
  "a message typed in another client is the session's: taken up again, it isn't told it",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "Hi" });
      const c = yield* first.opened;
      const p = yield* Queue.take(c.prompts);
      yield* first.finish(c, p.turn);
      yield* c.emit({ kind: "remote-message", message: "u1", delta: "From my phone" });
      yield* first.whenEntry(
        (e) => e.kind === "user" && e.text === "From my phone" && e.remote === true,
      );
      yield* first.session.close("Matter is quitting");
      expect(first.disk.text).toContain("From my phone");
      const back = yield* sessionHarness({}, { saved: first.saved(), written: first.disk.text });
      expect(yield* reply(back, "Next")).toBe("Next");
    }),
);

it.effect(
  "a late word on the engine's older output never moves back how far its session has read",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness();
      yield* first.session.send({ text: "Hi" });
      const c = yield* first.opened;
      const p = yield* Queue.take(c.prompts);
      yield* first.finish(c, p.turn);
      yield* c.emit({
        kind: "tool",
        turn: null,
        call: "t1",
        report: { title: "Look", status: "in_progress" },
      });
      yield* c.emit({
        kind: "text",
        turn: null,
        message: "own",
        delta: "Answered another session.",
      });
      yield* c.emit({ kind: "tool", turn: null, call: "t1", report: { status: "completed" } });
      yield* first.whenEntry((e) => e.kind === "tool" && e.status === "completed");
      yield* first.session.close("Matter is quitting");
      expect(first.disk.text).toContain("Answered another session.");
      const back = yield* sessionHarness({}, { saved: first.saved(), written: first.disk.text });
      expect(yield* reply(back, "Next")).toBe("Next");
    }),
);

it.effect(
  "what a command went ahead of is still read after a restart signed out and a switch away and back",
  () =>
    Effect.gen(function* () {
      const first = yield* sessionHarness({}, { written: history });
      expect(yield* reply(first, "/compact")).toBe("/compact");
      yield* first.session.close("Matter is quitting");
      const out = yield* sessionHarness(
        { identity: Effect.succeed({ signedIn: false }) },
        { saved: first.saved(), written: first.disk.text },
      );
      yield* out.session.open();
      expect((yield* out.session.view).connection).toEqual({ state: "needsSignIn" });
      yield* out.session.leave();
      const back = yield* sessionHarness({}, { saved: out.saved(), written: out.disk.text });
      expect(yield* reply(back, "Thanks")).toContain("[Codex]: Lisbon it is.");
    }),
);

it.effect(
  "an engine taken up again catches up only on what was said after it last saw the conversation",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        {
          written: writtenOf(
            userEntry("u1", "Plan a trip"),
            agentEntry("a1", "Lisbon it is.", "claude"),
            userEntry("u2", "Somewhere warmer?"),
            agentEntry("a2", "Seville, then.", "codex"),
          ),
          saved: { origin: resume, seen: "a1" },
        },
      );
      const text = yield* reply(h, "Book it");
      expect(text).not.toContain("Plan a trip");
      expect(text).toContain("[The person]: Somewhere warmer?");
      expect(text).toContain("[Codex]: Seville, then.");
      yield* h.whenSaved((f) => f.seen === h.of("turn")[0]?.id);
      expect(h.saved().seen).toBe(h.of("turn")[0]?.id);
    }),
);

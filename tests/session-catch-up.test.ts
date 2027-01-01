import { createHash } from "node:crypto";
import { it, test } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { announcedTo } from "../src/agent/agent-context.ts";
import type { EngineEvent, TurnEnd } from "../src/agent/drivers/engine.ts";
import { greetingState } from "../src/agent/first-greeting.ts";
import type { Entry } from "../src/home/transcript.ts";
import { FIRST_OPEN_GREETING_ID } from "../src/sdk/first-open-greeting.ts";
import { MATTER_TOLD } from "../src/sdk/matter-instructions.ts";
import { sessionHarness, textOf } from "./session-harness.ts";
import {
  agentEntry,
  gate,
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

/** What an engine emits outside any turn. */
const OWN_WORDS = {
  kind: "text",
  turn: null,
  message: "own",
  delta: "Answered another session.",
} as const;
it.effect.each<{
  title: string;
  events: readonly EngineEvent[];
  entry: (entry: Entry) => boolean;
  kept: string;
}>([
  {
    title:
      "what the engine says on its own is the session's: taken up again, it isn't told its own words",
    events: [OWN_WORDS],
    entry: (e) => e.kind === "agent" && e.text === OWN_WORDS.delta,
    kept: OWN_WORDS.delta,
  },
  {
    title: "a message typed in another client is the session's: taken up again, it isn't told it",
    events: [{ kind: "remote-message", message: "u1", delta: "From my phone" }],
    entry: (e) => e.kind === "user" && e.text === "From my phone" && e.remote === true,
    kept: "From my phone",
  },
  {
    title: "a late word on the engine's older output never moves back how far its session has read",
    events: [
      { kind: "tool", turn: null, call: "t1", report: { title: "Look", status: "in_progress" } },
      OWN_WORDS,
      { kind: "tool", turn: null, call: "t1", report: { status: "completed" } },
    ],
    entry: (e) => e.kind === "tool" && e.status === "completed",
    kept: OWN_WORDS.delta,
  },
])("$title", ({ events, entry, kept }) =>
  Effect.gen(function* () {
    const first = yield* sessionHarness();
    yield* first.session.send({ text: "Hi" });
    const c = yield* first.opened;
    const p = yield* Queue.take(c.prompts);
    yield* first.finish(c, p.turn);
    for (const event of events) yield* c.emit(event);
    yield* first.whenEntry(entry);
    yield* first.session.close("Matter is quitting");
    expect(first.disk.text).toContain(kept);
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

const greeting = {
  kind: "matter" as const,
  id: FIRST_OPEN_GREETING_ID,
  text: "Only greet on this turn.",
};

it.effect(
  "a failed greeting never accompanies the person's message, on the same engine or after restart",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness();
      yield* h.session.open();
      const first = yield* h.opened;
      yield* h.session.firstWords(greeting);
      const hello = yield* Queue.take(first.prompts);
      expect(textOf(hello)).toBe(greeting.text);
      yield* first.emit({
        kind: "turn-ended",
        turn: hello.turn,
        end: { outcome: "failed", model: true },
      });
      yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === hello.turn);
      yield* h.session.firstWords(greeting);
      expect(yield* Queue.size(first.prompts)).toBe(0);
      yield* h.session.send({ text: "Read my file" });
      const next = yield* h.opened;
      expect("resume" in next.start).toBe(false);
      expect(textOf(yield* Queue.take(next.prompts))).toBe("Read my file");
      expect(h.of("matter")).toHaveLength(1);
    }),
);

it.effect(
  "a message while the greeting runs waits for its own turn and stays alone after a failed greeting",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: () => Effect.succeed({ steer: () => Effect.succeed({ kind: "joined" as const }) }),
      });
      yield* h.session.open();
      const first = yield* h.opened;
      yield* h.session.firstWords(greeting);
      const hello = yield* Queue.take(first.prompts);
      expect(greetingState(h.transcript.list()).kind).toBe("running");
      yield* h.session.send({ text: "Read my file" });
      expect(h.of("user")[0]?.delivery.state).toBe("queued");
      expect(yield* Queue.size(first.prompts)).toBe(0);
      yield* first.emit({ kind: "turn-ended", turn: hello.turn, end: { outcome: "failed" } });
      yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === hello.turn);
      const next = yield* h.opened;
      expect("resume" in next.start).toBe(false);
      expect(textOf(yield* Queue.take(next.prompts))).toBe("Read my file");
    }),
);

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

it.effect(
  "a quark's agent hears its instructions before its first prompt, and again only once they change",
  () =>
    Effect.gen(function* () {
      let instructions = "Build it.";
      const h = yield* sessionHarness({}, { deps: { instructions: () => instructions } });
      yield* h.session.send({ text: "Start" });
      const c = yield* h.opened;
      const first = yield* Queue.take(c.prompts);
      expect(textOf(first)).toContain("Build it.");
      yield* h.finish(c, first.turn);
      yield* h.session.send({ text: "Go on" });
      const second = yield* Queue.take(c.prompts);
      expect(textOf(second)).toBe("Go on");
      yield* h.finish(c, second.turn);
      instructions = "Review it.";
      yield* h.session.send({ text: "Next" });
      const text = textOf(yield* Queue.take(c.prompts));
      expect(text).toContain("Review it.");
      expect(text.endsWith("Next")).toBe(true);
    }),
);

it.effect(
  "a session taken up again hears instructions changed while it rested, and only those",
  () =>
    Effect.gen(function* () {
      for (const [instructions, heard] of [
        ["Build it.", false],
        ["Review it.", true],
      ] as const) {
        const h = yield* sessionHarness(
          {},
          {
            saved: { origin: resume, seen: null, told: digest("Build it.") },
            deps: { instructions: () => instructions },
          },
        );
        expect((yield* reply(h, "Go on")).includes(instructions)).toBe(heard);
      }
    }),
);

it.effect(
  "a turn cut short once the engine began it leaves its instructions told; one it never began doesn't",
  () =>
    Effect.gen(function* () {
      for (const began of [true, false]) {
        const asked = yield* Deferred.make<void>();
        const first = yield* sessionHarness(
          began
            ? {}
            : {
                session: () =>
                  Effect.succeed({
                    prompt: () =>
                      Deferred.succeed(asked, undefined).pipe(Effect.andThen(Effect.never)),
                  }),
              },
          { deps: { instructions: () => "Build it." } },
        );
        yield* first.session.send({ text: "Start" });
        const c = yield* first.opened;
        if (began) {
          yield* Queue.take(c.prompts);
          yield* first.whenSaved((f) => f.told !== undefined);
        } else yield* Deferred.await(asked);
        yield* first.session.close("Projects is stopping");
        const back = yield* sessionHarness(
          {},
          {
            saved: first.saved(),
            written: first.disk.text,
            deps: { instructions: () => "Build it." },
          },
        );
        expect((yield* reply(back, "Go on")).includes("Build it.")).toBe(!began);
      }
    }),
);

it.effect("the engine's words keep their order while what it was told is saved", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({}, { deps: { instructions: () => "You review notes." } });
    yield* h.session.open();
    const c = yield* h.opened;
    const writing = yield* gate;
    h.disk.beforeSession = (file) => (file.told ? writing.hold() : Promise.resolve());
    yield* h.session.send({ text: "Review this" });
    const p = yield* Queue.take(c.prompts);
    yield* writing.entered;
    for (const delta of ["I", "’ll", " call it."])
      yield* c.emit({ kind: "text", turn: p.turn, message: "m", delta });
    h.disk.beforeSession = undefined;
    yield* writing.release;
    yield* h.finish(c, p.turn);
    expect(h.of("agent").map((e) => e.text)).toEqual(["I’ll call it."]);
  }),
);

it.effect(
  "what Matter's endpoint says is told only to a session taken up again that heard another",
  () =>
    Effect.gen(function* () {
      const fresh = yield* sessionHarness({}, { deps: { announced: "Matter now." } });
      expect(yield* reply(fresh, "Start")).toBe("Start");
      for (const [told, heard] of [
        ["Matter before.", true],
        ["Matter now.", false],
      ] as const) {
        const back = yield* sessionHarness(
          {},
          {
            saved: { origin: resume, seen: null, told: digest(told) },
            deps: { announced: "Matter now." },
          },
        );
        expect((yield* reply(back, "Go on")).includes("Matter now.")).toBe(heard);
      }
    }),
);

it.effect(
  "an engine that gets a line of Matter's instructions is told them whole before its first prompt, once",
  () =>
    Effect.gen(function* () {
      let person = "The person: Sam.";
      const h = yield* sessionHarness(
        { hearsBrief: true },
        { deps: { announced: "Matter now.", instructions: () => person } },
      );
      yield* h.session.open();
      const c = yield* h.opened;
      const said = Effect.fn(function* (text: string) {
        yield* h.session.send({ text });
        const prompt = yield* Queue.take(c.prompts);
        yield* h.finish(c, prompt.turn);
        return textOf(prompt);
      });
      const first = yield* said("Start");
      expect(first.split("Matter now.")).toHaveLength(2);
      expect(first.endsWith("Start")).toBe(true);
      expect(h.of("user").map((entry) => entry.text)).toEqual(["Start"]);
      expect(yield* said("Next")).toBe("Next");
      // What the person changed is told alone: it has Matter's.
      person = "The person: Alex.";
      const changed = yield* said("Then");
      expect(changed).toContain("The person: Alex.");
      expect(changed).not.toContain("Matter now.");
      // Taken up again, it has heard them.
      const back = yield* sessionHarness(
        { hearsBrief: true },
        {
          saved: h.saved(),
          written: h.disk.text,
          deps: { announced: "Matter now.", instructions: () => person },
        },
      );
      expect(yield* reply(back, "Go on")).not.toContain("Matter now.");
    }),
);

/** A conversation whose first prompt went, with what each prompt after it was. */
const begun = Effect.fn(function* (
  script: Parameters<typeof sessionHarness>[0],
  deps: NonNullable<NonNullable<Parameters<typeof sessionHarness>[1]>["deps"]>,
) {
  const h = yield* sessionHarness(script, { deps });
  yield* h.session.open();
  const c = yield* h.opened;
  const said = Effect.fn(function* (text: string, end?: TurnEnd) {
    yield* h.session.send({ text });
    const prompt = yield* Queue.take(c.prompts);
    yield* end ? c.emit({ kind: "turn-ended", turn: prompt.turn, end }) : h.finish(c, prompt.turn);
    yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === prompt.turn);
    return textOf(prompt);
  });
  return { h, c, said };
});

it.effect(
  "a compaction on an engine that gets a line of Matter's instructions has its next prompt tell them once more, and on another doesn't",
  () =>
    Effect.gen(function* () {
      for (const hearsBrief of [true, undefined]) {
        const { h, c, said } = yield* begun(hearsBrief ? { hearsBrief } : {}, {
          announced: "Matter now.",
          instructions: () => "You review notes.",
        });
        yield* said("Start");
        const compacted = (state: "done" | "failed") =>
          c
            .emit({ kind: "compaction", turn: null, state, trigger: "manual" })
            .pipe(
              Effect.andThen(
                h.whenEntry((entry) => entry.kind === "compaction" && entry.state === state),
              ),
            );
        // One that failed left the conversation as it was.
        yield* compacted("failed");
        expect(yield* said("Next")).toBe("Next");
        yield* compacted("done");
        const after = yield* said("Then");
        expect(after.includes("Matter now.")).toBe(hearsBrief === true);
        expect(after.includes("You review notes.")).toBe(hearsBrief === true);
        expect(yield* said("Last")).toBe("Last");
      }
    }),
);

it.effect(
  "a new chat from a summary, which compacts before its first message, is told Matter's instructions with it",
  () =>
    Effect.gen(function* () {
      const fork = yield* sessionHarness(
        {
          hearsBrief: true,
          session: (connection) =>
            Effect.succeed({
              compact: connection.emit({
                kind: "compaction",
                turn: null,
                state: "done",
                trigger: "manual",
              }),
            }),
        },
        {
          saved: {
            origin: {
              kind: "fork",
              session: "s-old",
              at: "m-1",
              folder: "/work",
              compactFirst: true,
            },
            told: digest("Matter now."),
          },
          deps: { announced: "Matter now." },
        },
      );
      expect(yield* reply(fork, "Go on")).toContain("Matter now.");
    }),
);

it.effect(
  "a session the engine began of its own hears Matter's instructions again where it gets a line of them",
  () =>
    Effect.gen(function* () {
      const { c, h, said } = yield* begun({ hearsBrief: true }, { announced: "Matter now." });
      yield* said("Start");
      yield* c.emit({ kind: "session", id: "cleared-1" });
      yield* h.whenSaved((file) => file.told === undefined);
      expect(yield* said("Next")).toContain("Matter now.");
      expect(yield* said("Then")).toBe("Then");
    }),
);

it.effect("what went before a message the engine refused is told again with the next", () =>
  Effect.gen(function* () {
    const { said } = yield* begun({ hearsBrief: true }, { announced: "Matter now." });
    const refused = { outcome: "failed", cause: "signedOut", unheard: true } as const;
    expect(yield* said("Start", refused)).toContain("Matter now.");
    expect(yield* said("Start")).toContain("Matter now.");
    // A turn that failed once the engine had it is not told it again.
    expect(yield* said("Next", { outcome: "failed" })).toBe("Next");
    expect(yield* said("Then")).toBe("Then");
  }),
);

it.effect(
  "a session from before its engine got a line of Matter's instructions is told them as it is taken up again",
  () =>
    Effect.gen(function* () {
      const before = announcedTo(false, false) ?? "";
      const now = announcedTo(true, false) ?? "";
      const back = yield* sessionHarness(
        { hearsBrief: true },
        {
          saved: { origin: resume, seen: null, told: digest(before) },
          deps: { announced: now },
        },
      );
      expect(yield* reply(back, "Go on")).toContain(MATTER_TOLD);
    }),
);

test("a helper is told Matter's instructions only where its engine gets a line of them", () => {
  expect(announcedTo(false, true)).toBeUndefined();
  expect(announcedTo(true, true)).toContain(MATTER_TOLD);
});

it.effect(
  "an engine that gets a line of Matter's instructions and carries the conversation's own is told Matter's alone",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {
          hearsBrief: true,
          session: ({ start }) => Effect.succeed({ carriesInstructions: start.instructions }),
        },
        { deps: { announced: "Matter now.", instructions: () => "Be concise." } },
      );
      const first = yield* reply(h, "Start");
      expect(first).toContain("Matter now.");
      expect(first).not.toContain("Be concise.");
    }),
);

it.effect(
  "a session the engine began of its own, as Claude's /clear does, is the one saved to take up again, and hears the instructions again before its next prompt",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness(
        {},
        { deps: { instructions: () => "The person doesn't write code." } },
      );
      yield* h.session.send({ text: "Start" });
      const c = yield* h.opened;
      const first = yield* Queue.take(c.prompts);
      expect(textOf(first)).toContain("doesn't write code");
      yield* h.finish(c, first.turn);
      // The engine says it began another session, as its init after /clear does.
      yield* c.emit({ kind: "session", id: "cleared-1" });
      yield* h.session.send({ text: "Next" });
      const next = yield* Queue.take(c.prompts);
      expect(textOf(next)).toContain("doesn't write code");
      expect(textOf(next).endsWith("Next")).toBe(true);
      yield* h.whenSaved(
        (file) => file.origin.kind === "resume" && file.origin.session === "cleared-1",
      );
      // Its turns' checkpoints, where a fork cuts, are the new session's.
      yield* c.emit({
        kind: "turn-ended",
        turn: next.turn,
        end: { outcome: "completed", checkpoint: "m-2" },
      });
      const ended = yield* h.whenEntry((entry) => entry.kind === "turn" && entry.id === next.turn);
      expect(ended).toMatchObject({ checkpoint: { session: "cleared-1", at: "m-2" } });
      // Told once more, it isn't told again.
      yield* h.session.send({ text: "Then" });
      expect(textOf(yield* Queue.take(c.prompts))).toBe("Then");
    }),
);

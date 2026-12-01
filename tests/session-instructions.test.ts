import { createHash } from "node:crypto";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { sessionHarness, textOf } from "./session-harness.ts";
import { gate, reply, resume } from "./session-port-helpers.ts";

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

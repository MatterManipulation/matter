import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { EngineEnded, ModeRefused } from "../src/agent/drivers/engine.ts";
import { sessionHarness } from "./session-harness.ts";

it.effect(
  "an engine that ends as a choice applies refused nothing: the conversation stops, and no choice is asked for",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (c) =>
          Effect.succeed({
            setMode: () =>
              c
                .end("connection closed")
                .pipe(
                  Effect.andThen(Effect.fail(new EngineEnded({ message: "Connection closed" }))),
                ),
          }),
      });
      yield* h.session.open();
      const result = yield* Effect.result(h.session.setMode("auto"));
      expect(result._tag).toBe("Failure");
      yield* h.whenView((v) => v.connection.state === "stopped");
      if (result._tag === "Failure")
        expect(result.failure).toMatchObject({ code: expect.not.stringMatching("MODE_REFUSED") });
    }),
);

it.effect(
  "an engine that ends before its session goes live fails where the person sees it, rather than reading as ready",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        session: (c) => c.end("Ended while opening").pipe(Effect.as({})),
      });
      yield* h.session.open();
      yield* h.whenView((v) => v.connection.state === "failed");
    }),
);

it.effect("a reported mode fallback is a refusal, keeping the person's selected mode", () =>
  Effect.gen(function* () {
    const h = yield* sessionHarness({
      session: () =>
        Effect.succeed({
          setMode: () => Effect.fail(new ModeRefused({ message: "Kept bypassPermissions" })),
        }),
    });
    yield* h.session.open();
    expect(yield* Effect.flip(h.session.setMode("auto"))).toMatchObject({ code: "MODE_REFUSED" });
    expect(h.saved().mode).toBe("auto");
    expect((yield* h.session.view).mode).toMatchObject({
      current: "bypassPermissions",
      choice: { state: "failed", value: "auto", problem: { code: "MODE_REFUSED" } },
    });
    yield* h.session.send({ text: "work" });
    yield* h.session.setOption("model", "sonnet");
    expect((yield* h.session.view).connection.state).toBe("needsChoice");
    expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["work"]);
  }),
);

it.effect(
  "a mode the engine doesn't offer stops the session for another, saved as chosen: the turn running in the mode before stops, and a reconnect stops again",
  () =>
    Effect.gen(function* () {
      const h = yield* sessionHarness({
        catalogue: {
          mode: "bypassPermissions",
          modes: ["default", "plan", "bypassPermissions"].map((id) => ({ id, name: id })),
          options: [],
          commands: [],
          images: true,
        },
      });
      yield* h.session.send({ text: "work" });
      const c = yield* h.opened;
      yield* Queue.take(c.prompts);
      expect(yield* Effect.flip(h.session.setMode("auto"))).toMatchObject({
        code: "AGENT_MODE_UNAVAILABLE",
      });
      expect(h.saved().mode).toBe("auto");
      expect((yield* h.session.view).connection).toEqual({
        state: "needsChoice",
        option: "mode",
        saved: "auto",
      });
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      yield* h.whenEntry((e) => e.kind === "turn");
      expect(h.of("turn")).toMatchObject([{ outcome: "cancelled" }]);
      yield* h.session.send({ text: "more" });
      expect((yield* h.session.view).queued.map((m) => m.text)).toEqual(["more"]);
      yield* h.session.reconnect();
      expect((yield* h.session.view).connection).toMatchObject({
        state: "needsChoice",
        option: "mode",
      });
      const next = yield* h.opened;
      expect(yield* Queue.size(next.prompts)).toBe(0);
    }),
);

it.effect(
  "a mode the engine won't take ends it until another is picked, so nothing it begins itself runs in the mode before",
  () =>
    Effect.gen(function* () {
      let first = true;
      const h = yield* sessionHarness({
        session: () => {
          if (first) {
            first = false;
            return Effect.succeed({
              setMode: () => Effect.fail(new ModeRefused({ message: "Kept bypassPermissions" })),
            });
          }
          return Effect.succeed({});
        },
      });
      yield* h.session.open();
      const c = yield* h.opened;
      expect(yield* Effect.flip(h.session.setMode("auto"))).toMatchObject({ code: "MODE_REFUSED" });
      expect(yield* Deferred.isDone(c.released)).toBe(true);
      // Ending the scope shuts the event queue: a background task cannot start a turn.
      yield* c.emit({ kind: "turn-started", turn: "background" });
      expect(h.of("start")).toEqual([]);
      yield* h.session.setMode("default");
      yield* h.whenView((v) => v.connection.state === "ready");
      expect((yield* h.session.view).mode?.current).toBe("default");
    }),
);

it.effect(
  "a read-only agent's plan runs Matter's own tools unasked and refuses everything else, another server's questions too; the person's own plan asks them",
  () =>
    Effect.gen(function* () {
      const approval = {
        id: "p1",
        title: "Tool",
        options: [
          { id: "yes", name: "Allow", kind: "allow_once" as const },
          { id: "no", name: "Deny", kind: "reject_once" as const },
        ],
      };
      const reader = yield* sessionHarness(
        {},
        { saved: { mode: "plan" }, deps: { readOnly: true } },
      );
      yield* reader.session.send({ text: "look" });
      const c = yield* reader.opened;
      yield* Queue.take(c.prompts);
      const answers = [];
      for (const server of ["matter", "github", undefined])
        answers.push(yield* c.host.approve({ ...approval, ...(server ? { server } : {}) }));
      answers.push(
        yield* c.host.ask({
          kind: "form",
          id: "q1",
          message: "Name?",
          fields: [],
          server: "github",
        }),
      );
      expect(answers).toEqual([
        { option: "yes", unasked: true },
        { option: "no", unasked: true },
        { option: "no", unasked: true },
        { action: "decline" },
      ]);
      expect((yield* reader.session.view).approvals).toEqual([]);
      const person = yield* sessionHarness({}, { saved: { mode: "plan" } });
      yield* person.session.send({ text: "look" });
      const pc = yield* person.opened;
      yield* Queue.take(pc.prompts);
      const asking = yield* Effect.forkScoped(pc.host.approve({ ...approval, server: "matter" }));
      const view = yield* person.whenView((v) => v.approvals.length === 1);
      yield* person.session.answer(view.approvals[0]?.id ?? "", "yes");
      expect(yield* Fiber.join(asking)).toEqual({ option: "yes" });
    }),
);

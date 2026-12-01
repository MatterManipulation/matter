import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import type { Steer, SteerOutcome } from "../src/agent/drivers/engine.ts";
import { call, helperHarness, startIn } from "./helper-harness.ts";

// The person writes to an agent in Matter's wait for its subagents: the wait
// answers once the engine has their message, which the agent then reads.

const review = { engine: "codex", description: "Review", prompt: "Review it." };
type H = Effect.Success<ReturnType<typeof helperHarness>>;
type Session = H["parent"];
const joined: SteerOutcome = { kind: "joined" };

/** Lets a forked call reach where it waits. */
const settle = Effect.repeat(Effect.yieldNow, { times: 200 });

/** An engine's steering, as it happened: `holds`, it holds a message for the
 * turn's next step (Claude Code, OpenCode, Pi) until `takes` says it took it;
 * else it takes it at once (Codex, Antigravity). */
const steering = Effect.fn(function* (holds: boolean) {
  const order: string[] = [];
  const takes = yield* Deferred.make<SteerOutcome>();
  const script = {
    session: () =>
      Effect.succeed({
        steer: (input: Steer) =>
          Effect.gen(function* () {
            // On its way to the engine a while.
            order.push("sent");
            yield* settle;
            order.push("has it");
            if (!holds) return { kind: "joined" as const };
            if (input.held) yield* input.held;
            const outcome = yield* Deferred.await(takes);
            order.push("taken");
            return outcome;
          }),
      }),
  };
  return { order, takes, script };
});

/** A turn of `on`'s agent that waits for its helpers with each input. */
const waitsIn = Effect.fn(function* (on: Session, order: string[], inputs: object[] = [{}]) {
  const waits = yield* Effect.forEach(inputs, (input) =>
    Effect.forkScoped(
      Effect.tap(on.session.subagent({ tool: "wait", input }), () =>
        Effect.sync(() => void order.push("answer")),
      ),
    ),
  );
  yield* settle;
  for (const each of waits) expect(each.pollUnsafe()).toBeUndefined();
  return waits;
});
const turnOf = Effect.fn(function* (h: H) {
  yield* h.parent.session.send({ text: "Wait for it" });
  const c = h.connected.current ?? (yield* h.parent.opened);
  h.connected.current = c;
  return { c, p: yield* Queue.take(c.prompts) };
});
const writes = (on: Session, text = "Skip the docs.") =>
  Effect.andThen(on.session.send({ text }), Effect.repeat(settle, { times: 3 }));
const SAYS =
  /^The person wrote to you\.\n\n"Review" on Codex .*: working for \d+s: .*\n\n1 still at work/;

it.effect.each(["holds it for the next step", "takes it at once"] as const)(
  "a message of the person's ends the wait once, after the engine that %s has it",
  (how) =>
    Effect.gen(function* () {
      const { order, takes, script } = yield* steering(how === "holds it for the next step");
      const h = yield* helperHarness({ parentScript: script });
      const id = (yield* call(h, "sa1", review)).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const turn = yield* turnOf(h);
      const [wait] = yield* waitsIn(h.parent, order);
      yield* writes(h.parent);
      expect(wait?.pollUnsafe()).toBeDefined();
      if (wait) expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
      expect(order).toEqual(["sent", "has it", "answer"]);
      // The agent then reads it, in the same turn.
      yield* Deferred.succeed(takes, joined);
      yield* h.parent.whenEntry(
        (entry) =>
          entry.kind === "user" &&
          entry.text === "Skip the docs." &&
          entry.delivery.state === "accepted" &&
          entry.delivery.turn === turn.p.turn,
      );
      // Its helper works on, and its report comes as a message.
      expect((yield* child.session.view).running).toBe(true);
      yield* c.emit({ kind: "text", turn: work.turn, message: "m1", delta: "All green." });
      yield* child.finish(c, work.turn);
      const told = yield* h.parent.whenEntry((entry) => entry.id === `helper:${id}:${work.turn}`);
      expect(told.kind === "matter" && told.delivery.state).not.toBe("carried");
      expect(told.kind === "matter" && told.data).toContain("All green.");
    }),
);

it.effect("both waits of a conversation are answered", () =>
  Effect.gen(function* () {
    const { order, script } = yield* steering(true);
    const h = yield* helperHarness({ parentScript: script });
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* turnOf(h);
    const waits = yield* waitsIn(h.parent, order, [{}, { subagents: [id] }]);
    yield* writes(h.parent);
    for (const wait of waits) expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
  }),
);

it.effect("a wait begun with the person's message unread is answered at once", () =>
  Effect.gen(function* () {
    const { script } = yield* steering(true);
    const h = yield* helperHarness({ parentScript: script });
    const id = (yield* call(h, "sa1", review)).id;
    yield* Queue.take((yield* h.child(id).opened).prompts);
    yield* turnOf(h);
    yield* writes(h.parent);
    const wait = yield* Effect.forkScoped(h.parent.session.subagent({ tool: "wait", input: {} }));
    yield* settle;
    expect(wait.pollUnsafe()).toBeDefined();
    expect((yield* Fiber.join(wait)).text).toMatch(SAYS);
  }),
);

it.effect.each(["a command", "one its engine can't take", "Matter's own"] as const)(
  "what waits for the turn's end, or isn't the person's, ends no wait: %s",
  (what) =>
    Effect.gen(function* () {
      const { order, script } = yield* steering(what !== "one its engine can't take");
      const refuses = {
        session: () =>
          Effect.succeed({ steer: () => Effect.succeed({ kind: "not-taken" as const }) }),
      };
      const h = yield* helperHarness({
        parentScript: what === "one its engine can't take" ? refuses : script,
      });
      const id = (yield* call(h, "sa1", review)).id;
      yield* Queue.take((yield* h.child(id).opened).prompts);
      yield* turnOf(h);
      const [wait] = yield* waitsIn(h.parent, order);
      if (what === "Matter's own")
        yield* Effect.andThen(
          h.parent.session.fromMatter({ kind: "matter", id: "m1", text: "Task t-1 finished." }),
          Effect.repeat(settle, { times: 3 }),
        );
      else yield* writes(h.parent, what === "a command" ? "/compact" : "Skip the docs.");
      expect(wait?.pollUnsafe()).toBeUndefined();
      if (wait) yield* Fiber.interrupt(wait);
    }),
);

it.effect(
  "a message to a lead leaves its subagent's own wait, and one to the subagent ends that",
  () =>
    Effect.gen(function* () {
      const { order, script } = yield* steering(true);
      const h = yield* helperHarness({ parentScript: script, childScript: script });
      const id = (yield* call(h, "sa1", { ...review, engine: "claude" })).id;
      const child = h.child(id);
      const c = yield* child.opened;
      const work = yield* Queue.take(c.prompts);
      const below = yield* startIn(child, c, work.turn, "sb1", review);
      yield* Queue.take((yield* h.child(below.id).opened).prompts);
      yield* turnOf(h);
      const [inner] = yield* waitsIn(child, order);
      yield* writes(h.parent);
      expect(inner?.pollUnsafe()).toBeUndefined();
      yield* writes(child);
      expect(inner?.pollUnsafe()).toBeDefined();
      if (inner) expect((yield* Fiber.join(inner)).text).toMatch(SAYS);
    }),
);

it.effect("a started subagent's answer says that its end wakes its starter", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const { text } = yield* call(h, "sa1", review);
    expect(text).toContain("Its reports come as messages from Matter, which wake you");
    expect(text).toContain("end your turn when none is left");
    expect(text).toContain("only when this turn needs its result");
  }),
);

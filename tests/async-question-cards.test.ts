import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { expect, test } from "vitest";
import { publicEntries } from "../src/agent/public-agent.ts";
import type { Entry } from "../src/home/transcript.ts";
import { call, helperHarness } from "./helper-harness.ts";
import { textOf } from "./session-harness.ts";

// A question an engine asks without waiting (Codex's asynchronous one,
// `DriverHost.askAsync`): its card outlives the turn, and its answer goes to
// the agent as the next message.
const question = {
  kind: "agent" as const,
  id: "call_async",
  fields: [
    {
      key: "q0",
      title: "Which colour should the button use?",
      kind: "choice" as const,
      required: true,
      options: [
        { value: "Blue", title: "Blue" },
        { value: "Green", title: "Green" },
      ],
      own: true as const,
    },
  ],
};

/** A Codex helper that asked without waiting and ended its turn. */
const asked = Effect.fn(function* (h: Effect.Success<ReturnType<typeof helperHarness>>) {
  const result = yield* call(h, "Paint", {
    engine: "codex",
    description: "Paint",
    prompt: "Paint the button.",
  });
  const helper = result.id;
  const child = h.child(helper);
  const c = yield* child.opened;
  const work = yield* Queue.take(c.prompts);
  yield* c.host.askAsync(question);
  const view = yield* child.whenView((v) => v.questions.length === 1);
  yield* child.finish(c, work.turn);
  return { helper, child, c, id: view.questions[0]?.id ?? "" };
});

it.effect("the card outlives its turn and Stop, and the person's answer is the next turn", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* asked(h);
    // Its turn ended: the card still waits.
    expect((yield* a.child.session.view).questions.map((each) => each.id)).toEqual([a.id]);
    yield* a.child.session.reply(a.id, {
      action: "accept",
      content: { q0: { own: "A dark green" } },
    });
    const next = yield* Queue.take(a.c.prompts);
    expect(textOf(next)).toBe("Which colour should the button use?\nA dark green");
    // Answered, its card is gone.
    expect((yield* a.child.session.view).questions).toEqual([]);
    // The row says the answer to the person; the message carrying it draws nothing.
    const kept = yield* a.child.whenEntry((e) => e.kind === "asked");
    expect(kept).toMatchObject({ reply: { kind: "answered" } });
    const carrier = a.child.of("matter").find((e) => e.answering === a.id);
    expect(carrier?.delivery).toMatchObject({ turn: next.turn });
    expect(publicEntries(a.child.of("matter")).map((e) => e.id)).not.toContain(carrier?.id);
    // A Stop of the turn the answer started leaves a later card alone.
    yield* a.c.host.askAsync(question);
    const later = yield* a.child.whenView((v) => v.questions.length === 1);
    yield* a.child.session.stop();
    yield* a.child.whenEntry((e) => e.kind === "turn" && e.id === next.turn);
    expect((yield* a.child.session.view).questions.map((each) => each.id)).toEqual(
      later.questions.map((each) => each.id),
    );
  }),
);

it.effect("its starter answers it, and the helper's next turn is its starter's work", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* asked(h);
    yield* h.parent.whenEntry((e) => e.id === `helper-question:${a.id}`);
    expect(
      yield* h.helpers
        .forStarter({ kind: "matter" }, "claude")
        .answer({ question: a.id, answers: { q0: "Blue" } }),
    ).toMatchObject({ failed: false });
    const next = yield* Queue.take(a.c.prompts);
    expect(textOf(next)).toBe("Which colour should the button use?\nBlue");
    expect((yield* a.child.session.view).questions).toEqual([]);
    expect(yield* a.child.whenEntry((e) => e.kind === "asked")).toMatchObject({
      answeredBy: "claude",
    });
    yield* a.child.finish(a.c, next.turn);
    // That turn's end reaches the starter as the helper's answer.
    yield* h.parent.whenEntry(
      (e) => e.kind === "matter" && e.id === `helper:${a.helper}:${next.turn}`,
    );
  }),
);

it.effect("a decline sends nothing, and the connection's end takes the card", () =>
  Effect.gen(function* () {
    const h = yield* helperHarness();
    const a = yield* asked(h);
    yield* a.child.session.reply(a.id, { action: "decline" });
    yield* a.child.whenEntry((e) => e.kind === "asked");
    yield* a.child.whenView((v) => v.questions.length === 0);
    expect(a.child.of("matter").filter((e) => e.answering !== undefined)).toEqual([]);
    expect(yield* Queue.poll(a.c.prompts)).toMatchObject({ _tag: "None" });
    yield* a.c.host.askAsync(question);
    yield* a.child.whenView((v) => v.questions.length === 1);
    yield* a.child.session.reconnect();
    yield* a.child.whenView((v) => v.questions.length === 0);
  }),
);

test("an answer's message that never reached the agent reads as not delivered; one that did draws nothing", () => {
  const carrier = (delivery: Extract<Entry, { kind: "matter" }>["delivery"]): Entry => ({
    kind: "matter",
    id: "answer",
    at: 1,
    text: "Which colour should the button use?\nGreen",
    answering: "question",
    delivery,
  });
  const sent = { turn: "t1" };
  // Taken by the engine, or on its way: the question's own row says the answer.
  expect(publicEntries([carrier({ state: "accepted", ...sent })])).toEqual([]);
  expect(publicEntries([carrier({ state: "sending", ...sent })])).toEqual([]);
  // Refused, dropped by Stop, or lost with the engine: the person reads that it never arrived.
  for (const delivery of [
    { state: "rejected" as const, reason: "Codex needs you to sign in again." },
    { state: "dropped" as const },
    { state: "unknown" as const, ...sent },
  ])
    expect(publicEntries([carrier(delivery)])).toMatchObject([
      { kind: "message", text: "Which colour should the button use?\nGreen", delivery },
    ]);
});

import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import { expect } from "vitest";
import { opened } from "./codex-test-session.ts";
import { fakeHost } from "./fake-engine.ts";

for (const withdraw of ["resolved", "turn-ended", "session-ended"] as const) {
  it.effect(`a ${withdraw} signal interrupts an unanswered approval`, () =>
    Effect.gen(function* () {
      const asked = yield* Deferred.make<void>();
      const withdrawn = yield* Deferred.make<void>();
      const host = fakeHost({
        approve: () =>
          Deferred.succeed(asked, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Deferred.succeed(withdrawn, undefined)),
          ),
      });
      const side = yield* opened({}, {}, host);
      yield* side.prompt();
      yield* side.say({
        id: 900,
        method: "item/commandExecution/requestApproval",
        params: {
          threadId: "thread",
          turnId: "native-turn",
          itemId: "exec",
          command: "touch a.txt",
          reason: null,
          commandActions: [],
        },
      });

      yield* Deferred.await(asked);

      if (withdraw === "resolved")
        yield* side.say({
          method: "serverRequest/resolved",
          params: { threadId: "thread", requestId: 900 },
        });
      else if (withdraw === "turn-ended") yield* side.completed();
      else yield* side.exit("Engine crash");

      yield* Deferred.await(withdrawn);
    }),
  );
}
it.effect("a host's approval decision is returned on the exact wire request", () =>
  Effect.gen(function* () {
    const side = yield* opened(
      {},
      {},
      fakeHost({ approve: () => Effect.succeed({ option: "0" }) }),
    );
    yield* side.prompt();
    yield* side.say({
      id: 900,
      method: "item/commandExecution/requestApproval",
      params: {
        threadId: "thread",
        turnId: "native-turn",
        itemId: "exec",
        command: "touch a.txt",
        reason: null,
        commandActions: [],
      },
    });
    expect(yield* Queue.take(side.replies)).toEqual({
      jsonrpc: "2.0",
      id: 900,
      result: { decision: "accept" },
    });
  }),
);
it.effect("a prompt held behind an engine turn is withdrawn by Stop", () =>
  Effect.gen(function* () {
    const side = yield* opened();
    yield* side.say({
      method: "turn/started",
      params: { threadId: "thread", turn: { id: "remote", status: "inProgress", error: null } },
    });
    // Work proves this is a remote turn, rather than an unclaimed compaction.
    yield* side.say({
      method: "item/started",
      params: {
        threadId: "thread",
        turnId: "remote",
        item: { type: "agentMessage", id: "message", text: "Working", phase: "commentary" },
      },
    });
    yield* side.event("turn-started");
    const prompt = yield* side.session
      .prompt({ input: [], turn: "held", speaker: "person" })
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Effect.yieldNow;
    yield* side.session.interrupt;
    expect(yield* Fiber.join(prompt)).toMatchObject({ _tag: "ENGINE_REFUSED" });
    expect(side.written.some((line) => line.method === "turn/start")).toBe(false);
  }),
);

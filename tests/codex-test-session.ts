import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type {
  DriverHost,
  EngineEnded,
  EngineEvent,
  SessionStart,
} from "../src/agent/drivers/engine.ts";
import { type Answers, server } from "./codex-test-server.ts";
import { fakeHost } from "./fake-engine.ts";

export const START: SessionStart = {
  folder: "/work",
  mode: "agent",
  choices: {},
  endpoint: { url: "http://localhost/mcp", token: "endpoint-token" },
};
export const opened = Effect.fn(function* (
  start: Partial<SessionStart> = {},
  answers: Answers = {},
  host: DriverHost = fakeHost(),
) {
  const side = yield* server(answers);
  const session = yield* side.driver.open({ ...START, ...start }, host);
  const events = yield* Queue.unbounded<EngineEvent, EngineEnded>();
  yield* session.events.pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.catch((error) => Queue.fail(events, error)),
    Effect.forkScoped,
  );
  const event = (kind: EngineEvent["kind"]) =>
    Effect.gen(function* () {
      for (;;) {
        const next = yield* Queue.take(events);
        if (next.kind === kind) return next;
      }
    });
  const prompt = Effect.fn(function* (text = "Hi", turn = "turn-1") {
    const fiber = yield* session
      .prompt({ input: [{ kind: "text", text }], turn, speaker: "person" })
      .pipe(Effect.forkScoped);
    const request = yield* side.request("turn/start");
    yield* side.answer(request.id, { turn: { id: "native-turn" } });
    yield* side.say({
      method: "turn/started",
      params: {
        threadId: session.id,
        turn: { id: "native-turn", status: "inProgress", error: null },
      },
    });
    yield* Fiber.join(fiber);
    return request;
  });
  const completed = (status = "completed") =>
    side.say({
      method: "turn/completed",
      params: { threadId: session.id, turn: { id: "native-turn", status, error: null } },
    });
  return { ...side, session, events, event, prompt, completed };
});

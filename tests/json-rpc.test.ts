import { it } from "@effect/vitest";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { type Ended, EngineRefused } from "../src/agent/drivers/engine.ts";
import { EXIT_DRAIN, jsonRpcPeer, type PeerHandlers } from "../src/agent/drivers/json-rpc.ts";

const ok = Schema.Struct({ ok: Schema.Literal(true) });
const scripted = Effect.fn(function* (handlers: Partial<PeerHandlers> = {}, stalled = false) {
  const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
  const written = yield* Queue.unbounded<Record<string, unknown>>();
  const notifications = yield* Queue.unbounded<{ method: string; params: unknown }>();
  const exited = yield* Deferred.make<Ended>();
  const peer = yield* jsonRpcPeer(
    {
      write: (bytes) =>
        Effect.gen(function* () {
          if (stalled) return yield* Effect.never;
          yield* Queue.offer(written, JSON.parse(String(bytes)));
        }),
      output: Stream.fromQueue(output),
      exited: Deferred.await(exited),
    },
    {
      notification: (method, params) =>
        Queue.offer(notifications, { method, params }).pipe(Effect.asVoid),
      request: () => Effect.void,
      ...handlers,
    },
  );
  return {
    peer,
    written,
    notifications,
    say: (line: unknown) =>
      Queue.offer(
        output,
        new TextEncoder().encode(`${typeof line === "string" ? line : JSON.stringify(line)}\n`),
      ),
    exit: (ended: Ended) => Deferred.succeed(exited, ended),
    close: Queue.end(output),
  };
});
it.effect("a request resolves with the answer read by its schema", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const answer = yield* side.peer
      .request("thread/start", { cwd: "/w" }, ok)
      .pipe(Effect.forkScoped);
    expect(yield* Queue.take(side.written)).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "thread/start",
      params: { cwd: "/w" },
    });
    yield* side.say({ id: 1, result: { ok: true, future: true } });
    expect(yield* Fiber.join(answer)).toEqual({ ok: true });
  }),
);
it.effect("a schema failure is unreadable", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const answer = yield* side.peer
      .request("model/list", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* side.say({ id: 1, result: { models: [] } });
    expect(yield* Fiber.join(answer)).toMatchObject({ _tag: "ENGINE_UNREADABLE" });
  }),
);
it.effect("an error answer keeps the engine's words", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const answer = yield* side.peer
      .request("turn/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* side.say({ id: 1, error: { code: -32600, message: "no such thread" } });
    expect(yield* Fiber.join(answer)).toMatchObject({
      _tag: "ENGINE_REFUSED",
      message: "turn/start: no such thread",
    });
  }),
);
it.effect("out of order replies reach their own requests", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const first = yield* side.peer.request("a", {}, Schema.String).pipe(Effect.forkScoped);
    const second = yield* side.peer.request("b", {}, Schema.String).pipe(Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* Queue.take(side.written);
    yield* side.say({ id: 2, result: "second" });
    yield* side.say({ id: 1, result: "first" });
    expect(yield* Fiber.join(first)).toBe("first");
    expect(yield* Fiber.join(second)).toBe("second");
  }),
);
it.effect("notifications arrive in wire order", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    yield* side.say({ method: "turn/started", params: { turn: { id: "t" } } });
    yield* side.say({ method: "item/agentMessage/delta", params: { delta: "Hi" } });
    expect(yield* Queue.take(side.notifications)).toEqual({
      method: "turn/started",
      params: { turn: { id: "t" } },
    });
    expect(yield* Queue.take(side.notifications)).toEqual({
      method: "item/agentMessage/delta",
      params: { delta: "Hi" },
    });
  }),
);
it.effect("server requests receive results and coded refusals", () =>
  Effect.gen(function* () {
    const side = yield* scripted({
      request: (method) =>
        method === "item/tool/requestUserInput"
          ? Effect.succeed({ answers: { color: ["blue"] } })
          : Effect.fail(new EngineRefused({ message: "Matter doesn't take that" })),
    });
    yield* side.say({ id: "q1", method: "item/tool/requestUserInput", params: {} });
    yield* side.say({ id: "q2", method: "attestation/generate", params: {} });
    const replies = [yield* Queue.take(side.written), yield* Queue.take(side.written)];
    expect(replies).toContainEqual({
      jsonrpc: "2.0",
      id: "q1",
      result: { answers: { color: ["blue"] } },
    });
    expect(replies).toContainEqual({
      jsonrpc: "2.0",
      id: "q2",
      error: { code: -32603, message: "Matter doesn't take that" },
    });
  }),
);
it.effect("closing fails pending and future requests", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const waiting = yield* side.peer
      .request("turn/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* side.close;
    expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "ENGINE_ENDED" });
    expect(yield* side.peer.ended.pipe(Effect.flip)).toMatchObject({
      message: "The engine's connection closed",
    });
    expect(yield* side.peer.request("turn/start", {}, ok).pipe(Effect.flip)).toMatchObject({
      _tag: "ENGINE_ENDED",
    });
  }),
);
it.effect("broken frames fail unreadably and stop dispatch", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const waiting = yield* side.peer
      .request("thread/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* side.say("not json");
    yield* side.say({ method: "turn/started", params: {} });
    expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "ENGINE_UNREADABLE" });
    expect(yield* Queue.size(side.notifications)).toBe(0);
  }),
);
it.effect("Matter's end fails pending requests with its reason", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const waiting = yield* side.peer
      .request("turn/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* side.peer.end("Matter is quitting");
    expect(yield* Fiber.join(waiting)).toMatchObject({
      _tag: "ENGINE_ENDED",
      message: "Matter is quitting",
    });
  }),
);
it.effect("blocked writes fail on Matter's end without delaying it", () =>
  Effect.gen(function* () {
    const side = yield* scripted({}, true);
    const asked = yield* side.peer
      .request("turn/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    const told = yield* side.peer
      .notify("initialized", undefined)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* side.peer.end("Matter is quitting");
    expect(yield* Fiber.join(asked)).toMatchObject({
      _tag: "ENGINE_ENDED",
      message: "Matter is quitting",
    });
    expect(yield* Fiber.join(told)).toMatchObject({
      _tag: "ENGINE_ENDED",
      message: "Matter is quitting",
    });
  }),
);
it.effect("blocked writes fail when the connection closes", () =>
  Effect.gen(function* () {
    const side = yield* scripted({}, true);
    const asked = yield* side.peer
      .request("turn/start", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* side.close;
    expect(yield* Fiber.join(asked)).toMatchObject({ _tag: "ENGINE_ENDED" });
  }),
);
it.effect("process exit while stdout stays open drains buffered replies, then settles once", () =>
  Effect.gen(function* () {
    const side = yield* scripted();
    const answered = yield* side.peer.request("turn/reply", {}, ok).pipe(Effect.forkScoped);
    const pending = yield* side.peer
      .request("turn/hung", {}, ok)
      .pipe(Effect.flip, Effect.forkScoped);
    yield* Queue.take(side.written);
    yield* Queue.take(side.written);
    // Process dies with SIGKILL while a descendant keeps stdout open.
    yield* side.exit({ code: null, signal: "SIGKILL" });
    // A reply already in the pipe still drains within the bounded window.
    yield* side.say({ id: 1, result: { ok: true } });
    expect(yield* Fiber.join(answered)).toEqual({ ok: true });
    // Once the drain window elapses, pending requests and ended settle once with ENGINE_ENDED.
    yield* TestClock.adjust(EXIT_DRAIN);
    expect(yield* Fiber.join(pending)).toMatchObject({
      _tag: "ENGINE_ENDED",
      detail: { report: "it was ended by SIGKILL" },
    });
    expect(yield* side.peer.ended.pipe(Effect.flip)).toMatchObject({
      _tag: "ENGINE_ENDED",
      detail: { report: "it was ended by SIGKILL" },
    });
  }),
);

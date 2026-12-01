import type { ServerResponse } from "node:http";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect } from "vitest";
import { makeToolStreams } from "../src/quark-host/endpoint-streams.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";

/** Matter's state with one running quark whose one tool says `description`. */
const withTool = (description: string): MatterState => ({
  quarks: [
    {
      status: "ready",
      manifest: {
        id: "probe",
        operations: [
          {
            name: "matter_probe_read",
            title: "Read",
            description,
            inputSchema: { type: "object" },
          },
        ],
      },
    } as unknown as QuarkDescriptor,
  ],
  permissions: { installations: {}, seeWindows: true },
  hostStatus: "ready",
});

/** A response whose socket takes each write while `reads`, as its client reading does. */
const response = Effect.fn(function* (reads: boolean) {
  const opened = yield* Deferred.make<void>();
  const writes = yield* Queue.unbounded<string>();
  const seen = { ended: false };
  const fake = {
    writeHead: () => {
      Deferred.doneUnsafe(opened, Effect.void);
      return fake;
    },
    flushHeaders: () => {},
    write: (chunk: string) => {
      Queue.offerUnsafe(writes, chunk);
      return reads;
    },
    end: () => {
      seen.ended = true;
    },
  };
  return { response: fake as unknown as ServerResponse, opened, writes, seen };
});

it.effect("a stream tells its client each time the tools move, and stays open while it reads", () =>
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make(withTool("One"));
    const streams = yield* makeToolStreams(state, yield* Effect.scope);
    const client = yield* response(true);
    yield* Effect.forkScoped(streams.serve(client.response, "a", undefined, Effect.succeed(true)));
    yield* Deferred.await(client.opened);
    yield* SubscriptionRef.set(state, withTool("Two"));
    expect(yield* Queue.take(client.writes)).toContain("notifications/tools/list_changed");
    yield* SubscriptionRef.set(state, withTool("Three"));
    expect(yield* Queue.take(client.writes)).toContain("notifications/tools/list_changed");
    expect(client.seen.ended).toBe(false);
  }),
);

it.effect(
  "a stream whose client stopped reading ends, rather than Matter holding what it doesn't read",
  () =>
    Effect.gen(function* () {
      const state = yield* SubscriptionRef.make(withTool("One"));
      const streams = yield* makeToolStreams(state, yield* Effect.scope);
      const client = yield* response(false);
      const served = yield* Effect.forkScoped(
        streams.serve(client.response, "a", undefined, Effect.succeed(true)),
      );
      yield* Deferred.await(client.opened);
      yield* SubscriptionRef.set(state, withTool("Two"));
      yield* Fiber.join(served);
      expect(yield* Queue.size(client.writes)).toBe(1);
      expect(client.seen.ended).toBe(true);
    }),
);

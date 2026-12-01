import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import { makeLink } from "../src/agent/engine-session/link.ts";

for (const owner of ["connection", "session"] as const) {
  it.effect(`ending the ${owner} releases an unfinished connection request`, () =>
    Effect.gen(function* () {
      const parent = yield* Scope.fork(yield* Effect.scope);
      const link = yield* makeLink(parent);
      const started = yield* Deferred.make<void>();
      const released = yield* Deferred.make<void>();
      yield* link
        .scoped(
          Effect.acquireUseRelease(
            Deferred.succeed(started, undefined),
            () => Effect.never,
            () => Deferred.succeed(released, undefined),
          ),
        )
        .pipe(Effect.forkScoped);
      yield* Deferred.await(started);
      yield* Scope.close(owner === "session" ? parent : link.scope, Exit.void);
      expect(yield* Deferred.isDone(released)).toBe(true);
      expect(link.ended).toBe(true);
    }),
  );
}

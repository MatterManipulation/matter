import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import type { ApprovalRequest, Catalogue } from "../src/agent/drivers/engine.ts";

export const catalogue: Catalogue = {
  mode: "bypassPermissions",
  modes: [
    "default",
    "auto",
    "bypassPermissions",
    "plan",
    "read-only",
    "agent",
    "agent-full-access",
  ].map((id) => ({ id, name: id })),
  options: [
    {
      id: "model",
      name: "Model",
      current: "opus",
      values: ["opus", "sonnet"].map((value) => ({ value, name: value })),
    },
  ],
  commands: [],
  images: true,
};
export const approval = (id = "a", call?: string): ApprovalRequest => ({
  id,
  call,
  title: "Remove files",
  options: [
    { id: "yes", name: "Yes", kind: "allow_once" },
    { id: "no", name: "No", kind: "reject_once" },
  ],
});
/** A question an agent asks, its caller may answer it. */
export const question = {
  kind: "agent" as const,
  id: "q1",
  fields: [
    {
      key: "target",
      title: "Which target?",
      kind: "choice" as const,
      required: true,
      options: [
        { value: "linux", title: "Linux" },
        { value: "mac", title: "macOS" },
      ],
    },
  ],
};
export const gate = Effect.gen(function* () {
  const entered = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  return {
    entered: Deferred.await(entered),
    release: Deferred.succeed(released, undefined),
    hold: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(released))),
  };
});
export const diskGate = Effect.gen(function* () {
  const entered = yield* Queue.unbounded<void>();
  const done = Promise.withResolvers<void>();
  const release = Effect.sync(() => done.resolve());
  yield* Effect.addFinalizer(() => release);
  return {
    entered: Queue.take(entered),
    release,
    hold: async () => {
      Queue.offerUnsafe(entered, undefined);
      await done.promise;
    },
  };
});

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Call, defineQuark, implement, Quark, Web } from "@matter/sdk/backend";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { HANDLE, PROFILE, Probe } from "./service.js";

export default defineQuark({
  services: [Probe],
  start: Effect.gen(function* () {
    const quark = yield* Quark;
    yield* Effect.addFinalizer(() =>
      Web.dispatch(HANDLE, { expectedRevision: "1", command: { kind: "reload" } }).pipe(
        Effect.matchEffect({
          onSuccess: () => Effect.promise(() => writeFile(join(quark.dataDir, "stop-web"), "sent")),
          onFailure: (failure) =>
            Effect.promise(() => writeFile(join(quark.dataDir, "stop-web"), failure.reason)),
        }),
      ),
    );
    let remembered: Call["Service"] | undefined;
    const dispatch = Web.dispatch(HANDLE, { expectedRevision: "1", command: { kind: "reload" } });
    return [
      implement(Probe, {
        create: () => Web.create(PROFILE),
        dispatch: () => dispatch,
        cancel: Effect.fn("Probe.cancel")(function* () {
          const pending = yield* Effect.forkScoped(dispatch);
          yield* Web.configure(HANDLE, {});
          yield* Fiber.interrupt(pending);
        }),
        invalid: () =>
          Web.dispatch(HANDLE, { expectedRevision: "1", command: { kind: "zoom", factor: 50 } }),
        remember: Effect.fn("Probe.remember")(function* () {
          remembered = yield* Call;
        }),
        stale: () =>
          remembered
            ? Effect.provideService(dispatch, Call, remembered)
            : Effect.die("No remembered call"),
        event: Effect.fn("Probe.event")(function* () {
          const waiting = yield* Effect.forkScoped(Stream.runCollect(Stream.take(Web.events, 1)), {
            startImmediately: true,
          });
          const also = yield* Effect.forkScoped(Stream.runCollect(Stream.take(Web.events, 1)), {
            startImmediately: true,
          });
          // Both subscriptions are waiting before main sends the event.
          yield* Web.configure(HANDLE, {});
          const event = yield* Fiber.join(waiting);
          return { event, also: yield* Fiber.join(also), surfaces: yield* Web.surfaces };
        }),
      }),
    ];
  }),
});

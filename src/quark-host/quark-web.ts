import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { Call, Web } from "../sdk/backend/services.ts";
import { WebFailed } from "../sdk/failures.ts";
import type { WebEvent, WebHandle, WebRecording, WebRequest, WebSurfaceState } from "../sdk/web.ts";
import { isFailure, type Native } from "./quark-natives.ts";

/** One process's surfaces and shared event stream. A request stopped here
 * is stopped in main by name (`WebCancel`); a surface's close is asked
 * outside any call, as its creating call may be over. */
export const quarkWeb = Effect.fn("Web.bind")(function* (native: () => Native) {
  const states = yield* Ref.make(new Map<WebHandle, WebSurfaceState>());
  const events = yield* PubSub.bounded<WebEvent>(16_384);
  yield* Effect.addFinalizer(() => PubSub.shutdown(events));
  const request = Effect.fn("Web.request")(function* (request: WebRequest, bindCall = true) {
    const call = bindCall ? yield* Effect.serviceOption(Call) : Option.none();
    const id = `web-${randomUUID()}`;
    const answer = yield* native()
      .Web({
        id,
        request,
        ...(Option.isSome(call) ? { call: call.value.id } : {}),
      })
      .pipe(
        Effect.catch((failure) =>
          isFailure(failure) && failure.code !== undefined
            ? Effect.fail(new WebFailed({ reason: failure.code, description: failure.message }))
            : Effect.die(failure),
        ),
        Effect.onInterrupt(() => Effect.ignore(native().WebCancel({ id }, { discard: true }))),
      );
    return answer.value;
  });
  // Main releases this run's pages as it stops the quark. Its explicit
  // refusal then is normal; a cleanup failure while it runs remains a warning.
  const release = (operation: WebRequest, warning: string) =>
    request(operation, false).pipe(
      Effect.catch((error) =>
        error.reason === "QUARK_STOPPING" ? Effect.void : Effect.logWarning(warning, error),
      ),
    );
  const service = Web.of({
    create: Effect.fn("Web.create")(function* (profile) {
      return yield* Effect.acquireRelease(
        request({ op: "create", profile }).pipe(Effect.map((handle) => handle as WebHandle)),
        (handle) => release({ op: "close", handle }, "A web surface could not close"),
      );
    }),
    clearProfile: Effect.fn("Web.clearProfile")(function* (profile) {
      yield* request({ op: "clear-profile", profile });
    }),
    dispatch: Effect.fn("Web.dispatch")(function* (handle, dispatch) {
      return yield* request({ op: "dispatch", handle, dispatch });
    }),
    configure: Effect.fn("Web.configure")(function* (handle, directives) {
      yield* request({ op: "configure", handle, directives });
    }),
    answer: Effect.fn("Web.answer")(function* (id, answer) {
      yield* request({ op: "answer", id, answer });
    }),
    cancelDownload: Effect.fn("Web.cancelDownload")(function* (id) {
      yield* request({ op: "cancel-download", id });
    }),
    // Asked in its call, and let go outside any: the call may be over by then.
    record: Effect.fn("Web.record")(function* (handle, options) {
      const { id } = yield* Effect.acquireRelease(
        request({ op: "record", handle, ...options }).pipe(
          Effect.map((started) => started as { id: string }),
        ),
        ({ id }) => release({ op: "discard-recording", id }, "A recording could not be discarded"),
      );
      return {
        id,
        stop: request({ op: "stop-recording", id }).pipe(
          Effect.map((recording) => recording as WebRecording),
        ),
      };
    }),
    devTools: Effect.fn("Web.devTools")(function* (handle, input) {
      yield* request({ op: "devtools", handle, ...input });
    }),
    surfaces: Ref.get(states).pipe(Effect.map((states) => [...states.values()])),
    events: Stream.fromPubSub(events),
  });
  const receive = Effect.fn("Web.event")(function* (event: WebEvent) {
    yield* Ref.update(states, (previous) => {
      const next = new Map(previous);
      if (event.type === "state") next.set(event.state.handle, event.state);
      if (event.type === "closed") next.delete(event.handle);
      return next;
    });
    yield* PubSub.publish(events, event);
  });
  return { service, receive };
});

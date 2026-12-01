import * as Effect from "effect/Effect";

/** Ends when `signal` aborts: a request's, as its client gives up waiting
 * for the answer and goes (`HttpServerRequest.toWeb`'s signal, `socket.ts`). */
export const abandoned = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const done = () => resume(Effect.void);
    if (signal.aborted) return done();
    signal.addEventListener("abort", done, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", done));
  });

// A call's services are the call's: one used once its call has answered (from
// work its handler forked that outlived it) is the quark's bug, and dies, so
// the run's reporter writes it to the quark's log (`quark-run.ts`). Where the
// work fails typed instead, in a fiber nobody joins, nothing says anything.
import * as Effect from "effect/Effect";

/** The `Call` each handler was given whose call has answered. */
const answered = new WeakSet<object>();

/** The call `call` stands for has answered: its services refuse from now on. */
export const callAnswered = (call: object) => void answered.add(call);

/** Dies, naming `what`, once `call` has answered; nothing before. */
export const whileCalled = (call: object, what: string) =>
  answered.has(call)
    ? Effect.die(
        new Error(
          `${what} ran after its call had answered: finish what a call asks the person or opens before its handler answers.`,
        ),
      )
    : Effect.void;

import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import { Connection } from "../src/door/connection.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { INTERRUPTED } from "../src/sdk/errors.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { testSides } from "./test-connection.ts";

/** The door as one connection of Matter's window calls it, in the scope this
 * is made in: handlers are registered on the door it gives, and `call`
 * dispatches as that connection, answering the reply, or the failure as the
 * data the page's bridge rejects with: `ABORTED` for one running as the
 * scope closes. */
export const doorCalls = <R>(log: (why: string, detail?: string) => void) =>
  Effect.gen(function* () {
    const door = makeDoor<R>(log);
    const connection = yield* Connection.make("window", testSides().sides);
    const run = yield* FiberSet.makeRuntimePromise<R>();
    const call = (path: string, ...args: unknown[]): Promise<unknown> =>
      run(door.dispatch(connection, path, args)).then(
        (answer) => (answer.ok ? answer.value : answer.failure),
        // Interrupted as its scope closed, as the socket answers it.
        () => ({ [IPC_FAILURE]: true, ...INTERRUPTED }),
      );
    return { ...door, call };
  });

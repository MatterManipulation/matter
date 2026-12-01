import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import { notRunning } from "../src/quark-host/failures.ts";
import { expectedFailure } from "../src/quark-host/settled.ts";
import { failureError, failureOf } from "../src/sdk/errors.ts";
import { doorCalls } from "./door-calls.ts";

/** What the door answers a window for a handler that failed with `failure`. */
async function overIpc(failure: unknown, logged: string[] = []) {
  const scope = Effect.runSync(Scope.make());
  const { answer, call } = Effect.runSync(
    doorCalls<never>((why) => void logged.push(why)).pipe(Scope.provide(scope)),
  );
  answer("matter.person.save", () => Effect.fail(failure as never));
  const answered = await call("matter.person.save", {});
  await Effect.runPromise(Scope.close(scope, Exit.void));
  return answered;
}

const quark = (status: string, extra: object = {}) =>
  ({
    status,
    manifest: {
      id: "notes",
      title: "Notes",
      operations: [{ name: "matter_notes_list" }],
      permissions: [{ id: "send", title: "Send mail" }],
    },
    ...extra,
  }) as never;

test("a failed start's code stays data as its refusal crosses again: nothing wraps it, logs it or dies of it", async () => {
  // A quark that isn't running because its start failed coded: the refusal
  // names that code as `cause`, a word of its detail, never a failure it wraps.
  const refused = notRunning(
    quark("failed"),
    "12:00 it threw",
    {
      kind: "failed",
      cause: { code: "KEYRING_LOCKED", message: "The keyring is locked" },
    } as never,
    false,
  );
  // As it reaches a consumer's process, which fails with it, and main raises
  // that again for a window (a code block run in a quark that forwards it).
  const arrived = failureError(failureOf(refused));
  expect(arrived.cause).toBeUndefined();
  const logged: string[] = [];
  const sent = await Effect.runPromise(
    expectedFailure(Cause.fail(arrived), "shell.run").pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => void logged.push(String(message)))]),
      ),
    ),
  );
  expect(sent).toEqual({
    code: "QUARK_NOT_RUNNING",
    message: "Notes isn't running: The keyring is locked",
    detail: { quark: "notes", status: "failed", log: "12:00 it threw", cause: "KEYRING_LOCKED" },
  });
  const again = failureError(sent as never);
  expect(again.cause).toBeUndefined();
  expect(await overIpc(again, logged)).toEqual({
    matterFailure: true,
    code: "QUARK_NOT_RUNNING",
    message: "Notes isn't running: The keyring is locked",
  });
  expect(logged).toEqual([]);
});

import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test, vi } from "vitest";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";

// A terminal with no program behind it: it starts at once and ends when
// asked. How many a quark holds is the broker's count alone; real terminals,
// their output and their end are tested in processes.test.ts.
vi.mock("../src/quark-host/owned-pty.ts", async () => {
  const Effect = await import("effect/Effect");
  const Deferred = await import("effect/Deferred");
  return {
    startPty: () =>
      Effect.sync(() => {
        const outcome = Deferred.makeUnsafe<{ kind: "ended" }>();
        return {
          started: Effect.void,
          outcome,
          drained: Effect.void,
          end: Effect.sync(
            () => void Deferred.doneUnsafe(outcome, Effect.succeed({ kind: "ended" })),
          ),
          discard: Effect.void,
          read: Effect.succeed(null),
          write: () => Effect.succeed(null),
          resize: () => Effect.succeed(null),
        };
      }),
  };
});

test("a quark holds thirty-two terminals: one more is refused until one of them ends", async () => {
  const scope = Effect.runSync(Scope.make());
  const broker = Effect.runSync(
    makeCommandBroker(
      { node: process.execPath, entry: "unused" },
      { track: () => () => {} },
      () => Effect.void,
    ).pipe(Scope.provide(scope)),
  );
  onTestFinished(() =>
    Effect.runPromise(Effect.andThen(broker.close, Scope.close(scope, Exit.void))),
  );
  const start = (command: string) =>
    Effect.runPromise(
      broker.receive({
        action: "start-pty",
        command,
        file: process.execPath,
        args: [],
        options: { cwd: process.cwd() },
        size: { cols: 80, rows: 24 },
      }),
    );
  const held = Array.from({ length: 32 }, () => randomUUID());
  for (const command of held) await start(command);
  const another = randomUUID();
  await expect(start(another)).rejects.toMatchObject({ code: "PTY_LIMIT" });
  // The refused one took no place, and an ended one gives its place back.
  await Effect.runPromise(broker.receive({ action: "end", command: held[0] ?? "" }));
  await start(another);
  await expect(start(randomUUID())).rejects.toMatchObject({ code: "PTY_LIMIT" });
});

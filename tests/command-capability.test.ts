import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";
import type { CommandRequest } from "../src/quark-host/command-protocol.ts";

/** Main's broker for one quark's commands, as the quark's reads reach it. */
function broker() {
  const groups = new Set<number>();
  const scope = Effect.runSync(Scope.make());
  const owned = Effect.runSync(
    makeCommandBroker(
      { node: process.execPath, entry: resolve("artifacts/test/command-launcher.mjs") },
      {
        track(pid) {
          groups.add(pid);
          return () => {
            groups.delete(pid);
          };
        },
      },
      () => Effect.void,
    ).pipe(Scope.provide(scope)),
  );
  onTestFinished(async () => {
    await Effect.runPromise(owned.close);
    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(groups.size).toBe(0);
  });
  return {
    receive: (request: CommandRequest) => Effect.runPromise(owned.receive(request)),
    exited: (id: string) => Effect.runPromise(owned.exited(id)),
  };
}

test("output read before a program ended still reads to its end once the program has gone", async () => {
  const commands = broker();
  const command = randomUUID();
  // It prints, then waits for its input to close before it ends.
  await commands.receive({
    action: "start",
    command,
    file: process.execPath,
    args: [
      "-e",
      'process.stdout.write("hello"); process.stdin.on("end", () => process.exit(0)).resume()',
    ],
    options: {},
  });
  const read = () => commands.receive({ action: "read", command, pipe: "stdout" });
  expect(Buffer.from((await read()) ?? "", "base64").toString()).toBe("hello");
  await commands.receive({ action: "close-input", command });
  await expect(commands.exited(command)).resolves.toEqual({ kind: "exited", code: 0 });
  // The quark asks for the rest only once the program has gone, as a busy quark does.
  expect(await read()).toBeNull();
  expect(await commands.receive({ action: "read", command, pipe: "stderr" })).toBeNull();
});

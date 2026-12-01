import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Schedule from "effect/Schedule";
import { vi } from "vitest";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";

// A kill with a bug in it: it ends the real group, then rejects with a plain
// Error, which no working kill does (it fails PROCESS_STOP_FAILED or nothing).
vi.mock("../src/process-group.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/process-group.ts")>();
  return {
    ...original,
    groupOf: (child: Parameters<typeof original.groupOf>[0]) => {
      const group = original.groupOf(child);
      return {
        kill: () =>
          group.kill().then(() => {
            throw new Error("a bug in the kill");
          }),
        release: () => group.release(),
      };
    },
  };
});

const logged: string[] = [];
const logs = Logger.layer([
  Logger.make(({ message, cause }) => {
    logged.push(`${[message].flat().join(" ")} ${Cause.pretty(cause)}`);
  }),
]);
const broker = makeCommandBroker(
  { node: process.execPath, entry: resolve("artifacts/test/quark-process.mjs") },
  { track: () => () => {} },
  () => Effect.void,
);
const waits = ["-e", "process.stdin.resume();setInterval(() => {}, 1000)"];
/** Once the broker has let `id` go, asking how it ended is COMMAND_CLOSED. */
const letGo = (exited: Effect.Effect<unknown, { readonly code: string }>) =>
  Effect.flip(exited).pipe(
    Effect.repeat({
      until: (failure) => failure.code === "COMMAND_CLOSED",
      schedule: Schedule.spaced("10 millis"),
      times: 200,
    }),
  );

it.live.skipIf(process.platform === "win32")(
  "a command whose kill throws a bug's error ends coded, is let go, and the bug is in Matter's log",
  () =>
    Effect.gen(function* () {
      logged.length = 0;
      const commands = yield* broker;
      const start = {
        file: process.execPath,
        args: waits,
        options: { cwd: process.cwd() },
      };
      yield* commands.receive({ action: "start", command: "waits", ...start });
      yield* Effect.exit(commands.receive({ action: "end", command: "waits" }));
      expect(yield* Effect.flip(commands.exited("waits"))).toMatchObject({
        code: "COMMAND_NOT_ENDED",
        message: "Matter couldn't verify the command ended.",
      });
      expect(yield* letGo(commands.exited("waits"))).toMatchObject({ code: "COMMAND_CLOSED" });
      expect(logged.filter((line) => line.includes("a bug in the kill"))).toEqual([
        expect.stringContaining("A command's end failed unexpectedly"),
      ]);
    }).pipe(Effect.provide(logs)),
);

it.live.skipIf(process.platform === "win32")(
  "a terminal whose kill throws a bug's error ends coded, is let go, and the bug is in Matter's log",
  () =>
    Effect.gen(function* () {
      logged.length = 0;
      const commands = yield* broker;
      yield* commands.receive({
        action: "start-pty",
        command: "shell",
        file: process.execPath,
        args: waits,
        options: { cwd: process.cwd() },
        size: { cols: 80, rows: 24 },
      });
      yield* Effect.exit(commands.receive({ action: "end", command: "shell" }));
      expect(yield* Effect.flip(commands.exited("shell"))).toMatchObject({
        code: "COMMAND_NOT_ENDED",
        message: "Matter couldn't verify the terminal ended.",
      });
      expect(yield* letGo(commands.exited("shell"))).toMatchObject({ code: "COMMAND_CLOSED" });
      expect(logged.filter((line) => line.includes("a bug in the kill"))).toEqual([
        expect.stringContaining("A terminal's end failed unexpectedly"),
      ]);
    }).pipe(Effect.provide(logs)),
);

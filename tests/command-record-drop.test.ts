import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { makeCommandBroker } from "../src/quark-host/command-broker.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";

/** A ledger that records each start and can't write the record's drop. */
const unwritable = {
  track: () => () => {
    throw matterFailureOf({
      code: "HOME_FILE_WRITE_FAILED",
      message: "processes.json couldn't be written",
    });
  },
};
const broker = makeCommandBroker(
  { node: process.execPath, entry: resolve("artifacts/test/quark-process.mjs") },
  unwritable,
  () => Effect.void,
);
const waits = ["-e", "process.stdin.resume();setInterval(() => {}, 1000)"];

it.live.skipIf(process.platform === "win32")(
  "a command whose record can't be dropped stops with the record's coded failure",
  () =>
    Effect.gen(function* () {
      const commands = yield* broker;
      yield* commands.receive({
        action: "start",
        command: "waits",
        file: process.execPath,
        args: waits,
        options: { cwd: process.cwd() },
      });
      const stopped = yield* Effect.flip(commands.receive({ action: "end", command: "waits" }));
      expect(stopped).toMatchObject({ code: "HOME_FILE_WRITE_FAILED" });
    }),
);

it.live.skipIf(process.platform === "win32")(
  "a terminal whose record can't be dropped ends with the record's coded failure",
  () =>
    Effect.gen(function* () {
      const commands = yield* broker;
      yield* commands.receive({
        action: "start-pty",
        command: "shell",
        file: process.execPath,
        args: waits,
        options: { cwd: process.cwd() },
        size: { cols: 80, rows: 24 },
      });
      const ended = yield* Effect.flip(commands.receive({ action: "end", command: "shell" }));
      expect(ended).toMatchObject({ code: "HOME_FILE_WRITE_FAILED" });
    }),
);

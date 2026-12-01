import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import { processesOf } from "../src/quark-host/processes.ts";
import type { Native } from "../src/quark-host/quark-natives.ts";

it.effect(
  "a command main couldn't verify ended leaves its scope's work as it was, and says so in the quark's log",
  () =>
    Effect.gen(function* () {
      const logged: unknown[] = [];
      const native = {
        Command: ({ request }: { request: { action: string } }) =>
          request.action === "end"
            ? Effect.fail({
                code: "PROCESS_STOP_FAILED",
                message: "Couldn't verify session 41 exited within 5000 ms.",
              })
            : Effect.succeed({ value: null }),
        CommandExit: () => Effect.never,
      } as unknown as Native;
      const work = Effect.scoped(
        processesOf(native).pty("/bin/sh", [], { cols: 80, rows: 24 }).pipe(Effect.as("done")),
      );
      const answered = yield* work.pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ logLevel, message }) => {
              logged.push({ logLevel, message });
            }),
          ]),
        ),
      );
      // Its work stands; the end main still holds is a warning, in main's own words.
      expect(answered).toBe("done");
      expect(logged).toEqual([
        {
          logLevel: "Warn",
          message: [expect.stringContaining("Couldn't verify session 41 exited within 5000 ms.")],
        },
      ]);
    }),
);

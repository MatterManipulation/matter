// Child worker used by `tests/home-restore.test.ts` to run `Home.layer` in a
// real separate process: pauses at a requested restore step so the parent test
// can either SIGKILL it midway or test concurrent `HOME_IN_USE` locking.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Home } from "../../src/home/home.ts";
import { problemOf } from "../../src/sdk/errors.ts";

const [home, pauseAt, matchPath] = process.argv.slice(2);
if (!home) throw new Error("Expected <home> [pauseAt] [matchPath]");

const waitContinue = () =>
  new Promise<void>((resolve) => {
    process.once("message", (msg) => {
      if (msg === "continue") resolve();
    });
  });

const scope = Effect.runSync(Scope.make());
let paused = false;

Effect.runPromise(
  Layer.buildWithScope(
    Home.layer(home, {
      mayRestore: true,
      onRestoring: () => Effect.sync(() => process.send?.({ type: "restoring" })),
      ...(pauseAt
        ? {
            hooks: {
              onStep: async (step) => {
                if (paused || step.kind !== pauseAt) return;
                if (matchPath && (!("path" in step) || step.path !== matchPath)) return;
                paused = true;
                process.send?.({ type: "paused", step });
                await waitContinue();
              },
            },
          }
        : {}),
    }),
    scope,
  ),
).then(
  async () => {
    process.send?.({ type: "done" });
    await Effect.runPromise(Scope.close(scope, Exit.void));
    process.exit(0);
  },
  async (error) => {
    process.send?.({ type: "failed", problem: problemOf(error) });
    await Effect.runPromise(Scope.close(scope, Exit.void));
    process.exit(1);
  },
);

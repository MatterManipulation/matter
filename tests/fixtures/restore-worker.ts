// Child worker used by `tests/home-restore.test.ts` to run a restore under
// `home.lock` in a real separate process: pauses at a requested restore step
// so the parent test can either SIGKILL it midway or test concurrent
// `HOME_IN_USE` locking.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { openHome } from "../../src/home/home-format.ts";
import { holdHome } from "../../src/home/home-lock.ts";
import { readMigrating } from "../../src/home/migrating.ts";
import { type RestoreHooks, restoreHome } from "../../src/home/restore.ts";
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

const hooks: RestoreHooks | undefined = pauseAt
  ? {
      onStep: async (step) => {
        if (paused || step.kind !== pauseAt) return;
        if (matchPath && (!("path" in step) || step.path !== matchPath)) return;
        paused = true;
        process.send?.({ type: "paused", step });
        await waitContinue();
      },
    }
  : undefined;

Effect.runPromise(
  Effect.gen(function* () {
    yield* holdHome(home);
    const record = readMigrating(home);
    if (record?.phase === "migrating") {
      process.send?.({ type: "restoring" });
      yield* restoreHome(home, record, hooks);
      yield* openHome(home);
    }
  }).pipe(Scope.provide(scope)),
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

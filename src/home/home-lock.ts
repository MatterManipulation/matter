import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";

/** The file whose lock says which Matter owns the home. It holds no data. */
const HOME_LOCK = "home.lock";

/** Another Matter already owns this home. */
export class HomeInUse extends matterFailure<HomeInUse>()("HOME_IN_USE", {
  fields: { home: Schema.String },
  message: "Matter already runs on this home.",
  guidance: ({ home }) =>
    `Quit the Matter that uses ${home}, then open this one again, or wait a moment and open it again.`,
}) {}

/** How long a start waits on a held lock before it refuses: a Matter
 * reopened while the last one stops gets in once that one lets go. */
const HOME_LOCK_WAIT_MS = 2_000;

/** SQLite's SQLITE_BUSY, as `node:sqlite` says it: the lock is another's. */
const busy = (error: unknown) => (error as { errcode?: unknown }).errcode === 5;

/**
 * Holds the home for the scope's life: an exclusive transaction on
 * `<home>/home.lock`, which another Matter, in this process or another, can't
 * take while it is held. The system releases it when the process ends, even
 * killed, so there is no stale lock and nothing to clean. T3 Code holds its
 * home the same way (`apps/server/src/serverOwnership.ts`).
 */
export const holdHome = (home: string) =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      // SQLite's own wait on the lock, which blocks this start alone: a
      // lock still held after it is another Matter's.
      const lock = new DatabaseSync(join(home, HOME_LOCK), { timeout: HOME_LOCK_WAIT_MS });
      try {
        // No journal file beside it: the transaction never writes.
        lock.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
        return Effect.succeed(lock);
      } catch (error) {
        lock.close();
        return busy(error) ? Effect.fail(new HomeInUse({ home })) : Effect.die(error);
      }
    }),
    (lock) => Effect.sync(() => lock.close()),
  );

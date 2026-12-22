// The connectors a Codex account could add, kept between starts: Codex takes
// the better part of a minute to list them, and sometimes fails. One read
// serves every window and device, and goes on when the page that asked closes.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type { ConnectorList } from "../contract/integrations.ts";
import type { Unsaved } from "../home/file.ts";
import { HomeFiles } from "../home/home-files.ts";
import { FileError } from "../sdk/files.ts";

/** Past this, the kept directory is shown and read again behind it. */
const FRESH_MS = Duration.toMillis("24 hours");
const FILE = join("cache", "codex-directory.json");

/** Public details alone: no signed logo link, and nothing about which of
 * them the person connected. */
const kept = Schema.Struct({
  version: Schema.Literal(1),
  /** The account and workspace it was listed for (`ConnectorList.account`). */
  account: Schema.String,
  accountEmail: Schema.optionalKey(Schema.String),
  savedAt: Schema.Number,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      description: Schema.optionalKey(Schema.String),
      url: Schema.optionalKey(Schema.String),
    }),
  ),
});
type Kept = typeof kept.Type;

const listOf = ({ account, accountEmail, items }: Kept): ConnectorList => ({
  account,
  ...(accountEmail ? { accountEmail } : {}),
  items: items.map((item) => ({ ...item, state: "available" })),
});

export const codexDirectory = Effect.fn("codexDirectory")(function* <E>(
  home: string,
  read: Effect.Effect<ConnectorList, E>,
) {
  const files = yield* HomeFiles;
  const scope = yield* Effect.scope;
  // A disposable copy: one that can't be read is read from Codex again.
  let current: Kept | undefined;
  const load = yield* Effect.cached(
    files.read(FILE, kept).pipe(
      Effect.catch((error) =>
        Effect.as(Effect.logWarning("The kept Codex directory can't be read", error), undefined),
      ),
      Effect.tap((found) =>
        Effect.sync(() => {
          current = found;
        }),
      ),
    ),
  );
  /** The account Codex last said it uses. */
  let account: string | undefined;
  let flight: { account: string | undefined; fiber: Fiber.Fiber<ConnectorList, E> } | undefined;

  // The file follows `current`, one change at a time, whichever ends last.
  const lane = yield* Semaphore.make(1);
  const store = lane
    .withPermits(1)(
      Effect.suspend(
        (): Effect.Effect<void, Unsaved | FileError> =>
          current
            ? files.write(FILE, kept, current)
            : Effect.tryPromise({
                try: () => rm(join(home, FILE), { force: true }),
                catch: (cause) => new FileError({ cause }),
              }),
      ),
    )
    .pipe(
      Effect.catch((error) => Effect.logWarning("The Codex directory wasn't kept", error)),
      Effect.uninterruptible,
    );

  const fetched = Effect.gen(function* () {
    const list = yield* read;
    // An account that changed meanwhile leaves nothing of the old one behind.
    if (!list.account || list.account !== account) return list;
    current = {
      version: 1,
      account: list.account,
      ...(list.accountEmail ? { accountEmail: list.accountEmail } : {}),
      savedAt: yield* Clock.currentTimeMillis,
      items: list.items.map(({ id, name, description, url }) => ({
        id,
        name,
        ...(description ? { description } : {}),
        ...(url ? { url } : {}),
      })),
    };
    yield* store;
    return list;
  });

  return {
    /** Codex's own answer about who is signed in. Another account, another
     * workspace or nobody ends what was kept. */
    seen: Effect.fn("CodexDirectory.seen")(function* (list: ConnectorList) {
      yield* load;
      account = list.account;
      if (!current || current.account === account) return;
      current = undefined;
      yield* store;
    }),
    /** What is kept for this account, marked `stale` once it is old. With
     * `again`, or with nothing kept, Codex's answer. */
    list: Effect.fn("CodexDirectory.list")(function* (again: boolean) {
      yield* load;
      if (!again && current && current.account === account) {
        const age = (yield* Clock.currentTimeMillis) - current.savedAt;
        return {
          ...listOf(current),
          ...(age >= 0 && age < FRESH_MS ? {} : { stale: true as const }),
        } satisfies ConnectorList;
      }
      if (!flight || flight.account !== account) {
        const mine = { account, fiber: yield* Effect.forkIn(fetched, scope) };
        flight = mine;
        mine.fiber.addObserver(() => {
          if (flight === mine) flight = undefined;
        });
      }
      return yield* Fiber.join(flight.fiber);
    }),
  };
});

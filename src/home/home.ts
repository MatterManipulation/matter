import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  type ClaimRefusal,
  checkMigratingRecord,
  HOME_FORMAT,
  HomeFormatMismatch,
  HomeMigrationPending,
  isHomeRefused,
  openHome,
  readHeader,
  stampHome,
} from "./home-format.ts";
import { type HomeInUse, holdHome } from "./home-lock.ts";
import { type Migrating, MigrationUnreadable, readMigrating, snapshotThere } from "./migrating.ts";
import {
  type HomeRestoreFailed,
  missingSnapshotRefusal,
  type RestoreHooks,
  restoreHome,
} from "./restore.ts";

/** Options for opening Matter's home (`Home.layer`). */
export interface OpenHomeOptions {
  /** Only a server started by Matter's shell under a loader may restore a home
   * from a pending migration. Other owners refuse and tell the person to open Matter. */
  readonly mayRestore?: boolean;
  /** Called once under `home.lock`, just before a restore begins, so the shell
   * can show its restoring notice before the server says it is listening. */
  readonly onRestoring?: () => Effect.Effect<void>;
  /** Optional hooks for tests (fault injection and mid-restore crash tests). */
  readonly hooks?: RestoreHooks;
}

/** Every typed refusal opening a home can raise. */
export type HomeOpenRefused = ClaimRefusal | HomeRestoreFailed | HomeInUse;

type Inspected =
  | { readonly kind: "new" }
  | { readonly kind: "ready" }
  | { readonly kind: "restore"; readonly record: Migrating };

const formatMismatch = (home: string, format: number) =>
  new HomeFormatMismatch({
    home,
    newer: format > HOME_FORMAT,
    format,
    min: HOME_FORMAT,
    max: HOME_FORMAT,
    report: `${join(home, "home.json")} says format ${format}; this Matter writes format ${HOME_FORMAT}`,
  });

/** Read-only check of `home.json` and `migrating.json`: writes nothing to disk
 * (never creates `home.lock`). Refuses non-public, unreadable, inconsistent,
 * out-of-range, non-shell pending, and missing-snapshot homes before anything
 * touches the folder. */
const inspectHome = (
  home: string,
  mayRestore: boolean,
): Effect.Effect<Inspected, ClaimRefusal | HomeRestoreFailed> =>
  Effect.suspend((): Effect.Effect<Inspected, ClaimRefusal | HomeRestoreFailed> => {
    try {
      const header = readHeader(home);
      if (header.kind === "new") return Effect.succeed({ kind: "new" } as const);
      const record = readMigrating(home);
      if (record) {
        checkMigratingRecord(home, header.format, record);
        if (record.phase === "migrating") {
          if (!mayRestore)
            return Effect.fail(
              new HomeMigrationPending({
                home,
                report: `${home} has a pending migration (${record.from} -> ${record.to} by ${record.by})`,
              }),
            );
          if (!snapshotThere(home, record))
            return Effect.fail(missingSnapshotRefusal(home, record.snapshot));
          if (record.from !== HOME_FORMAT) return Effect.fail(formatMismatch(home, record.from));
          return Effect.succeed({ kind: "restore", record } as const);
        }
      }
      // No record, or a committed record (never triggers a restore): exact format check.
      if (header.format !== HOME_FORMAT) return Effect.fail(formatMismatch(home, header.format));
      return Effect.succeed({ kind: "ready" } as const);
    } catch (error) {
      if (isHomeRefused(error) || error instanceof MigrationUnreadable) return Effect.fail(error);
      return Effect.die(error);
    }
  });

const stampNewHome = (home: string): Effect.Effect<void, ClaimRefusal> =>
  Effect.suspend(() => {
    try {
      stampHome(home, HOME_FORMAT);
      return Effect.void;
    } catch (error) {
      if (isHomeRefused(error)) return Effect.fail(error);
      return Effect.die(error);
    }
  });

/** Matter's home at today's format, required before any store opens. */
export class Home extends Context.Service<Home, { readonly path: string }>()("@matter/Home") {
  /**
   * Opens Matter's home before any store is built:
   * 1. Read-only pre-check (refuses without touching the disk).
   * 2. Stamps a new empty home, or keeps an existing public one.
   * 3. Takes `home.lock` for the graph's life and re-reads under it.
   * 4. If a migration is pending and this owner may restore, notifies the
   *    shell, restores from the snapshot, and verifies the exact format.
   */
  static readonly layer = (
    path: string,
    options: OpenHomeOptions = {},
  ): Layer.Layer<Home, HomeOpenRefused> =>
    Layer.effect(
      Home,
      Effect.gen(function* () {
        const mayRestore = options.mayRestore ?? false;
        const pre = yield* inspectHome(path, mayRestore);
        if (pre.kind === "new") {
          yield* stampNewHome(path);
          const stamped = yield* inspectHome(path, mayRestore);
          if (stamped.kind === "new") return yield* formatMismatch(path, 0);
        }
        yield* holdHome(path);
        const underLock = yield* inspectHome(path, mayRestore);
        if (underLock.kind === "new") return yield* formatMismatch(path, 0);
        if (underLock.kind === "restore") {
          if (options.onRestoring) yield* options.onRestoring();
          yield* restoreHome(path, underLock.record, options.hooks);
          yield* openHome(path);
        }
        return { path };
      }),
    );

  /** A home main has already opened, taken as it is: the agent process's. */
  static readonly opened = (path: string) => Layer.succeed(Home, { path });
  /** A home taken as it is, for a test's folder. */
  static readonly layerTest = Home.opened;
}

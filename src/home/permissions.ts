import { isDeepStrictEqual } from "node:util";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Switches } from "../contract/look.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import type { PermissionGrants } from "../sdk/contracts.ts";
import { SEE_WINDOWS } from "../sdk/windows.ts";
import type { Unsaved } from "./file.ts";
import { HomeFiles, opened } from "./home-files.ts";
import type { InstalledQuark } from "./registry.ts";

const FILE = "permissions.json";
const permissionsSchema = Schema.Struct({
  installations: Schema.Record(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)),
    Schema.Record(Schema.String, Schema.Boolean),
  ),
  seeWindows: Schema.Boolean,
  changeLook: Schema.optionalKey(Schema.Literal(false)),
});

/** The quarks' grants with one switch changed: both `true` (on) and `false`
 * (explicitly off or declined) are kept; only an undecided or undeclared
 * permission is absent. */
function withPermission(
  grants: PermissionGrants,
  installation: string,
  id: string,
  allowed: boolean,
): PermissionGrants {
  return {
    ...grants,
    [installation]: { ...(grants[installation] ?? {}), [id]: allowed },
  };
}

/** Of each quark's switches, those `allowed` names, preserving each kept
 * boolean (`true` or `false`); all of them when `allowed` returns undefined. */
function keptQuarks(
  grants: PermissionGrants,
  allowed: (installation: string) => readonly string[] | undefined,
): PermissionGrants {
  return Object.fromEntries(
    Object.entries(grants).flatMap(([installation, switches]) => {
      const ids = allowed(installation);
      const kept = Object.entries(switches).filter(([id]) => !ids || ids.includes(id));
      return kept.length ? [[installation, Object.fromEntries(kept)]] : [];
    }),
  );
}

type Change = (now: Switches) => Switches;

/** `permissions.json` couldn't be read as Matter started: every allowed
 * action is off, Matter's own included, and nothing is saved over it. */
export class PermissionsUnreadable extends matterFailure<PermissionsUnreadable>()(
  "PERMISSIONS_UNREADABLE",
  {
    message:
      "Matter can't read your allowed actions, so all of them are off and it won't save over them.",
    agentGuidance:
      "permissions.json can only be edited or restored with Matter stopped: tell the person.",
  },
) {}

/** An installation whose code is being replaced takes no allowed action. */
export class QuarkReplacing extends matterFailure<QuarkReplacing>()("QUARK_REPLACING", {
  message: "This quark is being updated",
  guidance: "Try again once it's done.",
}) {}

/**
 * Matter's agent switches, with main their one owner. Changes are saved one
 * at a time, in the order asked, and reach those who hear them before the
 * change returns. One that turns something on holds once it is saved: a save
 * that fails leaves it off. One that turns something off holds from the
 * moment it is asked, over every change asked before it, so a switch turned
 * off is never on again for an instant when an earlier save lands, and an
 * answer to a confirmation open meanwhile never overtakes it. Its save
 * failing leaves it off until Matter starts again.
 */
export class Permissions extends Context.Service<
  Permissions,
  {
    readonly current: Effect.Effect<Switches>;
    /** Hears each change as it holds. */
    readonly heard: Listeners<Switches>["heard"];
    /** An installation's switch. */
    readonly set: (
      installation: string,
      id: string,
      allowed: boolean,
    ) => Effect.Effect<void, QuarkReplacing | Unsaved | PermissionsUnreadable>;
    /** An installation's switch, only while the person hasn't decided it:
     * read and written in the one lane every change is saved in, so an
     * answer to a card never overwrites what Settings decided meanwhile.
     * True when it was written. */
    readonly decide: (
      installation: string,
      id: string,
      allowed: boolean,
    ) => Effect.Effect<boolean, QuarkReplacing | Unsaved | PermissionsUnreadable>;
    /** Matter's own "Let agents see Matter's windows". */
    readonly setSeeWindows: (
      allowed: boolean,
    ) => Effect.Effect<void, Unsaved | PermissionsUnreadable>;
    /** Matter's own "Change Matter's look". */
    readonly setChangeLook: (
      allowed: boolean,
    ) => Effect.Effect<void, Unsaved | PermissionsUnreadable>;
    /** Turns every allowed action of an installation off for its replacement,
     * but those `kept` names, settling once the file says so, even when none
     * was on, and keeps them off for the scope it is asked in: until the new
     * package is recorded, or the replacement failed, so the new code never
     * inherits one the person didn't keep. One the person kept off (`false`)
     * stays so. */
    readonly replacing: (
      installation: string,
      kept: readonly string[],
    ) => Effect.Effect<void, Unsaved, Scope.Scope>;
    /** Collects orphaned installations after their processes exit. */
    readonly collect: (
      installed: (installation: string) => boolean,
    ) => Effect.Effect<void, Unsaved>;
    /** Keeps each installed quark's switches for the permissions its package
     * declares alone, so a package that declares one again after another
     * dropped it starts with it off. A quark whose package Matter couldn't
     * read keeps its switches until its package is repaired. */
    readonly keepDeclared: (installed: readonly InstalledQuark[]) => Effect.Effect<void, Unsaved>;
  }
>()("@matter/Permissions") {
  static readonly layer: Layer.Layer<Permissions, never, HomeFiles> = Layer.effect(
    Permissions,
    Effect.gen(function* () {
      const files = yield* HomeFiles;
      const read = yield* opened(
        FILE,
        permissionsSchema,
        { installations: {}, seeWindows: SEE_WINDOWS.default },
        () => new PermissionsUnreadable(),
        // What the person chose is unknown: Matter's own actions start on
        // for a first use, and are off here with the rest.
        { installations: {}, seeWindows: false, changeLook: false },
      );
      /** Over a file Matter couldn't read nothing is saved: a change the
       * person asked is told so (`asked`); Matter's own upkeep isn't. */
      const write = (next: Switches) => files.write(FILE, permissionsSchema, next);
      const asked = (next: Switches): Effect.Effect<void, Unsaved | PermissionsUnreadable> =>
        Option.match(read.refused, { onNone: () => write(next), onSome: Effect.fail });
      const upkeep = (next: Switches): Effect.Effect<void, Unsaved> =>
        Option.isSome(read.refused) ? Effect.void : write(next);
      /** The switches after every change whose turn has come. */
      // Nor does any action read as undecided, which a card could ask to turn on.
      const settled = yield* Ref.make<Switches>(
        Option.isSome(read.refused) ? { ...read.value, unreadable: true } : read.value,
      );
      /** What was turned off and still waits for its turn. */
      const revoking = yield* Ref.make<readonly Change[]>([]);
      /** What holds now: the settled switches, less everything being turned off. */
      const held = yield* SubscriptionRef.make(yield* Ref.get(settled));
      const told = listeners<Switches>();
      const saves = yield* Semaphore.make(1);
      yield* Effect.addFinalizer(() => saves.withPermit(Effect.void));
      const replaced = new Set<string>();

      /** Holds, and tells when it differs, what the changes so far come to. */
      const publish = Effect.gen(function* () {
        const next = (yield* Ref.get(revoking)).reduce(
          (now, change) => change(now),
          yield* Ref.get(settled),
        );
        const changed = yield* SubscriptionRef.modify(held, (now) =>
          isDeepStrictEqual(next, now) ? [false, now] : [true, next],
        );
        if (changed) yield* told.tell(next);
      });
      /** A change that turns a switch on: saved in its turn, then it holds. */
      const on = (change: Change) =>
        saves
          .withPermit(
            Effect.gen(function* () {
              const next = change(yield* Ref.get(settled));
              yield* asked(next);
              yield* Ref.set(settled, next);
              yield* publish;
            }),
          )
          .pipe(Effect.uninterruptible);
      /** A change that only turns switches off: it holds now, and is saved in
       * its turn, `always` or only when it took something away. */
      const off = <E>(
        change: Change,
        always: boolean,
        save: (next: Switches) => Effect.Effect<void, E>,
      ) =>
        Effect.gen(function* () {
          yield* Ref.update(revoking, (waiting) => [...waiting, change]);
          yield* publish;
          yield* saves.withPermit(
            Effect.gen(function* () {
              const before = yield* Ref.get(settled);
              const next = change(before);
              // Off whether or not its save lands, and no longer waiting.
              yield* Ref.set(settled, next);
              yield* Ref.update(revoking, (waiting) => waiting.filter((each) => each !== change));
              yield* publish;
              if (always || !isDeepStrictEqual(next, before)) yield* save(next);
            }),
          );
        }).pipe(Effect.uninterruptible);
      /** Every action of `installation` turned on goes, but those `keep`
       * names; one the person kept off stays off, so no card asks for it
       * again after an update. */
      const cleared = (installation: string, keep: readonly string[]) => (now: Switches) => {
        const { [installation]: switches, ...installations } = now.installations;
        const kept = Object.entries(switches ?? {}).filter(
          ([id, allowed]) => !allowed || keep.includes(id),
        );
        return {
          ...now,
          installations: kept.length
            ? { ...installations, [installation]: Object.fromEntries(kept) }
            : installations,
        };
      };
      /** Keeps, of each quark's switches, those `allowed` names; written
       * only when one goes. */
      const keepQuarks = (allowed: (installation: string) => readonly string[] | undefined) =>
        off(
          (now) => ({ ...now, installations: keptQuarks(now.installations, allowed) }),
          false,
          upkeep,
        );
      return {
        current: SubscriptionRef.get(held),
        heard: told.heard,
        set: Effect.fn("Permissions.set")(function* (installation, id, allowed) {
          const change: Change = (now) => ({
            ...now,
            installations: withPermission(now.installations, installation, id, allowed),
          });
          if (!allowed) return yield* off(change, true, asked);
          if (replaced.has(installation)) return yield* new QuarkReplacing();
          yield* on(change);
        }),
        decide: Effect.fn("Permissions.decide")(function* (installation, id, allowed) {
          if (allowed && replaced.has(installation)) return yield* new QuarkReplacing();
          return yield* saves
            .withPermit(
              Effect.gen(function* () {
                // What holds now, a switch turned off but not yet saved included.
                const now = yield* SubscriptionRef.get(held);
                if (now.installations[installation]?.[id] !== undefined) return false;
                const before = yield* Ref.get(settled);
                const next: Switches = {
                  ...before,
                  installations: withPermission(before.installations, installation, id, allowed),
                };
                yield* asked(next);
                yield* Ref.set(settled, next);
                yield* publish;
                return true;
              }),
            )
            .pipe(Effect.uninterruptible);
        }),
        setSeeWindows: Effect.fn("Permissions.setSeeWindows")((allowed) =>
          allowed
            ? on((now) => ({ ...now, seeWindows: allowed }))
            : off((now) => ({ ...now, seeWindows: allowed }), true, asked),
        ),
        // Kept only while off, so a file where it is on reads as before it.
        setChangeLook: Effect.fn("Permissions.setChangeLook")((allowed) =>
          allowed
            ? on(({ changeLook: _off, ...now }) => now)
            : off((now) => ({ ...now, changeLook: false }), true, asked),
        ),
        replacing: Effect.fn("Permissions.replacing")(function* (installation, kept) {
          yield* Effect.acquireRelease(
            Effect.sync(() => replaced.add(installation)),
            () => Effect.sync(() => replaced.delete(installation)),
          );
          yield* off(cleared(installation, kept), true, upkeep);
        }),
        collect: Effect.fn("Permissions.collect")((installed) =>
          keepQuarks((installation) => (installed(installation) ? undefined : [])),
        ),
        keepDeclared: Effect.fn("Permissions.keepDeclared")((installed) => {
          const declared = new Map(
            installed
              .filter((quark) => !quark.error)
              .map((quark) => [
                quark.installation,
                quark.manifest.permissions?.map(({ id }) => id) ?? [],
              ]),
          );
          return keepQuarks((installation) => declared.get(installation));
        }),
      };
    }),
  );
}

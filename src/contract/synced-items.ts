import * as Schema from "effect/Schema";

// Pure last-writer-wins reconciliation for a keyed set of whole items,
// unaware of what the items represent. Versions use a hybrid logical clock
// `[ms, counter, computerId]` so edits made after observing another computer's
// change always sort newer even when wall clocks disagree, and concurrent
// changes converge to the same winner on every computer.

/** Maximum timestamp JavaScript `Date` represents. */
const MAX_VERSION_MS = 8.64e15;
const MAX_VERSION_COUNTER = 1_000_000_000;

export const itemVersionSchema = Schema.Tuple([
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_VERSION_MS })),
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_VERSION_COUNTER })),
  Schema.String.check(Schema.isUUID()),
]);
export type ItemVersion = typeof itemVersionSchema.Type;

export const sha256HexSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

/** One named item's metadata: a content hash while present, or `null` when removed. */
export const syncedItemHeadSchema = Schema.Struct({
  hash: Schema.NullOr(sha256HexSchema),
  version: itemVersionSchema,
});
export type SyncedItemHead = typeof syncedItemHeadSchema.Type;

/** A boolean setting (such as whether sharing is on) versioned by the same clock. */
export const syncedSettingSchema = Schema.Struct({
  enabled: Schema.Boolean,
  version: itemVersionSchema,
});
export type SyncedSetting = typeof syncedSettingSchema.Type;

/** Total order over hybrid logical clock versions: ms, then counter, then computer ID. */
export function compareVersion(left: ItemVersion, right: ItemVersion): -1 | 0 | 1 {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  if (left[2] !== right[2]) return left[2] < right[2] ? -1 : 1;
  return 0;
}

const clampMs = (ms: number): number =>
  Number.isFinite(ms) ? Math.max(0, Math.min(MAX_VERSION_MS, Math.trunc(ms))) : 0;

/** Mints a version strictly greater than every version in `after`. */
export function nextVersion(
  nowMs: number,
  computer: string,
  ...after: readonly (ItemVersion | undefined)[]
): ItemVersion {
  let ms = clampMs(nowMs);
  for (const prev of after) {
    if (prev && prev[0] > ms) ms = prev[0];
  }
  let counter = 0;
  for (const prev of after) {
    if (prev && prev[0] === ms && prev[1] + 1 > counter) {
      counter = Math.min(MAX_VERSION_COUNTER, prev[1] + 1);
    }
  }
  return [ms, counter, computer];
}

/** Seeds an initial version from a file's modified time, clamped to `nowMs`
 * so a future-dated file on disk never outranks real edits made later. */
export function seedVersion(mtimeMs: number, nowMs: number, computer: string): ItemVersion {
  const ceiling = clampMs(nowMs);
  const seeded = Math.min(clampMs(mtimeMs), ceiling);
  return [seeded, 0, computer];
}

/** Which side's setting wins; an unset side (`undefined`) yields to any set one. */
export function winningSetting(
  local: SyncedSetting | undefined,
  remote: SyncedSetting | undefined,
): "local" | "remote" | "same" {
  if (!local && !remote) return "same";
  if (!local) return "remote";
  if (!remote) return "local";
  const order = compareVersion(local.version, remote.version);
  return order === 0 ? "same" : order > 0 ? "local" : "remote";
}

/** What one peer needs to do for a key after comparing manifests. */
export type ReconcileAction =
  /** Remote has a newer copy with different content: pull and apply it locally. */
  | {
      readonly kind: "pull";
      readonly name: string;
      readonly hash: string;
      readonly version: ItemVersion;
    }
  /** Remote has a newer removal: remove locally if present and keep the tombstone. */
  | { readonly kind: "removeLocal"; readonly name: string; readonly version: ItemVersion }
  /** Remote has a newer version with identical content (or both removed): adopt version without transfer. */
  | {
      readonly kind: "adoptVersion";
      readonly name: string;
      readonly hash: string | null;
      readonly version: ItemVersion;
    }
  /** Local has a newer copy with different content: push it to remote. */
  | {
      readonly kind: "push";
      readonly name: string;
      readonly hash: string;
      readonly version: ItemVersion;
    }
  /** Local has a newer removal (and remote lacks this tombstone): tell remote to remove/record it. */
  | { readonly kind: "removeRemote"; readonly name: string; readonly version: ItemVersion }
  /** Local has a newer version with identical content (or both removed): remote adopts without transfer. */
  | {
      readonly kind: "peerAdoptVersion";
      readonly name: string;
      readonly hash: string | null;
      readonly version: ItemVersion;
    };

/** Compares two manifests and returns the minimal actions to converge them.
 * Keys in `skipLocal` are left untouched locally and neither pulled nor pushed;
 * keys in `skipRemote` are held back on the peer and not pushed there. */
export function reconcileItems(
  local: Readonly<Record<string, SyncedItemHead>>,
  remote: Readonly<Record<string, SyncedItemHead>>,
  options: {
    readonly skipLocal?: ReadonlySet<string>;
    readonly skipRemote?: ReadonlySet<string>;
  } = {},
): ReconcileAction[] {
  const skipLocal = options.skipLocal;
  const skipRemote = options.skipRemote;
  const names = new Set([...Object.keys(local), ...Object.keys(remote)]);
  const actions: ReconcileAction[] = [];
  for (const name of [...names].sort()) {
    if (skipLocal?.has(name)) continue;
    const here = Object.hasOwn(local, name) ? local[name] : undefined;
    const there = Object.hasOwn(remote, name) ? remote[name] : undefined;
    if (!here && !there) continue;
    if (!here && there) {
      if (there.hash === null) {
        actions.push({ kind: "removeLocal", name, version: there.version });
      } else {
        actions.push({ kind: "pull", name, hash: there.hash, version: there.version });
      }
      continue;
    }
    if (here && !there) {
      if (skipRemote?.has(name)) continue;
      if (here.hash === null) {
        actions.push({ kind: "removeRemote", name, version: here.version });
      } else {
        actions.push({ kind: "push", name, hash: here.hash, version: here.version });
      }
      continue;
    }
    if (!here || !there) continue;
    const order = compareVersion(here.version, there.version);
    if (order === 0) continue;
    if (order < 0) {
      // Remote wins.
      if (here.hash === there.hash) {
        actions.push({ kind: "adoptVersion", name, hash: there.hash, version: there.version });
      } else if (there.hash === null) {
        actions.push({ kind: "removeLocal", name, version: there.version });
      } else {
        actions.push({ kind: "pull", name, hash: there.hash, version: there.version });
      }
    } else {
      // Local wins.
      if (skipRemote?.has(name)) continue;
      if (here.hash === there.hash) {
        actions.push({ kind: "peerAdoptVersion", name, hash: here.hash, version: here.version });
      } else if (here.hash === null) {
        actions.push({ kind: "removeRemote", name, version: here.version });
      } else {
        actions.push({ kind: "push", name, hash: here.hash, version: here.version });
      }
    }
  }
  return actions;
}

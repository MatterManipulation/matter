import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  COMPUTER_SKILLS_SYNC_ITEM_PATH,
  COMPUTER_SKILLS_SYNC_MANIFEST_PATH,
} from "../contract/computer-paths.ts";
import type {
  HeldBackReason,
  HeldBackSkill,
  SkillsSyncView,
  UnsharedComputer,
} from "../contract/skills.ts";
import {
  isPortableSkillName,
  SKILLS_SYNC_LIMITS,
  SKILLS_SYNC_PROTOCOL,
  type SyncItemPushResponse,
  type SyncManifestRequest,
  type SyncManifestResponse,
  syncItemPushResponseSchema,
  syncManifestRequestSchema,
  syncManifestResponseSchema,
} from "../contract/skills-sync.ts";
import {
  changedVersion,
  compareVersion,
  nextVersion,
  reconcileItems,
  type SyncedItemHead,
  winningSetting,
} from "../contract/synced-items.ts";
import { ThisComputer } from "../home/computer.ts";
import type { Unsaved } from "../home/file.ts";
import type { Home } from "../home/home.ts";
import { HomeFiles, makeLanes } from "../home/home-files.ts";
import {
  openSkillsSync,
  type SkillsSyncRecord,
  type SkillsSyncUnreadable,
  type StoredSkill,
  writeSkillsSync,
} from "../home/skills-sync.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { Poller } from "../sdk/backend/services.ts";
import { failureAccount } from "../sdk/errors.ts";
import { problemOf } from "../sdk/problems.ts";
import { Computers } from "./computers.ts";
import {
  applySkillBundle,
  cleanupSkillsSyncStaging,
  packSkillBundle,
  removeSkillSafely,
  scanSkillsFolder,
  startSkillsWatcher,
  unpackSkillBundle,
} from "./skills-sync-files.ts";

/** Settle window for coalescing filesystem watch bursts before scanning. */
const WATCH_DEBOUNCE_MS = 1_500;
/** Fallback pace for discovering switch changes and edits on one-way pairings. */
const FALLBACK_SYNC_PACE = Duration.minutes(5);
/** Per-request timeout for manifest exchange. */
const MANIFEST_TIMEOUT_MS = 15_000;
/** Per-request timeout for transferring one skill bundle (up to 10 MiB). */
const ITEM_TIMEOUT_MS = 60_000;
/** Maximum peers synced concurrently during a broadcast pass. */
const PEER_CONCURRENCY = 2;

const encodeManifestRequest = Schema.encodeSync(Schema.fromJsonString(syncManifestRequestSchema));
const decodeManifestResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(syncManifestResponseSchema),
);
const decodePushResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(syncItemPushResponseSchema),
);

const sameView = (left: SkillsSyncView, right: SkillsSyncView): boolean => {
  if (left.ok !== right.ok) return false;
  if (!left.ok && !right.ok) return left.problem.code === right.problem.code;
  if (!left.ok || !right.ok) return false;
  if (left.enabled !== right.enabled) return false;
  if (left.unshared.length !== right.unshared.length) return false;
  if (left.heldBack.length !== right.heldBack.length) return false;
  return (
    left.unshared.every(
      (item, index) =>
        item.id === right.unshared[index]?.id &&
        item.name === right.unshared[index]?.name &&
        item.reason === right.unshared[index]?.reason,
    ) &&
    left.heldBack.every(
      (item, index) =>
        item.name === right.heldBack[index]?.name && item.reason === right.heldBack[index]?.reason,
    )
  );
};

/** Keeps all present items and at most `maxTombstones` newest removals. */
const pruneTombstones = (
  items: Readonly<Record<string, StoredSkill>>,
): Record<string, StoredSkill> => {
  const entries = Object.entries(items);
  const tombstones = entries.filter(([, entry]) => entry.hash === null);
  if (tombstones.length <= SKILLS_SYNC_LIMITS.maxTombstones) return { ...items };
  tombstones.sort(([, a], [, b]) => compareVersion(b.version, a.version));
  const keptTombstones = new Set(
    tombstones.slice(0, SKILLS_SYNC_LIMITS.maxTombstones).map(([name]) => name),
  );
  const next: Record<string, StoredSkill> = {};
  for (const [name, entry] of entries) {
    if (entry.hash !== null || keptTombstones.has(name)) next[name] = entry;
  }
  return next;
};

/** Converts stored records into the wire manifest: no copy of a locally
 * held-back skill, but its removal, which one kept here leaves for the others. */
const manifestOf = (
  items: Readonly<Record<string, StoredSkill>>,
  heldBack: ReadonlyMap<string, HeldBackReason>,
): Record<string, SyncedItemHead> => {
  const out: Record<string, SyncedItemHead> = {};
  for (const [name, entry] of Object.entries(items)) {
    if (entry.hash !== null && (heldBack.has(name) || entry.held)) continue;
    if (!isPortableSkillName(name)) continue;
    out[name] = { hash: entry.hash, version: entry.version };
  }
  return out;
};

export type IncomingManifestResult =
  | { readonly kind: "ok"; readonly response: SyncManifestResponse }
  | { readonly kind: "unsupported" }
  | { readonly kind: "unavailable" };

export type IncomingGetItemResult =
  | { readonly kind: "ok"; readonly gzipped: Buffer }
  | { readonly kind: "off" }
  | { readonly kind: "heldBack" }
  | { readonly kind: "notFound" }
  | { readonly kind: "badRequest" }
  | { readonly kind: "unavailable" };

export type IncomingPushItemResult =
  | { readonly kind: "ok"; readonly response: SyncItemPushResponse }
  | { readonly kind: "badRequest" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed" };

/**
 * Keeps the person's skills in `~/.agents/skills` the same across paired
 * computers. One switch controls sharing across all connected computers
 * (versioned by the same hybrid logical clock as skills); turning it off
 * stops watching and leaves every skill file where it is.
 */
export class SkillsSync extends Context.Service<
  SkillsSync,
  {
    /** Current view for Settings → Skills. */
    readonly view: Effect.Effect<SkillsSyncView>;
    /** Hears each change of the view. */
    readonly heard: Listeners<SkillsSyncView>["heard"];
    /** Turns sharing on or off across connected computers, returning the new view. */
    readonly setEnabled: (
      enabled: boolean,
    ) => Effect.Effect<SkillsSyncView, SkillsSyncUnreadable | Unsaved>;
    /** Scans locally (when enabled) and kicks off a background peer sync. Called
     * when Settings → Skills lists skills or after Matter imports or removes one. */
    readonly onActivity: Effect.Effect<void>;
    /** `onActivity` soon, in the background, for a caller that doesn't wait:
     * one scan for many saves, as for the folder's own changes. */
    readonly soon: Effect.Effect<void>;
    /** Runs one full sync pass against all enabled peers right now and waits for it. */
    readonly syncNow: Effect.Effect<void>;
    /** Handles `POST /computer/sync/skills/manifest` from a paired computer. */
    readonly handleManifest: (
      request: SyncManifestRequest,
    ) => Effect.Effect<IncomingManifestResult>;
    /** Handles `GET /computer/sync/skills/item?name=...` from a paired computer. */
    readonly handleGetItem: (name: string) => Effect.Effect<IncomingGetItemResult>;
    /** Handles `POST /computer/sync/skills/item` from a paired computer. */
    readonly handlePushItem: (
      wireBytes: Buffer,
      compressed: boolean,
    ) => Effect.Effect<IncomingPushItemResult>;
  }
>()("@matter/SkillsSync") {
  static readonly layer = (
    skillsRoot: string,
    options: { readonly watch?: boolean; readonly background?: boolean } = {},
  ): Layer.Layer<SkillsSync, never, Home | HomeFiles | ThisComputer | Computers | Poller> =>
    Layer.effect(
      SkillsSync,
      Effect.gen(function* () {
        const files = yield* HomeFiles;
        const self = yield* ThisComputer;
        const computers = yield* Computers;
        const poller = yield* Poller;
        const { value: initial, refused } = yield* openSkillsSync;
        const recordRef = yield* Ref.make<SkillsSyncRecord>(initial);
        const heldBackRef = yield* Ref.make<ReadonlyMap<string, HeldBackReason>>(new Map());
        const unsharedRef = yield* Ref.make<ReadonlyMap<string, UnsharedComputer>>(new Map());
        const watcherRef = yield* Ref.make<(() => void) | undefined>(undefined);
        const stateLane = yield* Semaphore.make(1);
        const peerLanes = yield* makeLanes;
        const changed = listeners<SkillsSyncView>();
        const watchSignals = yield* Queue.sliding<void>(1);
        const syncTriggers = yield* Queue.sliding<void>(1);
        const watchEnabled = options.watch !== false;
        const backgroundEnabled = options.background !== false;

        const saveRecord = (next: SkillsSyncRecord) =>
          Effect.provideService(writeSkillsSync(next), HomeFiles, files);

        const buildView = Effect.gen(function* (): Effect.fn.Return<SkillsSyncView> {
          if (Option.isSome(refused)) {
            return { ok: false, problem: problemOf(refused.value) };
          }
          const record = yield* Ref.get(recordRef);
          const enabled = record.setting?.enabled === true;
          const heldBack: HeldBackSkill[] = enabled
            ? [...(yield* Ref.get(heldBackRef)).entries()]
                .map(([name, reason]) => ({ name, reason }))
                .sort((a, b) => a.name.localeCompare(b.name))
            : [];
          const unshared = [...(yield* Ref.get(unsharedRef)).values()].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
          return { ok: true, enabled, unshared, heldBack };
        });

        const lastPublished = yield* Ref.make<SkillsSyncView>(yield* buildView);
        const publishView = (filesChanged = false) =>
          Effect.gen(function* () {
            const next = yield* buildView;
            const prev = yield* Ref.get(lastPublished);
            if (!filesChanged && sameView(prev, next)) return;
            yield* Ref.set(lastPublished, next);
            yield* changed.tell(next);
          });

        const stopWatcher = Effect.gen(function* () {
          const stop = yield* Ref.getAndSet(watcherRef, undefined);
          if (stop) yield* Effect.sync(stop);
        });

        const ensureWatcher = Effect.gen(function* () {
          if (!watchEnabled) return;
          if ((yield* Ref.get(watcherRef)) !== undefined) return;
          const stop = yield* startSkillsWatcher(skillsRoot, () => {
            Queue.offerUnsafe(watchSignals, undefined);
          }).pipe(
            Effect.catch((error) =>
              Effect.as(
                Effect.logWarning(
                  `Skills sync couldn't watch the skills folder: ${failureAccount(error)}`,
                ),
                undefined,
              ),
            ),
          );
          yield* Ref.set(watcherRef, stop);
        });

        const triggerSync = Effect.asVoid(Queue.offer(syncTriggers, undefined));

        /** Scans `~/.agents/skills` inside `stateLane`, updating `heldBackRef`
         * and (when sharing is enabled) minting versions for new, changed or
         * removed skills. */
        const scanLocalUnlocked = (
          scanOptions: { readonly switchedOn?: boolean; readonly watched?: boolean } = {},
        ) =>
          Effect.gen(function* () {
            if (Option.isSome(refused)) return;
            const record = yield* Ref.get(recordRef);
            if (record.setting?.enabled !== true) return;
            const scanned = yield* scanSkillsFolder(skillsRoot, record.items).pipe(
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning(
                    `Skills sync couldn't scan ${skillsRoot}: ${failureAccount(error)}`,
                  ),
                  undefined,
                ),
              ),
            );
            if (!scanned) return;
            yield* ensureWatcher;

            yield* Ref.set(heldBackRef, scanned.heldBack);
            const now = yield* Clock.currentTimeMillis;
            const computerId = (yield* self.now).id;
            const nextItems: Record<string, StoredSkill> = { ...record.items };
            let dirty = false;

            for (const [name, current] of scanned.present) {
              const prev = Object.hasOwn(record.items, name) ? record.items[name] : undefined;
              if (prev && prev.hash === current.hash) {
                if (prev.held || prev.stat !== current.stat) {
                  nextItems[name] = {
                    hash: prev.hash,
                    version: prev.version,
                    ...(current.exec.length ? { exec: current.exec } : {}),
                    stat: current.stat,
                  };
                  dirty = true;
                }
              } else {
                // When its files changed, not when Matter saw it: it may have been
                // closed. One back after its removal is the person's word now.
                const version =
                  prev?.hash === null
                    ? nextVersion(now, computerId, prev.version)
                    : changedVersion(current.maxMtimeMs, now, computerId, prev?.version);
                nextItems[name] = {
                  hash: current.hash,
                  version,
                  ...(current.exec.length ? { exec: [...current.exec] } : {}),
                  stat: current.stat,
                };
                dirty = true;
              }
            }

            const tracked = Object.entries(record.items).filter(([, entry]) => entry.hash !== null);
            const forgetMissing =
              scanned.missing ||
              (tracked.length > 1 &&
                tracked.every(
                  ([name]) => !scanned.present.has(name) && !scanned.heldBack.has(name),
                ));

            // Record removals for tracked skills that disappeared from disk and
            // are not merely held back.
            for (const [name, prev] of tracked) {
              if (prev.hash === null) continue;
              if (scanned.present.has(name)) continue;
              // Kept here at the person's word: the other computers let go of it.
              const onlyHere = scanned.heldBack.get(name) === "onlyHere";
              // Preserve the last shared version across temporary read failures.
              // If this local-only copy is removed, a peer can send its copy back.
              if (scanned.heldBack.has(name) && !onlyHere) {
                if (!prev.held) {
                  nextItems[name] = { ...prev, held: true };
                  dirty = true;
                }
                continue;
              }
              if (!onlyHere && (prev.held || forgetMissing || scanOptions.switchedOn)) {
                delete nextItems[name];
                dirty = true;
                continue;
              }
              nextItems[name] = {
                hash: null,
                version: nextVersion(now, computerId, prev.version),
              };
              dirty = true;
            }

            if (dirty) {
              const nextRecord: SkillsSyncRecord = {
                ...(record.setting ? { setting: record.setting } : {}),
                items: pruneTombstones(nextItems),
              };
              const saved = yield* saveRecord(nextRecord).pipe(
                Effect.as(true),
                Effect.catch((error) =>
                  Effect.as(
                    Effect.logWarning(`Skills sync couldn't save state: ${failureAccount(error)}`),
                    false,
                  ),
                ),
              );
              if (saved) yield* Ref.set(recordRef, nextRecord);
            }

            // A peer may already have updated the record by the time the
            // debounced watch fires. Open pages still need to read the files.
            yield* publishView(scanOptions.watched);
          });

        /** Adopts a newer remote setting inside `stateLane`. Returns whether
         * sharing is now enabled. */
        const adoptRemoteSettingUnlocked = (
          remoteSetting: NonNullable<SkillsSyncRecord["setting"]>,
        ) =>
          Effect.gen(function* () {
            const record = yield* Ref.get(recordRef);
            const wasEnabled = record.setting?.enabled === true;
            const nextRecord: SkillsSyncRecord = {
              ...record,
              setting: remoteSetting,
            };
            const saved = yield* saveRecord(nextRecord).pipe(
              Effect.as(true),
              Effect.catch((error) =>
                Effect.as(
                  Effect.logWarning(`Skills sync couldn't save setting: ${failureAccount(error)}`),
                  false,
                ),
              ),
            );
            if (!saved) return wasEnabled;
            yield* Ref.set(recordRef, nextRecord);
            if (remoteSetting.enabled && !wasEnabled) {
              yield* scanLocalUnlocked({ switchedOn: true });
            } else if (!remoteSetting.enabled && wasEnabled) {
              yield* stopWatcher;
              yield* Ref.set(heldBackRef, new Map());
            }
            yield* publishView();
            return remoteSetting.enabled;
          });

        const setUnshared = (id: string, entry: UnsharedComputer | undefined) =>
          Effect.gen(function* () {
            const changedEntry = yield* Ref.modify(unsharedRef, (current) => {
              const prev = current.get(id);
              if (
                prev?.id === entry?.id &&
                prev?.name === entry?.name &&
                prev?.reason === entry?.reason
              ) {
                return [false, current] as const;
              }
              const next = new Map(current);
              if (entry) next.set(id, entry);
              else next.delete(id);
              return [true, next] as const;
            });
            if (changedEntry) yield* publishView();
          });

        /** Syncs with one paired computer, single-flight per peer. */
        const syncOnePeer = (id: string, name: string) =>
          peerLanes.inLane(
            id,
            Effect.gen(function* () {
              if (Option.isSome(refused)) return;

              // Use the local scan shared by this pass across all peers.
              const snapshot = yield* stateLane.withPermit(
                Effect.gen(function* () {
                  const record = yield* Ref.get(recordRef);
                  const held = yield* Ref.get(heldBackRef);
                  return {
                    record,
                    held,
                    manifest:
                      record.setting?.enabled === true ? manifestOf(record.items, held) : {},
                  };
                }),
              );

              const body = encodeManifestRequest({
                protocol: SKILLS_SYNC_PROTOCOL,
                ...(snapshot.record.setting ? { setting: snapshot.record.setting } : {}),
                items: snapshot.manifest,
              });

              const manifestOutcome = yield* computers.peerExchange(id, {
                method: "POST",
                pathname: COMPUTER_SKILLS_SYNC_MANIFEST_PATH,
                headers: { "content-type": "application/json" },
                body,
                maxBytes: SKILLS_SYNC_LIMITS.maxManifestBodyBytes,
                timeoutMs: MANIFEST_TIMEOUT_MS,
              });

              if (manifestOutcome.kind !== "answered") return;

              if (manifestOutcome.status === 404) {
                // Distinguish an older Matter lacking the sync route from a
                // gateway 404 while the peer is quitting or away.
                if (yield* computers.isReachableMatter(id)) {
                  yield* setUnshared(id, { id, name, reason: "needsUpdate" });
                }
                return;
              }
              if (manifestOutcome.status === 409) {
                yield* setUnshared(id, { id, name, reason: "needsUpdate" });
                return;
              }
              if (manifestOutcome.status !== 200) return;

              const decoded = decodeManifestResponse(manifestOutcome.body.toString("utf8"));
              if (Option.isNone(decoded)) return;
              const remote = decoded.value;
              if (remote.protocol !== SKILLS_SYNC_PROTOCOL) {
                yield* setUnshared(id, { id, name, reason: "needsUpdate" });
                return;
              }
              yield* setUnshared(id, undefined);

              // Reconcile the switch setting and metadata-only item updates.
              const plan = yield* stateLane.withPermit(
                Effect.gen(function* () {
                  let record = yield* Ref.get(recordRef);
                  if (
                    remote.setting &&
                    winningSetting(record.setting, remote.setting) === "remote"
                  ) {
                    const nowEnabled = yield* adoptRemoteSettingUnlocked(remote.setting);
                    record = yield* Ref.get(recordRef);
                    if (!nowEnabled) {
                      return {
                        enabled: false as const,
                        propagated: true,
                        pulls: [] as { name: string }[],
                        pushes: [] as { name: string }[],
                      };
                    }
                  }
                  if (record.setting?.enabled !== true) {
                    return {
                      enabled: false as const,
                      propagated: false,
                      pulls: [] as { name: string }[],
                      pushes: [] as { name: string }[],
                    };
                  }

                  const held = yield* Ref.get(heldBackRef);
                  const localManifest = manifestOf(record.items, held);
                  const actions = reconcileItems(localManifest, remote.items, {
                    skipLocal: new Set(held.keys()),
                    skipRemote: new Set(remote.heldBack ?? []),
                  });

                  const nextItems: Record<string, StoredSkill> = { ...record.items };
                  let dirty = false;
                  let propagated = false;
                  const pulls: { name: string }[] = [];
                  const pushes: { name: string }[] = [];

                  for (const action of actions) {
                    if (action.kind === "adoptVersion") {
                      const prev = nextItems[action.name];
                      if (prev && prev.hash === action.hash) {
                        nextItems[action.name] = { ...prev, version: action.version };
                        dirty = true;
                        propagated = true;
                      }
                    } else if (action.kind === "removeLocal") {
                      const prev = nextItems[action.name];
                      if (prev && prev.hash !== null) {
                        const removed = yield* removeSkillSafely(skillsRoot, action.name, prev);
                        if (removed === "removed") {
                          nextItems[action.name] = { hash: null, version: action.version };
                          dirty = true;
                          propagated = true;
                        } else if (removed === "heldBack") {
                          yield* Ref.update(heldBackRef, (m) => {
                            const copy = new Map(m);
                            copy.set(action.name, "link");
                            return copy;
                          });
                        }
                      } else {
                        // Record tombstone even if this computer never had the skill
                        // so A -> B -> C removal propagation works.
                        nextItems[action.name] = { hash: null, version: action.version };
                        dirty = true;
                        propagated = true;
                      }
                    } else if (action.kind === "pull") {
                      pulls.push({ name: action.name });
                    } else if (action.kind === "push") {
                      pushes.push({ name: action.name });
                    }
                  }

                  if (dirty) {
                    const nextRecord: SkillsSyncRecord = {
                      ...(record.setting ? { setting: record.setting } : {}),
                      items: pruneTombstones(nextItems),
                    };
                    const saved = yield* saveRecord(nextRecord).pipe(
                      Effect.as(true),
                      Effect.catch((error) =>
                        Effect.as(
                          Effect.logWarning(
                            `Skills sync couldn't save reconciled state: ${failureAccount(error)}`,
                          ),
                          false,
                        ),
                      ),
                    );
                    if (saved) yield* Ref.set(recordRef, nextRecord);
                  }

                  yield* publishView();
                  return { enabled: true as const, propagated, pulls, pushes };
                }),
              );

              if (!plan.enabled) {
                if (plan.propagated) yield* triggerSync;
                return;
              }

              let anyChanged = plan.propagated;

              // Pull newer skills one at a time to bound peak memory.
              for (const { name: skillName } of plan.pulls) {
                const got = yield* computers.peerExchange(id, {
                  method: "GET",
                  pathname: COMPUTER_SKILLS_SYNC_ITEM_PATH,
                  search: `?name=${encodeURIComponent(skillName)}`,
                  maxBytes: SKILLS_SYNC_LIMITS.maxWireItemBytes,
                  timeoutMs: ITEM_TIMEOUT_MS,
                });
                if (got.kind !== "answered" || got.status !== 200) continue;
                const compressed =
                  String(got.headers["content-encoding"] ?? "").toLowerCase() === "gzip";
                const bundle = yield* unpackSkillBundle(got.body, compressed);
                if (!bundle || bundle.header.name !== skillName) continue;

                const applied = yield* stateLane.withPermit(
                  Effect.gen(function* () {
                    const record = yield* Ref.get(recordRef);
                    if (record.setting?.enabled !== true) return false;
                    const held = yield* Ref.get(heldBackRef);
                    if (held.has(skillName)) return false;
                    const prev = Object.hasOwn(record.items, skillName)
                      ? record.items[skillName]
                      : undefined;
                    if (prev && compareVersion(prev.version, bundle.header.version) >= 0) {
                      return false;
                    }
                    const outcome = yield* applySkillBundle(skillsRoot, bundle, prev);
                    if (outcome.kind === "failed")
                      yield* Effect.logWarning(
                        `Skills sync couldn't write pulled skill ${skillName}: ${failureAccount(outcome.cause)}`,
                      );
                    if (outcome.kind !== "applied") return false;
                    const exec = bundle.files.filter((f) => f.exec).map((f) => f.path);
                    const nextRecord: SkillsSyncRecord = {
                      ...(record.setting ? { setting: record.setting } : {}),
                      items: pruneTombstones({
                        ...record.items,
                        [skillName]: {
                          hash: bundle.header.hash,
                          version: bundle.header.version,
                          ...(exec.length ? { exec } : {}),
                          ...(outcome.stat ? { stat: outcome.stat } : {}),
                        },
                      }),
                    };
                    const saved = yield* saveRecord(nextRecord).pipe(
                      Effect.as(true),
                      Effect.catch((error) =>
                        Effect.as(
                          Effect.logWarning(
                            `Skills sync couldn't save pulled skill ${skillName}: ${failureAccount(error)}`,
                          ),
                          false,
                        ),
                      ),
                    );
                    if (saved) yield* Ref.set(recordRef, nextRecord);
                    return saved;
                  }),
                );
                if (applied) anyChanged = true;
              }

              // Push newer local skills one at a time.
              for (const { name: skillName } of plan.pushes) {
                const packed = yield* stateLane.withPermit(
                  Effect.gen(function* () {
                    const record = yield* Ref.get(recordRef);
                    if (record.setting?.enabled !== true) return undefined;
                    const entry = Object.hasOwn(record.items, skillName)
                      ? record.items[skillName]
                      : undefined;
                    if (!entry || entry.hash === null) return undefined;
                    const res = yield* packSkillBundle(
                      skillsRoot,
                      skillName,
                      entry.version,
                      entry.exec,
                    );
                    if (!res.ok) return undefined;
                    if (res.hash !== entry.hash) {
                      // Local file changed since scan; re-scan on next pass rather
                      // than pushing a mismatched version.
                      yield* scanLocalUnlocked();
                      return undefined;
                    }
                    return res.gzipped;
                  }),
                );
                if (!packed) continue;
                const pushed = yield* computers.peerExchange(id, {
                  method: "POST",
                  pathname: COMPUTER_SKILLS_SYNC_ITEM_PATH,
                  headers: {
                    "content-type": "application/octet-stream",
                    "content-encoding": "gzip",
                  },
                  body: packed,
                  maxBytes: 4096,
                  timeoutMs: ITEM_TIMEOUT_MS,
                });
                if (pushed.kind === "answered" && pushed.status === 200) {
                  decodePushResponse(pushed.body.toString("utf8"));
                }
              }

              // Propagate newly received changes to other peers (A -> B -> C).
              if (anyChanged) {
                const others = yield* computers.listed.pipe(
                  Effect.map((list) => list.filter((c) => !c.off && c.id !== id)),
                  Effect.orElseSucceed(() => []),
                );
                if (others.length > 0) yield* triggerSync;
              }
            }),
          );

        const syncAllPeers = Effect.gen(function* () {
          if (Option.isSome(refused)) return;
          const peers = yield* computers.listed.pipe(
            Effect.map((list) => list.filter((c) => !c.off)),
            Effect.orElseSucceed(() => []),
          );
          // Drop unshared entries for computers removed or turned off.
          const activeIds = new Set(peers.map((c) => c.id));
          const pruned = yield* Ref.modify(unsharedRef, (current) => {
            let removedAny = false;
            const next = new Map<string, UnsharedComputer>();
            for (const [peerId, entry] of current) {
              if (activeIds.has(peerId)) {
                const match = peers.find((p) => p.id === peerId);
                next.set(peerId, match ? { ...entry, name: match.name } : entry);
              } else {
                removedAny = true;
              }
            }
            return [removedAny, next] as const;
          });
          if (pruned) yield* publishView();

          if (peers.length > 0) yield* stateLane.withPermit(scanLocalUnlocked());
          yield* Effect.forEach(peers, (peer) => syncOnePeer(peer.id, peer.name), {
            concurrency: PEER_CONCURRENCY,
            discard: true,
          });
        });

        const setEnabled = Effect.fn("SkillsSync.setEnabled")(function* (enabled: boolean) {
          if (Option.isSome(refused)) return yield* refused.value;
          const computerId = (yield* self.now).id;
          yield* stateLane
            .withPermit(
              Effect.gen(function* () {
                const record = yield* Ref.get(recordRef);
                const now = yield* Clock.currentTimeMillis;
                const setting = {
                  enabled,
                  version: nextVersion(now, computerId, record.setting?.version),
                };
                const nextRecord: SkillsSyncRecord = { ...record, setting };
                yield* saveRecord(nextRecord);
                yield* Ref.set(recordRef, nextRecord);
                if (enabled) {
                  yield* scanLocalUnlocked({ switchedOn: record.setting?.enabled !== true });
                } else {
                  yield* stopWatcher;
                  yield* Ref.set(heldBackRef, new Map());
                }
              }),
            )
            .pipe(Effect.uninterruptible);
          yield* publishView();
          if (backgroundEnabled) yield* triggerSync;
          return yield* buildView;
        });

        const onActivity = Effect.fn("SkillsSync.onActivity")(function* () {
          if (Option.isSome(refused)) return;
          yield* stateLane.withPermit(scanLocalUnlocked());
          if (backgroundEnabled) yield* triggerSync;
        });

        const handleManifest = Effect.fn("SkillsSync.handleManifest")(function* (
          request: SyncManifestRequest,
        ): Effect.fn.Return<IncomingManifestResult> {
          if (Option.isSome(refused)) return { kind: "unavailable" as const };
          if (request.protocol !== SKILLS_SYNC_PROTOCOL) return { kind: "unsupported" as const };
          const result = yield* stateLane.withPermit(
            Effect.gen(function* () {
              let record = yield* Ref.get(recordRef);
              let shouldPropagate = false;

              if (request.setting && winningSetting(record.setting, request.setting) === "remote") {
                yield* adoptRemoteSettingUnlocked(request.setting);
                record = yield* Ref.get(recordRef);
                shouldPropagate = true;
              }

              if (record.setting?.enabled !== true) {
                return {
                  shouldPropagate,
                  response: {
                    protocol: SKILLS_SYNC_PROTOCOL,
                    ...(record.setting ? { setting: record.setting } : {}),
                    items: {},
                  } satisfies SyncManifestResponse,
                };
              }

              yield* scanLocalUnlocked();
              record = yield* Ref.get(recordRef);
              const held = yield* Ref.get(heldBackRef);
              const localManifest = manifestOf(record.items, held);
              const actions = reconcileItems(localManifest, request.items, {
                skipLocal: new Set(held.keys()),
              });

              const nextItems: Record<string, StoredSkill> = { ...record.items };
              let dirty = false;

              for (const action of actions) {
                if (action.kind === "adoptVersion") {
                  const prev = nextItems[action.name];
                  if (prev && prev.hash === action.hash) {
                    nextItems[action.name] = { ...prev, version: action.version };
                    dirty = true;
                    shouldPropagate = true;
                  }
                } else if (action.kind === "removeLocal") {
                  const prev = nextItems[action.name];
                  if (prev && prev.hash !== null) {
                    const removed = yield* removeSkillSafely(skillsRoot, action.name, prev);
                    if (removed === "removed") {
                      nextItems[action.name] = { hash: null, version: action.version };
                      dirty = true;
                      shouldPropagate = true;
                    }
                  } else {
                    nextItems[action.name] = { hash: null, version: action.version };
                    dirty = true;
                    shouldPropagate = true;
                  }
                }
              }

              if (dirty) {
                const nextRecord: SkillsSyncRecord = {
                  ...(record.setting ? { setting: record.setting } : {}),
                  items: pruneTombstones(nextItems),
                };
                const saved = yield* saveRecord(nextRecord).pipe(
                  Effect.as(true),
                  Effect.catch((error) =>
                    Effect.as(
                      Effect.logWarning(
                        `Skills sync couldn't save incoming manifest state: ${failureAccount(error)}`,
                      ),
                      false,
                    ),
                  ),
                );
                if (saved) {
                  yield* Ref.set(recordRef, nextRecord);
                  record = nextRecord;
                }
              }

              const latestHeld = yield* Ref.get(heldBackRef);
              const heldBackNames = [...latestHeld.keys()].filter(isPortableSkillName).sort();
              return {
                shouldPropagate,
                response: {
                  protocol: SKILLS_SYNC_PROTOCOL,
                  ...(record.setting ? { setting: record.setting } : {}),
                  items: manifestOf(record.items, latestHeld),
                  ...(heldBackNames.length ? { heldBack: heldBackNames } : {}),
                } satisfies SyncManifestResponse,
              };
            }),
          );
          if (backgroundEnabled && result.shouldPropagate) yield* triggerSync;
          return { kind: "ok" as const, response: result.response };
        });

        const handleGetItem = Effect.fn("SkillsSync.handleGetItem")(function* (
          name: string,
        ): Effect.fn.Return<IncomingGetItemResult> {
          if (Option.isSome(refused)) return { kind: "unavailable" as const };
          if (!isPortableSkillName(name)) return { kind: "badRequest" as const };
          return yield* stateLane.withPermit(
            Effect.gen(function* () {
              const record = yield* Ref.get(recordRef);
              if (record.setting?.enabled !== true) return { kind: "off" as const };
              const held = yield* Ref.get(heldBackRef);
              if (held.has(name)) return { kind: "heldBack" as const };
              const entry = Object.hasOwn(record.items, name) ? record.items[name] : undefined;
              if (!entry || entry.hash === null) return { kind: "notFound" as const };

              const packed = yield* packSkillBundle(skillsRoot, name, entry.version, entry.exec);
              if (!packed.ok) {
                return packed.reason === "missing"
                  ? ({ kind: "notFound" } as const)
                  : ({ kind: "heldBack" } as const);
              }
              if (packed.hash !== entry.hash) {
                // Disk changed since last scan: refresh version and re-pack with it.
                yield* scanLocalUnlocked();
                const fresh = (yield* Ref.get(recordRef)).items[name];
                if (!fresh || fresh.hash === null) return { kind: "notFound" as const };
                const repacked = yield* packSkillBundle(
                  skillsRoot,
                  name,
                  fresh.version,
                  fresh.exec,
                );
                if (!repacked.ok) return { kind: "heldBack" as const };
                return { kind: "ok" as const, gzipped: repacked.gzipped };
              }
              return { kind: "ok" as const, gzipped: packed.gzipped };
            }),
          );
        });

        const handlePushItem = Effect.fn("SkillsSync.handlePushItem")(function* (
          wireBytes: Buffer,
          compressed: boolean,
        ): Effect.fn.Return<IncomingPushItemResult> {
          if (Option.isSome(refused)) return { kind: "unavailable" as const };
          const bundle = yield* unpackSkillBundle(wireBytes, compressed);
          if (!bundle) return { kind: "badRequest" as const };

          const outcome = yield* stateLane.withPermit(
            Effect.gen(function* () {
              const record = yield* Ref.get(recordRef);
              if (record.setting?.enabled !== true) {
                return { kind: "ok" as const, applied: "off" as const, propagate: false };
              }
              const { name, version, hash } = bundle.header;
              const held = yield* Ref.get(heldBackRef);
              if (held.has(name)) {
                return { kind: "ok" as const, applied: "heldBack" as const, propagate: false };
              }
              const prev = Object.hasOwn(record.items, name) ? record.items[name] : undefined;
              if (prev && compareVersion(prev.version, version) >= 0) {
                return { kind: "ok" as const, applied: "older" as const, propagate: false };
              }
              if (prev && prev.hash === hash) {
                const nextRecord: SkillsSyncRecord = {
                  ...(record.setting ? { setting: record.setting } : {}),
                  items: pruneTombstones({
                    ...record.items,
                    [name]: { ...prev, version },
                  }),
                };
                const saved = yield* saveRecord(nextRecord).pipe(
                  Effect.as(true),
                  Effect.catch(() => Effect.succeed(false)),
                );
                if (!saved) return { kind: "failed" as const, propagate: false };
                yield* Ref.set(recordRef, nextRecord);
                return { kind: "ok" as const, applied: "applied" as const, propagate: true };
              }

              const applied = yield* applySkillBundle(skillsRoot, bundle, prev);
              if (applied.kind === "heldBack") {
                return { kind: "ok" as const, applied: "heldBack" as const, propagate: false };
              }
              if (applied.kind === "changedLocally") {
                yield* scanLocalUnlocked();
                return {
                  kind: "ok" as const,
                  applied: "changedLocally" as const,
                  propagate: true,
                };
              }
              if (applied.kind === "failed") {
                yield* Effect.logWarning(
                  `Skills sync couldn't write incoming skill ${name}: ${failureAccount(applied.cause)}`,
                );
                return { kind: "failed" as const, propagate: false };
              }

              const exec = bundle.files.filter((file) => file.exec).map((file) => file.path);
              const nextRecord: SkillsSyncRecord = {
                ...(record.setting ? { setting: record.setting } : {}),
                items: pruneTombstones({
                  ...record.items,
                  [name]: {
                    hash,
                    version,
                    ...(exec.length ? { exec } : {}),
                    ...(applied.stat ? { stat: applied.stat } : {}),
                  },
                }),
              };
              const saved = yield* saveRecord(nextRecord).pipe(
                Effect.as(true),
                Effect.catch(() => Effect.succeed(false)),
              );
              if (!saved) return { kind: "failed" as const, propagate: false };
              yield* Ref.set(recordRef, nextRecord);
              return { kind: "ok" as const, applied: "applied" as const, propagate: true };
            }),
          );

          if (outcome.kind === "failed") return { kind: "failed" as const };
          // A catch-up sends many individual skills. Coalesce them with
          // filesystem events before forwarding to the other computers.
          if (backgroundEnabled && outcome.propagate) yield* Queue.offer(watchSignals, undefined);
          return { kind: "ok" as const, response: { applied: outcome.applied } };
        });

        // Finish cleanup before any transfer can start using staging.
        if (initial.setting && Option.isNone(refused)) yield* cleanupSkillsSyncStaging(skillsRoot);
        if (initial.setting?.enabled) yield* stateLane.withPermit(scanLocalUnlocked());

        // Clean shutdown: stop folder watcher and finish any in-flight state update.
        yield* Effect.addFinalizer(() =>
          Effect.andThen(stopWatcher, stateLane.withPermit(Effect.void)),
        );

        // Debounced folder watch consumer.
        if (watchEnabled || backgroundEnabled) {
          yield* Effect.gen(function* () {
            yield* Queue.take(watchSignals);
            yield* Effect.sleep(Duration.millis(WATCH_DEBOUNCE_MS));
            yield* Queue.clear(watchSignals);
            yield* stateLane.withPermit(scanLocalUnlocked({ watched: true }));
            if (backgroundEnabled && (yield* Ref.get(recordRef)).setting?.enabled)
              yield* triggerSync;
          }).pipe(
            // Saves wait on this loop: a bug in one pass is logged and the next one runs.
            Effect.catchDefect((defect) =>
              Effect.logError(`Skills sync couldn't look at the skills: ${failureAccount(defect)}`),
            ),
            Effect.forever,
            Effect.forkScoped,
          );
        }

        // Coalesced background peer-sync worker.
        if (backgroundEnabled) {
          yield* Effect.gen(function* () {
            yield* Queue.take(syncTriggers);
            yield* syncAllPeers;
          }).pipe(Effect.forever, Effect.forkScoped);

          // A fresh home has no choice to broadcast on startup, pairing
          // or reconnect. Discover a peer's choice when Skills opens or
          // at the next paced check, leaving unrelated connections alone.
          const peersChanged = () => {
            if (Ref.getUnsafe(recordRef).setting) Queue.offerUnsafe(syncTriggers, undefined);
          };
          yield* computers.heard(peersChanged);
          yield* computers.cameBack(peersChanged);

          // On a one-way pairing only this computer can initiate. While
          // off, check the switch with an empty manifest and no file scan.
          yield* Effect.asVoid(
            poller.every(
              FALLBACK_SYNC_PACE,
              Effect.void,
              (_, before) => (before || initial.setting ? triggerSync : Effect.void),
              true,
            ),
          );
        }

        return SkillsSync.of({
          view: buildView,
          heard: changed.heard,
          setEnabled,
          onActivity: onActivity(),
          soon:
            watchEnabled || backgroundEnabled
              ? Effect.asVoid(Queue.offer(watchSignals, undefined))
              : onActivity(),
          syncNow: syncAllPeers,
          handleManifest,
          handleGetItem,
          handlePushItem,
        });
      }),
    );
}

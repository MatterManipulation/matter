import * as Schema from "effect/Schema";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE } from "../../sdk/attachments.ts";

// Files attached while a conversation's computer is away: their bytes wait in
// the page's IndexedDB beside the persisted draft or waiting outbox message,
// and are copied over through the existing attach route once that computer is
// back, then deleted here. Removing the chip, removing the waiting message, or
// removing/unpairing that computer deletes the kept bytes.

const DATABASE = "matter-staged-attachments";
const STORE = "files";

/** Total bytes kept on this device for one waiting message, derived from the
 * per-file attachment cap so a waiting message stays within browser storage. */
export const STAGED_MESSAGE_MAX_BYTES = ATTACHMENT_MAX_BYTES * 2;

/** Why adding another file while away exceeds one waiting message's cap. */
export const tooLargeForWaitingMessage = () =>
  `Waiting files are limited to ${STAGED_MESSAGE_MAX_BYTES / 1024 / 1024} MB per message`;

const words = (max: number) => Schema.String.check(Schema.isMaxCodePoints(max));

/** What the draft or waiting outbox keeps in localStorage for one staged file;
 * the bytes live under `id` in IndexedDB. */
const stagedAttachmentRefSchema = Schema.Struct({
  id: words(128).check(Schema.isMinCodePoints(1)),
  name: words(1_024).check(Schema.isMinCodePoints(1)),
  size: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(0),
    Schema.isLessThanOrEqualTo(ATTACHMENT_MAX_BYTES),
  ),
});

export type StagedAttachmentRef = typeof stagedAttachmentRefSchema.Type;

export const stagedAttachmentsSchema = Schema.mutable(
  Schema.Array(stagedAttachmentRefSchema),
).check(Schema.isMaxLength(ATTACHMENTS_PER_MESSAGE));

/** One staged file's metadata and raw bytes kept in IndexedDB. */
export type StagedAttachmentRecord = StagedAttachmentRef & {
  readonly computer: string;
  readonly bytes: Uint8Array;
};

export interface StagedAttachmentStore {
  put(record: StagedAttachmentRecord): Promise<void>;
  get(id: string): Promise<StagedAttachmentRecord | undefined>;
  remove(id: string): Promise<void>;
  removeMany(ids: readonly string[]): Promise<void>;
  removeByComputer(computer: string): Promise<void>;
  clear(): Promise<void>;
}

/** Plain words for a chip when this device's storage refuses a staged file. */
export function stagedStorageProblem(error: unknown): string {
  if (
    error instanceof Error &&
    (error.name === "QuotaExceededError" || /quota/i.test(error.message))
  ) {
    return "Not enough storage on this device.";
  }
  return "This device couldn't keep the file.";
}

const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, failed) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });

const ended = (transaction: IDBTransaction) =>
  new Promise<void>((done, failed) => {
    transaction.oncomplete = () => done();
    transaction.onerror = () => failed(transaction.error);
    transaction.onabort = () => failed(transaction.error);
  });

function decodeRecord(raw: unknown): StagedAttachmentRecord | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.computer !== "string" ||
    typeof record.name !== "string" ||
    typeof record.size !== "number"
  ) {
    return undefined;
  }
  const bytes =
    record.bytes instanceof Uint8Array
      ? record.bytes
      : record.bytes instanceof ArrayBuffer
        ? new Uint8Array(record.bytes)
        : undefined;
  if (!bytes) return undefined;
  return {
    id: record.id,
    computer: record.computer,
    name: record.name,
    size: record.size,
    bytes,
  };
}

/** IndexedDB store for staged attachment bytes, opened lazily once. */
function databaseStagedStore(factory: IDBFactory): StagedAttachmentStore {
  let opened: Promise<IDBDatabase> | undefined;
  const database = () => {
    opened ??= new Promise<IDBDatabase>((done, failed) => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) {
          request.result.createObjectStore(STORE);
        }
      };
      request.onsuccess = () => done(request.result);
      request.onerror = () => {
        opened = undefined;
        failed(request.error);
      };
    });
    return opened;
  };
  return {
    put: async (record) => {
      const transaction = (await database()).transaction(STORE, "readwrite");
      transaction.objectStore(STORE).put(record, record.id);
      await ended(transaction);
    },
    get: async (id) => {
      const store = (await database()).transaction(STORE).objectStore(STORE);
      return decodeRecord(await answer(store.get(id)));
    },
    remove: async (id) => {
      const transaction = (await database()).transaction(STORE, "readwrite");
      transaction.objectStore(STORE).delete(id);
      await ended(transaction);
    },
    removeMany: async (ids) => {
      if (!ids.length) return;
      const transaction = (await database()).transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      for (const id of ids) store.delete(id);
      await ended(transaction);
    },
    removeByComputer: async (computer) => {
      const transaction = (await database()).transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      const [keys, values] = await Promise.all([
        answer(store.getAllKeys()),
        answer(store.getAll()),
      ]);
      for (let i = 0; i < keys.length; i += 1) {
        const value = values[i] as { computer?: unknown } | undefined;
        const key = keys[i];
        if (value?.computer === computer && key !== undefined) store.delete(key);
      }
      await ended(transaction);
    },
    clear: async () => {
      const transaction = (await database()).transaction(STORE, "readwrite");
      transaction.objectStore(STORE).clear();
      await ended(transaction);
    },
  };
}

/** In-memory store for tests where IndexedDB isn't present or a failure is scripted. */
export function memoryStagedStore(): StagedAttachmentStore & {
  readonly records: Map<string, StagedAttachmentRecord>;
} {
  const records = new Map<string, StagedAttachmentRecord>();
  return {
    records,
    put: async (record) => {
      records.set(record.id, { ...record, bytes: new Uint8Array(record.bytes) });
    },
    get: async (id) => records.get(id),
    remove: async (id) => {
      records.delete(id);
    },
    removeMany: async (ids) => {
      for (const id of ids) records.delete(id);
    },
    removeByComputer: async (computer) => {
      for (const [id, record] of records) {
        if (record.computer === computer) records.delete(id);
      }
    },
    clear: async () => {
      records.clear();
    },
  };
}

const UNAVAILABLE_STORE: StagedAttachmentStore = {
  put: () => Promise.reject(new Error("IndexedDB is not available")),
  get: async () => undefined,
  remove: async () => {},
  removeMany: async () => {},
  removeByComputer: async () => {},
  clear: async () => {},
};

let overrideStore: StagedAttachmentStore | undefined;
let defaultStore: StagedAttachmentStore | undefined;

/** Replaces the staged attachment store for tests; pass `undefined` to restore the default. */
export function setStagedAttachmentStore(store: StagedAttachmentStore | undefined): void {
  overrideStore = store;
}

/** The active staged attachment store: the test override, IndexedDB, or unavailable. */
export function stagedAttachmentStore(): StagedAttachmentStore {
  if (overrideStore) return overrideStore;
  if (typeof globalThis.indexedDB === "undefined") return UNAVAILABLE_STORE;
  defaultStore ??= databaseStagedStore(globalThis.indexedDB);
  return defaultStore;
}

const computerClearedListeners = new Set<(computer: string) => void>();

/** Subscribes to be notified when all staged files for a computer are cleared
 * (e.g. computer removed or unpaired). */
export function onStagedComputerCleared(listener: (computer: string) => void): () => void {
  computerClearedListeners.add(listener);
  return () => computerClearedListeners.delete(listener);
}

/** Deletes all staged bytes for `computer` and notifies active drafts to drop their staged chips. */
export function clearStagedForComputer(computer: string): void {
  for (const listener of [...computerClearedListeners]) listener(computer);
  void stagedAttachmentStore()
    .removeByComputer(computer)
    .catch(() => {});
}

/** Clears kept staged bytes, as a test resetting conversations needs. */
export function forgetStagedAttachments(): void {
  computerClearedListeners.clear();
  if (overrideStore) {
    void overrideStore.clear().catch(() => {});
  } else if (defaultStore) {
    void defaultStore.clear().catch(() => {});
  }
}

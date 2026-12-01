import type { KeptStore } from "./kept-conversations.ts";

// Where Matter's phone app keeps the conversations it drew: the web view's
// own database, which holds what the page's storage can't (that keeps a few
// megabytes in all) without anything of the app's native half.

const DATABASE = "matter-kept";
const CONVERSATIONS = "conversations";

/** `request`'s answer, as a promise. */
const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, failed) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });

/** `transaction`'s end: written, or why not. */
const ended = (transaction: IDBTransaction) =>
  new Promise<void>((done, failed) => {
    transaction.oncomplete = () => done();
    transaction.onerror = () => failed(transaction.error);
    transaction.onabort = () => failed(transaction.error);
  });

/** The web view's database, opened once, as first asked. */
export function databaseStore(factory: IDBFactory = indexedDB): KeptStore {
  let opened: Promise<IDBDatabase> | undefined;
  const database = () => {
    opened ??= new Promise((done, failed) => {
      const request = factory.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(CONVERSATIONS);
      request.onsuccess = () => done(request.result);
      request.onerror = () => failed(request.error);
    });
    return opened;
  };
  return {
    all: async () => {
      const store = (await database()).transaction(CONVERSATIONS).objectStore(CONVERSATIONS);
      const [keys, values] = await Promise.all([
        answer(store.getAllKeys()),
        answer(store.getAll()),
      ]);
      return keys.flatMap((key, index) => {
        const value: unknown = values[index];
        return typeof key === "string" && typeof value === "string" ? [[key, value] as const] : [];
      });
    },
    keys: async () => {
      const store = (await database()).transaction(CONVERSATIONS).objectStore(CONVERSATIONS);
      return (await answer(store.getAllKeys())).filter((key) => typeof key === "string");
    },
    change: async (written, removed) => {
      const transaction = (await database()).transaction(CONVERSATIONS, "readwrite");
      const store = transaction.objectStore(CONVERSATIONS);
      for (const key of removed) store.delete(key);
      for (const [key, value] of written) store.put(value, key);
      await ended(transaction);
    },
    clear: async () => {
      const transaction = (await database()).transaction(CONVERSATIONS, "readwrite");
      transaction.objectStore(CONVERSATIONS).clear();
      await ended(transaction);
    },
  };
}

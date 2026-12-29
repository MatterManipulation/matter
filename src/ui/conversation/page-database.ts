// The web view's own databases (IndexedDB), each of one store, for what the
// page's storage can't hold.

/** `request`'s answer, as a promise. */
export const answer = <T>(request: IDBRequest<T>) =>
  new Promise<T>((done, failed) => {
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });

/** `transaction`'s end: written, or why not. */
export const ended = (transaction: IDBTransaction) =>
  new Promise<void>((done, failed) => {
    transaction.oncomplete = () => done();
    transaction.onerror = () => failed(transaction.error);
    transaction.onabort = () => failed(transaction.error);
  });

/** The database `name` with its one `store`, opened once, as first asked, and
 * again after an open that failed. */
export function pageDatabase(factory: IDBFactory, name: string, store: string) {
  let opened: Promise<IDBDatabase> | undefined;
  return () => {
    opened ??= new Promise((done, failed) => {
      const request = factory.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(store);
      request.onsuccess = () => done(request.result);
      request.onerror = () => {
        opened = undefined;
        failed(request.error);
      };
    });
    return opened;
  };
}

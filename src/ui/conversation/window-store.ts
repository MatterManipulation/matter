import type * as Schema from "effect/Schema";
import { windowDecoder } from "./window-store-schema.ts";

export type WindowStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** The page's storage, where it has one: none where reading it throws. */
export const storage = (): WindowStorage | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Window conveniences keep their existing keys; a damaged entry never prevents eviction. */
export function windowStore<T>(prefix: string, schema: Schema.Codec<T>, max: number) {
  const decode = windowDecoder(schema);
  const keys = (storage: WindowStorage): string[] => {
    const found: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(prefix)) found.push(key.slice(prefix.length));
    }
    return found;
  };
  const read = (key: string, storage: WindowStorage | undefined): T | undefined => {
    try {
      const raw = storage?.getItem(prefix + key);
      return raw === null || raw === undefined ? undefined : decode(JSON.parse(raw));
    } catch {
      return undefined;
    }
  };
  const remove = (key: string, storage: WindowStorage | undefined) => {
    try {
      storage?.removeItem(prefix + key);
    } catch {
      // Storage that refuses even that keeps what it had: the act that no
      // longer needs the entry has succeeded, and must not fail for it.
    }
  };
  return {
    keys,
    read,
    remove,
    write(
      key: string,
      value: T,
      storage: WindowStorage | undefined,
      evicted?: (key: string) => void,
    ) {
      if (!storage) return;
      try {
        storage.setItem(prefix + key, JSON.stringify(decode(value)));
      } catch {
        // Storage full or blocked, or a value its schema refuses (a draft too
        // long to send): it lasts while the window runs, and no older value
        // comes back in its place.
        remove(key, storage);
        return;
      }
      try {
        const age = (key: string) => {
          const value = read(key, storage);
          return value && typeof value === "object" && "at" in value && typeof value.at === "number"
            ? value.at
            : Number.NEGATIVE_INFINITY;
        };
        const all = keys(storage).sort((a, b) => age(a) - age(b));
        for (const key of all.slice(0, Math.max(0, all.length - max))) {
          remove(key, storage);
          evicted?.(key);
        }
      } catch {
        /* Storage blocked: the oldest stay until the next write. */
      }
    },
    /** Writes `value` in place of what `key` holds, the oldest past `max`
     * going after; one it can't write (storage full or blocked, or a value
     * its schema refuses) leaves what it held as it was. Whether it was written. */
    replace(key: string, value: T, storage: WindowStorage | undefined): boolean {
      if (!storage) return false;
      try {
        storage.setItem(prefix + key, JSON.stringify(decode(value)));
      } catch {
        return false;
      }
      // Written: the same again only to let the oldest go.
      this.write(key, value, storage);
      return true;
    },
    clear(storage: WindowStorage | undefined) {
      if (storage) for (const key of keys(storage)) remove(key, storage);
    },
  };
}

import { type FenceStore, type KeptStore, phoneKept } from "../src/renderer/kept-conversations.ts";

/** A store in memory: what it holds, as written; `gate` holds its reads back
 * until it is opened, and `refuse` makes its next change fail. */
export function heldStore(held = new Map<string, string>()) {
  let opened: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();
  let refusing = 0;
  const store: KeptStore & {
    held: Map<string, string>;
    hold(): () => void;
    refuse(times?: number): void;
  } = {
    held,
    hold: () => {
      gate = new Promise((done) => {
        opened = done;
      });
      return () => opened();
    },
    refuse: (times = 1) => {
      refusing = times;
    },
    all: async () => {
      await gate;
      return [...held];
    },
    keys: async () => {
      await gate;
      return [...held.keys()];
    },
    change: async (written, removed) => {
      if (refusing > 0) {
        refusing -= 1;
        throw new Error("The phone's database refused it");
      }
      for (const key of removed) held.delete(key);
      for (const [key, value] of written) held.set(key, value);
    },
    clear: async () => {
      if (refusing > 0) {
        refusing -= 1;
        throw new Error("The phone's database refused it");
      }
      held.clear();
    },
  };
  return store;
}

/** What was dropped and may still be on the phone, kept in memory. */
export function heldFence(): FenceStore & { now: ReturnType<FenceStore["read"]> } {
  const fence = {
    now: { computers: [] } as ReturnType<FenceStore["read"]>,
    read: () => fence.now,
    write: (next: ReturnType<FenceStore["read"]>) => {
      fence.now = next;
    },
  };
  return fence;
}

/** The phone's keeping over `store`, at the time `clock.now` says; its
 * writes wait for `write()`, as its timer would after `KEEP_AFTER_MS`. */
export function keeping(store = heldStore(), clock = { now: 1_000_000 }, fence = heldFence()) {
  const due: (() => void)[] = [];
  const asked: number[] = [];
  const failures: string[] = [];
  const kept = phoneKept(
    store,
    fence,
    () => clock.now,
    (run, ms) => {
      asked.push(ms);
      due.push(run);
      return () => due.splice(due.indexOf(run), 1);
    },
    (what) => void failures.push(what),
  );
  return {
    kept,
    store,
    fence,
    clock,
    asked,
    failures,
    /** Runs the write its timer would run, and waits for it. */
    write: async () => {
      for (const run of due.splice(0)) run();
      await kept.flush();
    },
  };
}

import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import * as Effect from "effect/Effect";
import { beforeEach, expect, test, vi } from "vitest";
import { tempFolder } from "./temp-folder.ts";

const syncCalls: {
  kind: "writeWhole" | "syncFolder";
  file: string;
  options?: unknown;
}[] = [];

/** Each synchronous flush asked of the system, a file's or a folder's. */
const flushes = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  const flushed =
    <A extends unknown[]>(flush: (...args: A) => void) =>
    (...args: A) => {
      flushes.count += 1;
      flush(...args);
    };
  return {
    ...actual,
    fsyncSync: flushed(actual.fsyncSync),
    fdatasyncSync: flushed(actual.fdatasyncSync),
  };
});

vi.mock("../src/sdk/files.ts", async (original) => {
  const actual = await original<typeof import("../src/sdk/files.ts")>();
  return {
    ...actual,
    writeWhole: (
      file: string,
      text: string | Iterable<string> | Uint8Array,
      options?: Parameters<typeof actual.writeWhole>[2],
    ) => {
      syncCalls.push({ kind: "writeWhole", file, options });
      return actual.writeWhole(file, text, options);
    },
    syncFolder: (folder: string, ...rest: [Parameters<typeof actual.syncFolder>[1]?]) => {
      syncCalls.push({ kind: "syncFolder", file: folder });
      return actual.syncFolder(folder, ...rest);
    },
  };
});

import { processRecords } from "../src/home/processes.ts";
import { attachmentsOn } from "./attachments-on.ts";

beforeEach(() => {
  syncCalls.length = 0;
  flushes.count = 0;
});

test("recording a process as it starts, and dropping it, waits for no flush of the disk", async () => {
  const home = await tempFolder("ledger-sync");
  const file = join(home, "processes.json");
  const ledger = processRecords(home);
  const first = { pid: 99_999, started: "boot:1", ends: "group" } as const;
  const second = { pid: 99_998, started: "boot:1", ends: "session" } as const;
  ledger.add(first);
  ledger.add(second);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([first, second]);
  ledger.remove(first.pid);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([second]);
  await processRecords(home).reap();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  expect(flushes.count).toBe(0);
});

test("a processes.json a power cut damaged is read as none, while one of another format refuses", async () => {
  const home = await tempFolder("ledger-damaged");
  const file = join(home, "processes.json");
  const written = processRecords(home);
  written.add({ pid: 99_997, started: "boot:2", ends: "group" });
  written.add({ pid: 99_996, started: "boot:2", ends: "process" });
  const whole = await readFile(file, "utf8");
  // Cut short anywhere before its end, with nothing or zeros in the rest's place.
  const damaged = Array.from({ length: whole.length - 1 }, (_, kept) => [
    whole.slice(0, kept),
    whole.slice(0, kept).padEnd(whole.length, "\0"),
  ]).flat();
  for (const text of [...damaged, whole.slice(20).padStart(whole.length, "\0")]) {
    await writeFile(file, text);
    expect(await processRecords(home).reap(), JSON.stringify(text)).toEqual([]);
  }
  const next = { pid: 99_995, started: "boot:3", ends: "group" } as const;
  processRecords(home).add(next);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([next]);

  for (const other of ["{}", "[{}]", '[{"pid":1,"started":"boot:2","ends":"group"}]']) {
    await writeFile(file, other);
    expect(() => processRecords(home)).toThrow(
      expect.objectContaining({ code: "HOME_FILE_UNREADABLE" }),
    );
    expect(await readFile(file, "utf8")).toBe(other);
  }
});

test("attached file bytes and .record.json are both flushed durably before folder sync, payload before record", async () => {
  const home = await tempFolder("attachment-sync");
  const store = attachmentsOn(home);
  const bytes = new TextEncoder().encode("hello attachment");
  const result = await store.attach("note.txt", bytes);
  if (!result.ok) throw new Error("not attached");

  const payloadIndex = syncCalls.findIndex(
    (call) => call.kind === "writeWhole" && basename(call.file) === "note.txt",
  );
  const recordIndex = syncCalls.findIndex(
    (call) => call.kind === "writeWhole" && basename(call.file) === ".record.json",
  );
  const folderIndex = syncCalls.findIndex(
    (call) =>
      call.kind === "syncFolder" &&
      call.file === join(home, "agent", "attachments", "pending", result.attachment.id),
  );
  expect(payloadIndex).toBeGreaterThanOrEqual(0);
  expect(recordIndex).toBeGreaterThan(payloadIndex);
  expect(folderIndex).toBeGreaterThan(recordIndex);
  expect(syncCalls[payloadIndex]).toMatchObject({
    kind: "writeWhole",
    options: { mode: 0o600, sync: true },
  });
  expect(syncCalls[recordIndex]).toMatchObject({
    kind: "writeWhole",
    options: { mode: 0o600, sync: true },
  });

  await store.commit([result.attachment]);
  expect(
    syncCalls.some(
      (call) => call.kind === "syncFolder" && call.file === join(home, "agent", "attachments"),
    ),
  ).toBe(true);

  const onDisk = await readFile(
    join(home, "agent", "attachments", result.attachment.id, ".record.json"),
    "utf8",
  );
  expect(onDisk).toBe(JSON.stringify(result.attachment));
  expect(Object.keys(JSON.parse(onDisk))).toEqual(["id", "name", "kind", "type", "size"]);
  // After restart, byte-for-byte commit check still accepts it.
  await attachmentsOn(home).commit([result.attachment]);
  // Verify Effect import isn't unused (keep helper clean).
  await Effect.runPromise(Effect.void);
});

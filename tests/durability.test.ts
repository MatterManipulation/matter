import { readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import * as Effect from "effect/Effect";
import { beforeEach, expect, test, vi } from "vitest";
import { tempFolder } from "./temp-folder.ts";

const syncCalls: {
  kind: "writeWholeSync" | "writeWhole" | "syncFolder";
  file: string;
  options?: unknown;
}[] = [];

vi.mock("../src/sdk/files.ts", async (original) => {
  const actual = await original<typeof import("../src/sdk/files.ts")>();
  return {
    ...actual,
    writeWholeSync: (
      file: string,
      text: string | Uint8Array,
      options?: Parameters<typeof actual.writeWholeSync>[2],
    ) => {
      syncCalls.push({ kind: "writeWholeSync", file, options });
      return actual.writeWholeSync(file, text, options);
    },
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
});

test("processes.json flushes only the temp file on add (no folder flush), and skips flushing on remove and reap", async () => {
  const home = await tempFolder("ledger-sync");
  const ledger = processRecords(home);
  ledger.add({ pid: 99_999, started: "boot:1", ends: "group" });
  expect(syncCalls).toEqual([
    {
      kind: "writeWholeSync",
      file: join(home, "processes.json"),
      options: { mode: 0o600, sync: true, syncFolder: false },
    },
  ]);

  syncCalls.length = 0;
  ledger.remove(99_999);
  expect(syncCalls).toEqual([
    {
      kind: "writeWholeSync",
      file: join(home, "processes.json"),
      options: { mode: 0o600, sync: false, syncFolder: false },
    },
  ]);

  // A dead entry reaped on the next start also clears without flushing.
  ledger.add({ pid: 99_998, started: "boot:old", ends: "group" });
  const next = processRecords(home);
  syncCalls.length = 0;
  await next.reap();
  expect(syncCalls).toEqual([
    {
      kind: "writeWholeSync",
      file: join(home, "processes.json"),
      options: { mode: 0o600, sync: false, syncFolder: false },
    },
  ]);
});

test("a zero-length processes.json is read as empty while a non-empty unreadable one refuses", async () => {
  const home = await tempFolder("ledger-empty");
  const file = join(home, "processes.json");
  await writeFile(file, "");
  const ledger = processRecords(home);
  expect(await ledger.reap()).toEqual([]);
  ledger.add({ pid: 99_997, started: "boot:2", ends: "group" });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([
    { pid: 99_997, started: "boot:2", ends: "group" },
  ]);

  for (const invalid of [" ", "\n", "{corrupt", "[{}]"]) {
    await writeFile(file, invalid);
    expect(() => processRecords(home)).toThrow(/HOME_FILE_UNREADABLE|can't be read/);
    let caught: unknown;
    try {
      processRecords(home);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "HOME_FILE_UNREADABLE" });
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

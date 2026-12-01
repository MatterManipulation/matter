import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { runQuark } from "@matter/testing";
import * as Effect from "effect/Effect";
import { Notes } from "../src/service.js";

const folder = join(import.meta.dirname, "..");
/** Files as earlier releases of the quark saved them. */
const version1 = '{"version":1,"data":{"notes":["Buy milk"]}}';
const version2 = '{"version":2,"data":{"notes":[{"text":"Call","at":"2026-01-01T00:00:00Z"}]}}';
const read = (dir: string, file: string) => Effect.promise(() => readFile(join(dir, file), "utf8"));
/** A file as JSON, for a fixture that is plain data. */
const parsed = (text: string) => JSON.parse(text) as unknown;

it.effect("a file of version 1 steps to 2, then to 3, and a copy is kept", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder, data: { "notes.json": version1 } });
    expect(yield* quark.agent.call(Notes.notes)).toEqual([
      { text: "Buy milk", at: null, pinned: false },
    ]);
    expect(parsed(yield* read(quark.dataDir, "notes.json"))).toEqual({
      version: 3,
      data: { notes: [{ text: "Buy milk", at: null, pinned: false }] },
    });
    expect(yield* read(quark.dataDir, "notes.json.v1.bak")).toBe(version1);
  }),
);

it.effect("a file of version 2 steps to 3, keeping when each note was added", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({ folder, data: { "notes.json": version2 } });
    expect(yield* quark.agent.call(Notes.notes)).toEqual([
      { text: "Call", at: "2026-01-01T00:00:00Z", pinned: false },
    ]);
    expect(yield* read(quark.dataDir, "notes.json.v2.bak")).toBe(version2);
  }),
);

it.effect("a migration that fails leaves the file as it was, and the quark doesn't start", () =>
  Effect.gen(function* () {
    // A key version 2 never had: refused, never dropped.
    const unlike = '{"version":2,"data":{"notes":[{"text":"Call","at":null,"pinned":true}]}}';
    const quark = yield* runQuark({ folder, data: { "notes.json": unlike } });
    const failed = yield* Effect.flip(quark.agent.call(Notes.notes));
    // Its start's own failure, whose words say the data is untouched and where the copy is.
    expect(failed).toMatchObject({
      code: "QUARK_NOT_RUNNING",
      detail: { cause: "STATE_MIGRATION_FAILED" },
    });
    expect(yield* read(quark.dataDir, "notes.json")).toBe(unlike);
    expect(yield* read(quark.dataDir, "notes.json.v2.bak")).toBe(unlike);
  }),
);

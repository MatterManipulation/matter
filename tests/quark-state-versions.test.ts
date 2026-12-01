// A stored state's file is `{ "version": n, "data": ... }`: what each
// version a file can hold does as the state opens it.

import { chmodSync, writeFileSync } from "node:fs";
import { chmod, link, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { quarkState } from "../src/quark-host/quark-state.ts";
import { defineService } from "../src/sdk/service.ts";
import { tempFolder } from "./temp-folder.ts";

const Notes = defineService("notes", {
  // Version 2's shape: version 1 kept each note as a bare string.
  state: Schema.Struct({ notes: Schema.Array(Schema.Struct({ text: Schema.String })) }),
  count: Schema.Int,
  picked: Schema.NullOr(Schema.String),
  pair: Schema.Struct({ version: Schema.Int, data: Schema.String }),
});

const fromStrings = (data: unknown) => ({
  notes: (data as { notes: string[] }).notes.map((text) => ({ text })),
});

const read = (path: string) => Effect.promise(() => readFile(path, "utf8"));
const write = (path: string, text: string) => Effect.promise(() => writeFile(path, text));
const names = (dir: string) => Effect.promise(async () => (await readdir(dir)).sort());

it.live("a missing file starts as the initial value, saved at the state's version", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-new"));
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 3,
      migrate: fromStrings,
    });
    expect(yield* state.get).toEqual({ notes: [] });
    expect(JSON.parse(yield* read(join(dir, "notes.json")))).toEqual({
      version: 3,
      data: { notes: [] },
    });
    yield* state.change((draft) => {
      draft.notes.push({ text: "kept" });
    });
    expect(JSON.parse(yield* read(join(dir, "notes.json")))).toEqual({
      version: 3,
      data: { notes: [{ text: "kept" }] },
    });
  }),
);

it.live("a state that names no version is at version 1", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-default"));
    yield* quarkState(dir).stored(Notes.state, { file: "notes.json", initial: { notes: [] } });
    expect(JSON.parse(yield* read(join(dir, "notes.json")))).toEqual({
      version: 1,
      data: { notes: [] },
    });
  }),
);

it.live("a file at the state's version is decoded strictly, and migrate doesn't run", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-equal"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 2, data: { notes: [{ text: "a" }] } });
    yield* write(path, text);
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 2,
      migrate: () => {
        throw new Error("not this time");
      },
    });
    expect(yield* state.get).toEqual({ notes: [{ text: "a" }] });
    expect(yield* read(path)).toBe(text);
    expect(yield* names(dir)).toEqual(["notes.json"]);
    // A key the schema doesn't have is refused, the file as it was.
    const extra = JSON.stringify({ version: 1, data: { notes: [], extra: true } });
    yield* write(join(dir, "other.json"), extra);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, { file: "other.json", initial: { notes: [] } }),
    );
    expect(failed._tag).toBe("STATE_UNREADABLE");
    expect(yield* read(join(dir, "other.json"))).toBe(extra);
  }),
);

it.live("a file from a newer version is refused, untouched and with no copy", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-newer"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 3, data: { notes: [] } });
    yield* write(path, text);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: fromStrings,
      }),
    );
    expect(failed._tag).toBe("STATE_UNREADABLE");
    // Which versions, for the words the person reads.
    expect(failed).toMatchObject({ file: "notes.json", newer: { saved: 3, reads: 2 } });
    expect(yield* read(path)).toBe(text);
    expect(yield* names(dir)).toEqual(["notes.json"]);
  }),
);

it.live("a file from an older version is copied whole, migrated, and saved at this one", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-older"));
    const path = join(dir, "notes.json");
    // Spaced as no writer of Matter's spaces it: the copy is the file's own bytes.
    const text = '{ "version": 1, "data": { "notes": ["a", "b"] } }\n';
    yield* write(path, text);
    const asked: unknown[] = [];
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 2,
      migrate: (data, from) => {
        asked.push([data, from]);
        return fromStrings(data);
      },
    });
    expect(asked).toEqual([[{ notes: ["a", "b"] }, 1]]);
    expect(yield* state.get).toEqual({ notes: [{ text: "a" }, { text: "b" }] });
    expect(JSON.parse(yield* read(path))).toEqual({
      version: 2,
      data: { notes: [{ text: "a" }, { text: "b" }] },
    });
    expect(yield* read(join(dir, "notes.json.v1.bak"))).toBe(text);
    expect(yield* names(dir)).toEqual(["notes.json", "notes.json.v1.bak"]);
  }),
);

it.live("a migration that throws fails the start, the file untouched and the copy kept", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-throws"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
    yield* write(path, text);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: () => {
          throw new Error("can't read version 1");
        },
      }),
    );
    expect(failed._tag).toBe("STATE_MIGRATION_FAILED");
    expect(failed).toMatchObject({ file: "notes.json", copy: join(dir, "notes.json.v1.bak") });
    expect(yield* read(path)).toBe(text);
    expect(yield* read(join(dir, "notes.json.v1.bak"))).toBe(text);
  }),
);

it.live("a migration whose result the schema refuses fails the start, the file untouched", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-refused"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
    yield* write(path, text);
    for (const wrong of [{ notes: ["a"] }, { notes: [{ text: "a" }], extra: 1 }]) {
      const failed = yield* Effect.flip(
        quarkState(dir).stored(Notes.state, {
          file: "notes.json",
          initial: { notes: [] },
          version: 2,
          migrate: () => wrong as never,
        }),
      );
      expect(failed._tag).toBe("STATE_MIGRATION_FAILED");
      expect(yield* read(path)).toBe(text);
    }
  }),
);

it.live("a copy that can't be made fails the start before migrate runs, the file untouched", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-no-copy"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
    yield* write(path, text);
    // A folder at the copy's name: neither read as a copy nor replaced.
    yield* Effect.promise(() => mkdir(join(dir, "notes.json.v1.bak")));
    let ran = false;
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: (data) => {
          ran = true;
          return fromStrings(data);
        },
      }),
    );
    expect(failed._tag).toBe("STATE_MIGRATION_FAILED");
    expect(failed).not.toHaveProperty("copy");
    expect(ran).toBe(false);
    expect(yield* read(path)).toBe(text);
  }),
);

it.live("a file with no envelope is refused untouched, whatever it holds", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-bare"));
    for (const text of [
      JSON.stringify({ notes: [] }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 0, data: { notes: [] } }),
      JSON.stringify({ version: 1.5, data: { notes: [] } }),
      JSON.stringify({ version: 1, data: { notes: [] }, at: "now" }),
      "[]",
      "null",
    ]) {
      const path = join(dir, "notes.json");
      yield* write(path, text);
      const failed = yield* Effect.flip(
        quarkState(dir).stored(Notes.state, {
          file: "notes.json",
          initial: { notes: [] },
          version: 2,
          migrate: fromStrings,
        }),
      );
      expect([text, failed._tag]).toEqual([text, "STATE_UNREADABLE"]);
      expect(yield* read(path)).toBe(text);
      expect(yield* names(dir)).toEqual(["notes.json"]);
    }
  }),
);

it.live("a number and a null are kept in the envelope, and read back from it", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-roots"));
    yield* Effect.scoped(
      Effect.gen(function* () {
        const count = yield* quarkState(dir).stored(Notes.count, {
          file: "count.json",
          initial: 0,
        });
        expect(JSON.parse(yield* read(join(dir, "count.json")))).toEqual({ version: 1, data: 0 });
        yield* count.set(4);
        yield* quarkState(dir).stored(Notes.picked, {
          file: "picked.json",
          initial: null,
        });
        expect(JSON.parse(yield* read(join(dir, "picked.json")))).toEqual({
          version: 1,
          data: null,
        });
      }),
    );
    expect(JSON.parse(yield* read(join(dir, "count.json")))).toEqual({ version: 1, data: 4 });
    const count = yield* quarkState(dir).stored(Notes.count, { file: "count.json", initial: 0 });
    expect(yield* count.get).toBe(4);
    const picked = yield* quarkState(dir).stored(Notes.picked, {
      file: "picked.json",
      initial: "unused",
    });
    expect(yield* picked.get).toBeNull();
    // A null migrated from an older version is a value like any other.
    yield* write(join(dir, "older.json"), JSON.stringify({ version: 1, data: "a" }));
    const older = yield* quarkState(dir).stored(Notes.picked, {
      file: "older.json",
      initial: "unused",
      version: 2,
      migrate: () => null,
    });
    expect(yield* older.get).toBeNull();
    expect(JSON.parse(yield* read(join(dir, "older.json")))).toEqual({ version: 2, data: null });
  }),
);

it.live(
  "a version above 1 with no migrate, or one that isn't a whole number, is the quark's bug",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("state-version-bug"));
      for (const options of [
        { version: 2 },
        { version: 0 },
        { version: 1.5, migrate: fromStrings },
      ]) {
        const exit = yield* Effect.exit(
          quarkState(dir).stored(Notes.state, {
            file: "notes.json",
            initial: { notes: [] },
            ...(options as { version: 2; migrate: typeof fromStrings }),
          }),
        );
        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      }
      expect(yield* names(dir)).toEqual([]);
    }),
);

const unix = process.platform !== "win32" && process.getuid?.() !== 0;

it.live("a newer file's words name it and both versions, say it's untouched and to update", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-words"));
    yield* write(join(dir, "notes.json"), JSON.stringify({ version: 4, data: { notes: [] } }));
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: fromStrings,
      }),
    );
    expect(failed.message).toContain("notes.json");
    expect(failed.message).toContain("version 4");
    expect(failed.message).toContain("version 2");
    expect(failed.message).toContain("untouched");
    expect(failed.guidance).toContain("Update the quark");
    // Every other refusal says the file is untouched too.
    yield* write(join(dir, "other.json"), "not json");
    const other = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, { file: "other.json", initial: { notes: [] } }),
    );
    expect(other.message).toContain("other.json");
    expect(other.message).toContain("untouched");
  }),
);

it.live("a file two versions behind is migrated once, from where it was, to this version", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-jump"));
    const path = join(dir, "notes.json");
    yield* write(path, JSON.stringify({ version: 1, data: { notes: ["a"] } }));
    const asked: number[] = [];
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 3,
      migrate: (data, from) => {
        asked.push(from);
        return fromStrings(data);
      },
    });
    expect(asked).toEqual([1]);
    expect(yield* state.get).toEqual({ notes: [{ text: "a" }] });
    expect(JSON.parse(yield* read(path))).toMatchObject({ version: 3 });
    expect(yield* names(dir)).toEqual(["notes.json", "notes.json.v1.bak"]);
  }),
);

it.live("a write after a migration saves at this version", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-after"));
    const path = join(dir, "notes.json");
    yield* write(path, JSON.stringify({ version: 1, data: { notes: ["a"] } }));
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 2,
      migrate: fromStrings,
    });
    yield* state.change((draft) => {
      draft.notes.push({ text: "b" });
    });
    expect(JSON.parse(yield* read(path))).toEqual({
      version: 2,
      data: { notes: [{ text: "a" }, { text: "b" }] },
    });
    // The copy keeps version 1 as it was.
    expect(JSON.parse(yield* read(join(dir, "notes.json.v1.bak")))).toEqual({
      version: 1,
      data: { notes: ["a"] },
    });
  }),
);

it.live.skipIf(!unix)("a final save that fails leaves the file as it was and names the copy", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-save"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
    yield* write(path, text);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        // Once the copy is made, the folder takes no new file: the save fails.
        migrate: (data) => {
          chmodSync(dir, 0o500);
          return fromStrings(data);
        },
      }),
    ).pipe(Effect.ensuring(Effect.promise(() => chmod(dir, 0o700))));
    expect(failed).toMatchObject({
      _tag: "STATE_MIGRATION_FAILED",
      copy: join(dir, "notes.json.v1.bak"),
    });
    expect(yield* read(path)).toBe(text);
    expect(yield* names(dir)).toEqual(["notes.json", "notes.json.v1.bak"]);
  }),
);

it.live("a final save is refused where another writer changed the file meanwhile", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-over"));
    const path = join(dir, "notes.json");
    yield* write(path, JSON.stringify({ version: 1, data: { notes: ["a"] } }));
    // Another process migrated it and wrote to it while this one's migrate ran.
    const theirs = JSON.stringify({ version: 2, data: { notes: [{ text: "theirs" }] } });
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: (data) => {
          writeFileSync(path, theirs);
          return fromStrings(data);
        },
      }),
    );
    expect(failed._tag).toBe("STATE_MIGRATION_FAILED");
    expect(yield* read(path)).toBe(theirs);
  }),
);

it.live("a value whose own keys are version and data is kept inside the envelope", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-lookalike"));
    const path = join(dir, "pair.json");
    yield* Effect.scoped(
      Effect.gen(function* () {
        const pair = yield* quarkState(dir).stored(Notes.pair, {
          file: "pair.json",
          initial: { version: 9, data: "x" },
        });
        expect(yield* pair.get).toEqual({ version: 9, data: "x" });
      }),
    );
    expect(JSON.parse(yield* read(path))).toEqual({ version: 1, data: { version: 9, data: "x" } });
    const again = yield* quarkState(dir).stored(Notes.pair, {
      file: "pair.json",
      initial: { version: 0, data: "unused" },
    });
    expect(yield* again.get).toEqual({ version: 9, data: "x" });
    // The value written bare reads as an envelope from version 9: refused, untouched.
    const bare = JSON.stringify({ version: 9, data: "x" });
    yield* write(join(dir, "bare.json"), bare);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.pair, { file: "bare.json", initial: { version: 0, data: "" } }),
    );
    expect(failed).toMatchObject({ _tag: "STATE_UNREADABLE", newer: { saved: 9, reads: 1 } });
    expect(yield* read(join(dir, "bare.json"))).toBe(bare);
  }),
);

it.live("a copy already there with the same bytes is used again, and no other is made", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-reuse"));
    const path = join(dir, "notes.json");
    const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
    yield* write(path, text);
    const open = (migrate: (data: unknown) => { notes: { text: string }[] }) =>
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate,
      });
    const first = yield* Effect.flip(
      open(() => {
        throw new Error("not yet");
      }),
    );
    expect(first).toMatchObject({ copy: join(dir, "notes.json.v1.bak") });
    // A second name for the copy, outside the data folder, holds its inode, so
    // a copy written again can't take that inode's number.
    const witness = join(yield* Effect.promise(() => tempFolder("state-version-witness")), "copy");
    yield* Effect.promise(() => link(join(dir, "notes.json.v1.bak"), witness));
    const state = yield* open(fromStrings);
    // The same file, never written again.
    const [now, held] = yield* Effect.promise(() =>
      Promise.all([stat(join(dir, "notes.json.v1.bak")), stat(witness)]),
    );
    expect(now.ino).toBe(held.ino);
    expect(yield* state.get).toEqual({ notes: [{ text: "a" }] });
    expect(yield* names(dir)).toEqual(["notes.json", "notes.json.v1.bak"]);
    expect(yield* read(join(dir, "notes.json.v1.bak"))).toBe(text);
  }),
);

it.live("a copy already there with other bytes is kept, and the new copy goes beside it", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-beside"));
    const path = join(dir, "notes.json");
    // A first migration failed and left its copy; then the file was repaired by hand.
    const earlier = JSON.stringify({ version: 1, data: { notes: [7] } });
    const later = JSON.stringify({ version: 1, data: { notes: ["repaired"] } });
    yield* write(join(dir, "notes.json.v1.bak"), earlier);
    yield* write(path, later);
    const failed = yield* Effect.flip(
      quarkState(dir).stored(Notes.state, {
        file: "notes.json",
        initial: { notes: [] },
        version: 2,
        migrate: () => {
          throw new Error("not yet");
        },
      }),
    );
    // Its words name the copy it used.
    expect(failed).toMatchObject({ copy: join(dir, "notes.json.v1.2.bak") });
    expect(failed.message).toContain("notes.json.v1.2.bak");
    expect(yield* read(join(dir, "notes.json.v1.bak"))).toBe(earlier);
    expect(yield* read(join(dir, "notes.json.v1.2.bak"))).toBe(later);
    // A third set of bytes goes beside both.
    const third = JSON.stringify({ version: 1, data: { notes: ["third"] } });
    yield* write(path, third);
    yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [] },
      version: 2,
      migrate: fromStrings,
    });
    expect(yield* read(join(dir, "notes.json.v1.3.bak"))).toBe(third);
    expect(yield* names(dir)).toEqual([
      "notes.json",
      "notes.json.v1.2.bak",
      "notes.json.v1.3.bak",
      "notes.json.v1.bak",
    ]);
    if (unix)
      expect(
        (yield* Effect.promise(() => stat(join(dir, "notes.json.v1.3.bak")))).mode & 0o777,
      ).toBe(0o600);
  }),
);

it.live("a file that isn't UTF-8 is refused untouched, never repaired", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-utf8"));
    const path = join(dir, "notes.json");
    for (const bytes of [
      // A lone 0xff inside a string, which a lenient read turns into U+FFFD.
      Buffer.concat([
        Buffer.from('{"version":2,"data":{"notes":[{"text":"'),
        Buffer.from([0xff]),
        Buffer.from('"}]}}'),
      ]),
      // An older file, on its way to a migration.
      Buffer.concat([
        Buffer.from('{"version":1,"data":{"notes":["'),
        Buffer.from([0xc3]),
        Buffer.from('"]}}'),
      ]),
      // A byte-order mark, which JSON doesn't have.
      Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from('{"version":2,"data":{"notes":[]}}'),
      ]),
    ]) {
      yield* Effect.promise(() => writeFile(path, bytes));
      const failed = yield* Effect.flip(
        quarkState(dir).stored(Notes.state, {
          file: "notes.json",
          initial: { notes: [] },
          version: 2,
          migrate: fromStrings,
        }),
      );
      expect(failed._tag).toBe("STATE_UNREADABLE");
      expect((yield* Effect.promise(() => readFile(path))).equals(bytes)).toBe(true);
      expect(yield* names(dir)).toEqual(["notes.json"]);
    }
  }),
);

it.live("a state's file named as a copy is refused before anything is read", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-copy-name"));
    for (const file of ["notes.json.v1.bak", "notes.json.v2.3.bak"]) {
      const failed = yield* Effect.flip(
        quarkState(dir).stored(Notes.state, { file: file as "notes.json", initial: { notes: [] } }),
      );
      expect(failed._tag).toBe("STATE_UNREADABLE");
    }
    expect(yield* names(dir)).toEqual([]);
  }),
);

it.live.skipIf(!unix)(
  "a folder sync that fails after the migrated file replaced the old says so, naming the copy",
  () =>
    Effect.gen(function* () {
      const dir = yield* Effect.promise(() => tempFolder("state-version-unsynced"));
      const path = join(dir, "notes.json");
      const text = JSON.stringify({ version: 1, data: { notes: ["a"] } });
      yield* write(path, text);
      const failed = yield* Effect.flip(
        quarkState(dir).stored(Notes.state, {
          file: "notes.json",
          initial: { notes: [] },
          version: 2,
          // Once the copy is made, the folder can be written and searched but
          // not opened to read: its rename works, its sync doesn't.
          migrate: (data) => {
            chmodSync(dir, 0o300);
            return fromStrings(data);
          },
        }),
      ).pipe(Effect.ensuring(Effect.promise(() => chmod(dir, 0o700))));
      const copy = join(dir, "notes.json.v1.bak");
      expect(failed).toMatchObject({ _tag: "STATE_MIGRATION_FAILED", copy, replaced: true });
      expect(failed.message).toContain("couldn't confirm the update");
      expect(failed.message).toContain(copy);
      expect(failed.message).not.toContain("untouched");
      // The file is the migrated one; the copy holds it from before.
      expect(JSON.parse(yield* read(path))).toEqual({
        version: 2,
        data: { notes: [{ text: "a" }] },
      });
      expect(yield* read(copy)).toBe(text);
    }),
);

it.live("a change or a set that changes nothing writes nothing", () =>
  Effect.gen(function* () {
    const dir = yield* Effect.promise(() => tempFolder("state-version-no-change"));
    const path = join(dir, "notes.json");
    const state = yield* quarkState(dir).stored(Notes.state, {
      file: "notes.json",
      initial: { notes: [{ text: "a" }] },
    });
    // A second name holds the file's inode, so a file written again can't take its number.
    const witness = join(yield* Effect.promise(() => tempFolder("state-version-held")), "file");
    yield* Effect.promise(() => link(path, witness));
    yield* state.change((draft) => {
      draft.notes.length = 1;
    });
    yield* state.set({ notes: [{ text: "a" }] });
    const [now, held] = yield* Effect.promise(() => Promise.all([stat(path), stat(witness)]));
    expect(now.ino).toBe(held.ino);
    // A change that changes something is saved as before.
    yield* state.change((draft) => {
      draft.notes.push({ text: "b" });
    });
    expect((yield* Effect.promise(() => stat(path))).ino).not.toBe(held.ino);
  }),
);

import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, test } from "vitest";
import { makeFile, writeText } from "../src/home/file.ts";
import { stampHome } from "../src/home/home-format.ts";
import {
  fileCause,
  syncFolder,
  syncFolderSync,
  writeWhole,
  writeWholeSync,
} from "../src/sdk/files.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "write-whole-"));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

test("a write over what was read keeps what another program wrote since", async () => {
  const file = join(folder, "notes.md");
  await Effect.runPromise(
    writeWhole(file, "one", { over: null }).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  await Effect.runPromise(
    writeWhole(file, "two", { over: "one" }).pipe(
      Effect.catch((failure) => Effect.die(fileCause(failure))),
    ),
  );
  expect(await readFile(file, "utf8")).toBe("two");
  expect(await readdir(folder)).toEqual(["notes.md"]);

  await writeFile(file, "by hand");
  await expect(
    Effect.runPromise(
      writeWhole(file, "three", { over: "two" }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    ),
  ).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  await expect(
    Effect.runPromise(
      writeWhole(file, "new", { over: null }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    ),
  ).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  expect(await readFile(file, "utf8")).toBe("by hand");

  // An `over` left undefined, as a missing file read as undefined gives, checks too.
  await expect(
    Effect.runPromise(
      writeWhole(file, "unread", { over: undefined }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    ),
  ).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });

  await rm(file);
  await expect(
    Effect.runPromise(
      writeWhole(file, "back", { over: "by hand" }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    ),
  ).rejects.toMatchObject({
    code: "FILE_CHANGED",
  });
  await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

// Windows keeps no mode bits for a file.
test.skipIf(process.platform === "win32")(
  "a file written over keeps its mode, and a new one is the person's alone",
  async () => {
    const script = join(folder, "run.sh");
    await writeFile(script, "echo one\n");
    await chmod(script, 0o755);
    await Effect.runPromise(
      writeWhole(script, "echo two\n", { over: "echo one\n" }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    );
    expect((await stat(script)).mode & 0o777).toBe(0o755);

    const fresh = join(folder, "new.md");
    await Effect.runPromise(
      writeWhole(fresh, "new").pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    expect((await stat(fresh)).mode & 0o777).toBe(0o600);

    // A file that holds secrets is made the person's alone, whatever it was.
    await Effect.runPromise(
      writeWhole(script, "echo three\n", { mode: 0o600 }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    );
    expect((await stat(script)).mode & 0o777).toBe(0o600);

    // Synced writes keep the requested mode too, with no temporary copy left behind.
    await Effect.runPromise(
      writeWhole(script, "echo four\n", { mode: 0o755, sync: true }).pipe(
        Effect.catch((failure) => Effect.die(fileCause(failure))),
      ),
    );
    expect((await stat(script)).mode & 0o777).toBe(0o755);
    expect(await readFile(script, "utf8")).toBe("echo four\n");
    expect((await readdir(folder)).sort()).toEqual(["new.md", "run.sh"]);
  },
);

test("writeWholeSync writes durably, preserves mode, and removes its temporary file on rename failure", async () => {
  const file = join(folder, "ledger.json");
  writeWholeSync(file, "[]\n", { mode: 0o600, sync: true });
  expect(await readFile(file, "utf8")).toBe("[]\n");
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(await readdir(folder)).toEqual(["ledger.json"]);

  // Replacing a non-empty directory fails rename and leaves no hidden temp file behind.
  const blocked = join(folder, "blocked");
  await mkdir(join(blocked, "inside"), { recursive: true });
  expect(() => writeWholeSync(blocked, "x\n", { mode: 0o600, sync: true })).toThrow();
  expect((await readdir(folder)).sort()).toEqual(["blocked", "ledger.json"]);
});

test.skipIf(process.platform === "win32").each(["EINVAL", "ENOTSUP", "EOPNOTSUPP"])(
  "syncFolder and syncFolderSync pass over a file system that cannot flush a folder (%s)",
  async (code) => {
    const unsupported = () => Object.assign(new Error(code), { code });
    await expect(
      Effect.runPromise(syncFolder(folder, () => Promise.reject(unsupported()))),
    ).resolves.toBeUndefined();
    expect(() =>
      syncFolderSync(folder, () => {
        throw unsupported();
      }),
    ).not.toThrow();
  },
);

test.skipIf(process.platform === "win32")(
  "syncFolder and syncFolderSync propagate real I/O errors",
  async () => {
    const io = () => Object.assign(new Error("EIO: disk error"), { code: "EIO" });
    await expect(
      Effect.runPromise(
        syncFolder(folder, () => Promise.reject(io())).pipe(
          Effect.catch((failure) => Effect.die(fileCause(failure))),
        ),
      ),
    ).rejects.toThrow(/EIO/);
    expect(() =>
      syncFolderSync(folder, () => {
        throw io();
      }),
    ).toThrow(/EIO/);
  },
);

test("home writers writeText, makeFile and stampHome leave clean private files with no leftovers", async () => {
  const home = join(folder, "home");
  stampHome(home, 7);
  expect(await readFile(join(home, "home.json"), "utf8")).toBe('{\n  "format": 7\n}\n');
  await Effect.runPromise(writeText(join(home, "record.json"), '{"ok":true}\n'));
  expect(await readFile(join(home, "record.json"), "utf8")).toBe('{"ok":true}\n');
  const received = join(home, "received.bin");
  await Effect.runPromise(makeFile(received, new Uint8Array([1, 2, 3])));
  expect(new Uint8Array(await readFile(received))).toEqual(new Uint8Array([1, 2, 3]));
  // makeFile refuses to replace an existing file.
  await expect(Effect.runPromise(makeFile(received, new Uint8Array([4])))).rejects.toMatchObject({
    code: "HOME_FILE_WRITE_FAILED",
  });
  expect(new Uint8Array(await readFile(received))).toEqual(new Uint8Array([1, 2, 3]));
  if (process.platform !== "win32") {
    expect((await stat(join(home, "home.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(home, "record.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(received)).mode & 0o777).toBe(0o600);
  }
  expect((await readdir(home)).sort()).toEqual(["home.json", "received.bin", "record.json"]);
});

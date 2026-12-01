import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, test } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { checked } from "../src/updates/disk.ts";
import { download } from "../src/updates/download.ts";
import { installerOf } from "../src/updates/installer.ts";
import { installerName, releaseUrl } from "../src/updates/site.ts";

/** What an earlier try left, removed to start again, as the app folder's removal does. */
const clearing = (file: string) =>
  Effect.sync(() => {
    rmSync(file, { force: true });
    return true;
  });

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "matter-updates-installer-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const SITE = "https://mattermanipulation.com";
const file = (bytes: Buffer) => ({
  size: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

test("app is read from the signed text, and none when it's absent or of another shape", () => {
  const app = {
    url: `${SITE}/updates/darwin-arm64/Matter-2026.11.08.10.dmg`,
    ...file(Buffer.from("x")),
  };
  expect(installerOf(JSON.stringify({ version: "2026.11.08.10", app }))).toEqual(app);
  expect(installerOf(JSON.stringify({ version: "2026.11.08.10" }))).toBeUndefined();
  expect(installerOf(JSON.stringify({ app: { ...app, size: "1" } }))).toBeUndefined();
  expect(
    installerOf(JSON.stringify({ app: { ...app, url: "file:///etc/passwd" } })),
  ).toBeUndefined();
});

test("a Mac's and a Windows PC's installer is at its platform's and version's path; Linux has none", () => {
  expect(installerName("2026.11.08.10", "darwin-arm64")).toBe("Matter-2026.11.08.10.dmg");
  expect(installerName("2026.11.08.10", "win32-x64")).toBe("Matter-2026.11.08.10.exe");
  expect(installerName("2026.11.08.10", "linux-arm64")).toBeUndefined();
  expect(releaseUrl(SITE, "darwin-arm64", "Matter-2026.11.08.10.dmg")).toBe(
    `${SITE}/updates/darwin-arm64/Matter-2026.11.08.10.dmg`,
  );
});

it.effect.skipIf(process.platform !== "linux")(
  "a download to a full disk fails as UPDATE_NO_SPACE, and what the window reads of it is unchanged",
  () =>
    Effect.gen(function* () {
      const bytes = Buffer.alloc(64 * 1024, 7);
      const failure = yield* download({
        url: "https://example.invalid/update",
        what: "Matter 2026.11.08.10",
        file: "/dev/full",
        size: bytes.length,
        get: () => Effect.succeed(new Response(bytes, { status: 200 })),
        progress: () => Effect.void,
        clear: clearing,
      }).pipe(Effect.flip);
      expect(failure.code).toBe("UPDATE_NO_SPACE");
      expect(failure.message).toBe("There isn't enough disk space for Matter's update");
      expect(Object.keys(failure.detail ?? {})).toEqual(["report"]);
    }),
);

it.effect(
  "a download refuses more bytes than the file's, and an answer that resumes elsewhere",
  () =>
    Effect.gen(function* () {
      const file = join(scratch, "update.partial");
      const more = yield* download({
        url: "https://example.invalid/update",
        what: "Matter 2026.11.08.10",
        file,
        size: 4,
        get: () => Effect.succeed(new Response(Buffer.alloc(8, 7), { status: 200 })),
        progress: () => Effect.void,
        clear: clearing,
      }).pipe(Effect.flip);
      expect(more.code).toBe("DOWNLOAD_SIZE_WRONG");
      expect(more.detail).toEqual({
        report: "the server sent more than Matter 2026.11.08.10's 4 bytes",
      });

      writeFileSync(file, "ab");
      const elsewhere = yield* download({
        url: "https://example.invalid/update",
        what: "Matter 2026.11.08.10",
        file,
        size: 4,
        get: () =>
          Effect.succeed(
            new Response("cd", { status: 206, headers: { "content-range": "bytes 0-1/4" } }),
          ),
        progress: () => Effect.void,
        clear: clearing,
      }).pipe(Effect.flip);
      expect(elsewhere.detail).toEqual({ report: "the server resumed at bytes 0-1/4, not 2" });
      expect(readFileSync(file, "utf8")).toBe("ab");
    }),
);

it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a download already whole asks nothing and writes nothing, even to a file it couldn't write",
  () =>
    Effect.gen(function* () {
      const file = join(scratch, "whole.partial");
      writeFileSync(file, "abcd");
      chmodSync(file, 0o400);
      const told: number[] = [];
      yield* download({
        url: "https://example.invalid/update",
        what: "Matter 2026.11.08.10",
        file,
        size: 4,
        get: () => Effect.die(new Error("a whole download asked the site")),
        progress: (received) => Effect.sync(() => told.push(received)),
        clear: clearing,
      });
      expect(told).toEqual([4]);
    }),
);

it.effect("a file's check that is interrupted stops reading the file", () =>
  Effect.gen(function* () {
    // A source that never ends, as a large installer being read at Quit.
    const source = new Readable({ read() {} });
    source.push(Buffer.from("some"));
    const seen: number[] = [];
    const reading = yield* Effect.forkScoped(
      checked(source, { update: (chunk) => seen.push(chunk.length), finish: () => {} }),
      { startImmediately: true },
    );
    yield* Fiber.interrupt(reading);
    expect(source.destroyed).toBe(true);
  }),
);

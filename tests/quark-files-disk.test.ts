import { createHash } from "node:crypto";
import { join, sep } from "node:path";
import { Writable } from "node:stream";
import * as Effect from "effect/Effect";
import { expect, test, vi } from "vitest";
import { QuarkTar, writtenOut } from "../src/installer/quark-files.ts";
import { tempFolder } from "./temp-folder.ts";

// A disk that fills while a quark's files are written out: every file the
// unpack writes into its `quark` folder fails as a full disk does.
vi.mock("node:fs", async (actual) => {
  const fs = await actual<typeof import("node:fs")>();
  return {
    ...fs,
    createWriteStream: (path: string, options: unknown) =>
      String(path).includes(`${sep}quark${sep}`)
        ? new Writable({
            write(_chunk, _encoding, done) {
              done(
                Object.assign(new Error("ENOSPC: no space left on device, write"), {
                  code: "ENOSPC",
                }),
              );
            },
          })
        : fs.createWriteStream(path, options as never),
  };
});

/** Git's ID of a tree holding one file, `a.txt`, of `text`. */
const treeOf = (text: string) => {
  const blob = createHash("sha1").update(`blob ${text.length}\0${text}`).digest();
  const body = Buffer.concat([Buffer.from("100644 a.txt\0"), blob]);
  return createHash("sha1").update(`tree ${body.length}\0`).update(body).digest("hex");
};

test("a full disk while a quark's files are written out is a coded failure, not a crash", async () => {
  const root = await tempFolder("full-disk");
  const files = join(root, "files.tar");
  const tar = await Effect.runPromise(QuarkTar.create(files));
  await Effect.runPromise(tar.add("a.txt", false, 5, [Buffer.from("hello")]));
  await Effect.runPromise(tar.close);
  const failed = await Effect.runPromise(
    Effect.scoped(writtenOut(files, treeOf("hello"), () => Effect.die(new Error("Not reached")))),
  ).catch((error: unknown) => error);
  expect(failed).toMatchObject({
    code: "QUARK_DISK_FULL",
    message: "The disk is full",
    detail: { report: expect.stringContaining("no space left") },
  });
});

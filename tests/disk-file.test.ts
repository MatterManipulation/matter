import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { diskFile } from "../src/server/disk-file.ts";
import { tempFolder } from "./temp-folder.ts";

test("the disk scheme answers 404, a whole 200, or the requested 206 bytes", async () => {
  const root = await tempFolder("disk-scheme");
  const file = join(root, "answer.txt");
  await writeFile(file, "0123456789");
  await mkdir(join(root, "folder"));
  // A file the person may not read is there, and can't be opened: Windows
  // has no such mode to set, and root reads everything.
  const unreadable = join(root, "unreadable.txt");
  await writeFile(unreadable, "0123456789");
  await chmod(unreadable, 0o000);
  const refused = process.platform === "win32" || process.getuid?.() === 0 ? [] : [unreadable];
  for (const path of [join(root, "missing"), join(root, "folder"), ...refused]) {
    const reply = await Effect.runPromise(diskFile(path, null, "app://matter"));
    expect(reply.status).toBe(404);
    expect(await reply.text()).toBe("");
  }
  for (const range of [null, "bytes=99-100", "bytes=0-1,4-5"]) {
    const reply = await Effect.runPromise(diskFile(file, range, "app://matter"));
    expect(reply.status).toBe(200);
    expect(await reply.text()).toBe("0123456789");
    expect(reply.headers.get("access-control-allow-origin")).toBe("app://matter");
    expect(reply.headers.get("referrer-policy")).toBe("no-referrer");
    expect(reply.headers.get("content-security-policy")).toContain("sandbox");
  }
  const part = await Effect.runPromise(diskFile(file, "bytes=2-4", "app://matter"));
  expect(part.status).toBe(206);
  expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
  expect(part.headers.get("content-length")).toBe("3");
  expect(part.headers.get("accept-ranges")).toBe("bytes");
  expect(await part.text()).toBe("234");
});

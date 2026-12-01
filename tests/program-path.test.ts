import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { programAt } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

const posix = process.platform !== "win32";

/** A project folder with an executable `tool` at `where` in it. */
async function project(where: string) {
  const folder = await tempFolder("program-path");
  await mkdir(join(folder, where), { recursive: true });
  const tool = join(folder, where, "tool");
  await writeFile(tool, "#!/bin/sh\n");
  await chmod(tool, 0o755);
  return { folder, tool };
}

// As spawn finds a program (libuv's execvpe), so a command that ran before runs still.
test.runIf(posix)(
  "a relative PATH entry is read from the command's own folder, not Matter's",
  async () => {
    const { folder, tool } = await project("node_modules/.bin");
    expect(programAt("tool", folder, { PATH: "./node_modules/.bin" })).toBe(tool);
    expect(programAt("tool", folder, { PATH: "node_modules/.bin" })).toBe(tool);
  },
);

test.runIf(posix)("an empty PATH entry is the command's own folder", async () => {
  const { folder, tool } = await project(".");
  expect(programAt("tool", folder, { PATH: "/nowhere::/also-nowhere" })).toBe(tool);
  expect(programAt("tool", folder, { PATH: "" })).toBe(tool);
});

test.runIf(posix)("without PATH, the system's default folders are searched", async () => {
  const { folder } = await project(".");
  expect(programAt("sh", folder, {})).toMatch(/^\/(usr\/)?bin\/sh$/);
  // Its own folder isn't one of them.
  expect(programAt("tool", folder, {})).toBeUndefined();
});

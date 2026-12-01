import { execFile } from "node:child_process";
import { cp, readFile, rename } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { TEST_KIT } from "../scripts/kit-paths.mjs";
import { prepareKitAt } from "./prepared-kit.ts";
import { tempFolder } from "./temp-folder.ts";

const execute = promisify(execFile);
async function run(
  file: string,
  args: string[],
  options?: import("node:child_process").ExecFileOptions,
) {
  try {
    return await execute(file, args, { ...options, encoding: "utf8" });
  } catch (error) {
    const failed = error as Error & { stdout?: string; stderr?: string };
    failed.message = [failed.message, failed.stdout, failed.stderr].filter(Boolean).join("\n");
    throw failed;
  }
}

// It installs a kit, then checks, builds and tests a quark, as tests/kit.test.ts does.
test("the conversation fixture checks, builds and renders from a relocated installed kit", async () => {
  const root = await tempFolder("conversation-kit");
  const home = join(root, "home");
  const packages = await prepareKitAt(home, TEST_KIT);
  const moved = join(root, "moved-home");
  await rename(home, moved);
  const folder = join(root, "conversation-ui");
  await cp(resolve("templates/quark-repository"), folder, { recursive: true });
  await cp(resolve("tests/fixtures/conversation-ui"), folder, { recursive: true });
  const cli = join(moved, relative(home, packages), "@matter/sdk/dist/matter-quark.mjs");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST")),
  );
  for (const command of ["check", "build", "test"]) {
    await run(process.execPath, [cli, command, folder], {
      env,
      maxBuffer: 1024 * 1024,
    });
  }
  const built = JSON.parse(await readFile(join(folder, "dist/quark.json"), "utf8"));
  expect(built).toMatchObject({ id: "conversation-ui", renderer: "matter/ui.js" });
});

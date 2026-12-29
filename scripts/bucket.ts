// The site's R2 bucket, as `pnpm release` and `pnpm release:bucket` reach it: with wrangler.
import { execFileSync, type StdioOptions } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { commandLine } from "../src/sdk/commands.ts";
import { keyIsFree } from "./release-files.ts";

/** The bucket site/wrangler.jsonc binds as BUILDS. */
export const BUCKET = "matter-builds";

/** Runs `wrangler r2 object` with `args` on the bucket itself, not a local copy. */
export function wrangler(args: readonly string[], stdio: StdioOptions): void {
  const [command, line, options] = commandLine("pnpm", [
    "exec",
    "wrangler",
    "r2",
    "object",
    ...args,
    "--remote",
  ]);
  execFileSync(command, line, { ...options, cwd: resolve(import.meta.dirname, "../site"), stdio });
}

/** An object's bytes, or undefined where wrangler says the key is free
 * (`keyIsFree`); any other failure to read it is thrown. */
export function readIfThere(key: string): Buffer | undefined {
  const folder = mkdtempSync(join(tmpdir(), "matter-release-object-"));
  const file = join(folder, "object");
  try {
    wrangler(["get", `${BUCKET}/${key}`, "--file", file], ["ignore", "ignore", "pipe"]);
    return readFileSync(file);
  } catch (error) {
    const said = String((error as { stderr?: unknown }).stderr ?? error);
    if (keyIsFree(said)) return undefined;
    throw new Error(`Reading ${key} from R2 failed:\n${said}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// What a real Chromium rejects an import with: a request dropped or cut, told
// apart from a module that failed by itself, and what an ask again brings.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { tempFolder } from "./temp-folder.ts";

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "a module dropped or cut on its way, or whose own part was, arrives when asked again, as one whose request hangs does; one that throws, doesn't parse or doesn't link failed by itself",
  async () => {
    const folder = await tempFolder("import-again");
    await build({
      entryPoints: ["tests/fixtures/import-again/page.ts"],
      outfile: join(folder, "page.js"),
      bundle: true,
      platform: "browser",
      logLevel: "silent",
    });
    await build({
      entryPoints: ["tests/fixtures/import-again/main.ts"],
      outfile: join(folder, "main.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      logLevel: "silent",
    });
    const electron = createRequire(import.meta.url)("electron") as string;
    const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
    const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), join(folder, "page.js")], {
      stdio: ["ignore", "pipe", "pipe"],
      env: programEnv(process.env, {}),
    });
    onTestFinished(() => {
      if (child.exitCode === null) child.kill();
    });
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      errors += String(chunk);
    });
    const code = await new Promise<number | null>((done, fail) => {
      child.once("error", fail);
      child.once("exit", done);
    });
    expect(code, errors).toBe(0);
    const line = output.split("\n").find((each) => each.startsWith("CAME "));
    const { came, heard } = JSON.parse(line?.slice(5) ?? "null");
    expect(came).toEqual({
      whole: ["loaded"],
      dropped: ["dropped", "loaded"],
      cut: ["dropped", "loaded"],
      needs: ["dropped", "loaded"],
      throws: ["dropped", "failed"],
      unparsed: ["failed"],
      unlinked: ["failed"],
      styled: [false, true],
      hung: ["loaded", true],
    });
    // A module that ran is asked of the server once, however often it is imported.
    expect(heard.filter((each: string) => each.startsWith("/throws.js"))).toEqual(["/throws.js"]);
  },
);

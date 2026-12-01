import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, onTestFinished, test } from "vitest";
import { namespacesRestricted } from "../scripts/linux-sandbox.mjs";
import { programEnv } from "../src/program-path.ts";
import { themeVariables } from "../src/sdk/appearance.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** The first open's agent card and its real CSS in Matter's smallest window,
 * pressed and keyed as a person does; what it says of each case. */
async function fitted() {
  const folder = await tempFolder("agent-card-fit");
  const theme = Object.entries(themeVariables(appearanceSnapshot().themes[0].palette))
    .map(([name, value]) => `${name}:${value}`)
    .join(";");
  await build({
    entryPoints: ["tests/fixtures/agent-card-fit/page.tsx"],
    outfile: join(folder, "page.js"),
    bundle: true,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@matter/ui/host": resolve("src/ui/host.tsx"),
      "@matter/ui": resolve("src/ui/host.tsx"),
    },
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.platform": JSON.stringify(process.platform),
      __MATTER_RUNTIME__: '"tests"',
    },
    plugins: [
      {
        name: "appearance-fixture",
        setup(bundle) {
          // esbuild names a file by its own system's separator.
          bundle.onLoad({ filter: /tests[\\/]appearance-fixture\.ts$/ }, () => ({
            contents: `export const appearanceSnapshot = () => (${JSON.stringify(appearanceSnapshot())});`,
            loader: "js",
          }));
        },
      },
    ],
    loader: { ".woff2": "file", ".png": "file", ".svg": "file" },
    logLevel: "silent",
  });
  await build({
    entryPoints: ["tests/fixtures/agent-card-fit/main.ts"],
    outfile: join(folder, "main.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    logLevel: "silent",
  });
  await writeFile(
    join(folder, "page.html"),
    `<!doctype html><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}body{${theme};--matter-font:sans-serif}*{animation:none!important;transition:none!important}</style><div id="root"></div><script src="page.js"></script>`,
  );
  const electron = createRequire(import.meta.url)("electron") as string;
  const sandbox = process.platform === "linux" && namespacesRestricted() ? ["--no-sandbox"] : [];
  const child = spawn(electron, [...sandbox, join(folder, "main.cjs"), join(folder, "page.html")], {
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
  const line = output.split("\n").find((each) => each.startsWith("FIT "));
  return JSON.parse(line?.slice(4) ?? "null");
}

test.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
  "the first open's agent card keeps Later and Next in sight and pressable in Matter's smallest window, its last choice never under them at any size, Enter goes on where an engine is proposed, and nothing takes a press while a choice is on its way",
  async () => {
    const fit = await fitted();
    expect(fit.size).toEqual([980, 680]);
    // Every engine found: the first is proposed, Next has the focus, and Enter is Next.
    expect(fit.five.focus).toEqual({ tag: "BUTTON", name: "Next" });
    expect(fit.five.enter).toEqual(["open", "set-access", "choose"]);
    // Taller than the window allows: its choices scroll, its actions stay.
    expect(fit.five.card.scrolls).toBe(true);
    expect(fit.five.card.bottom).toBeLessThanOrEqual(680);
    expect(fit.five.actions).toEqual([
      { name: "Later", inSight: true, reached: true, heard: ["open", "Later"] },
      { name: "Next", inSight: true, reached: true, heard: ["open", "set-access", "choose"] },
    ]);
    // None found: nothing proposed, the title holds the focus, Enter and Next do nothing.
    expect(fit.none.focus).toEqual({ tag: "H2", name: "Choose your agent" });
    expect(fit.none.enter).toEqual(["open"]);
    // A choice on its way: nothing on the card takes a press, and it says what it does.
    expect(fit.pending).toEqual({
      off: ["Later", "Claude", "Codex", "Works on its own", "Asks before each change"],
      next: "true",
      said: "Choosing Claude",
      heard: ["open", "set-access", "choose"],
    });
    // Its last choice, scrolled to its end, never under its actions, at any size.
    for (const size of ["1280x820", "980x680", "390x844", "320x640"])
      expect(fit.clear[size], size).toMatchObject({
        painted: false,
        overlap: 0,
        inCard: true,
      });
    expect(fit.none.actions).toEqual([
      { name: "Later", inSight: true, reached: true, heard: ["open", "Later"] },
      { name: "Next", inSight: true, reached: true, heard: ["open"] },
    ]);
  },
);

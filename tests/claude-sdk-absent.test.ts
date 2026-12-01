import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { create } from "tar";
import { afterEach, beforeEach, expect, test } from "vitest";
import { claudeSdkIn, wordsIn } from "../scripts/claude-sdk-absent.mjs";

// The packaging check that no installer holds Claude's SDK, on folders the
// test plants: what each holds of the dev dependency's files is copied from
// it here, and nothing is fetched.

const SDK = "@anthropic-ai/claude-agent-sdk";
const installed = join(resolve(import.meta.dirname, ".."), "node_modules", SDK);

let app: string;
beforeEach(() => {
  app = realpathSync(mkdtempSync(join(tmpdir(), "matter-sdk-absent-")));
});
afterEach(() => rmSync(app, { recursive: true, force: true }));

const plant = (path: string, content: string | Buffer) => {
  mkdirSync(join(app, path, ".."), { recursive: true });
  writeFileSync(join(app, path), content);
};

test("the SDK's words are its whole string literals, never the code between two, nor one written with an escape", () => {
  const long = "This names Claude, and is long enough to count";
  // Between two literals, as the SDK's own code has it: code, not words
  // (its placeholders written in pieces, as this file's own strings).
  const between = [
    "pe(`Spawning Claude Code: $",
    "{Ce} $",
    '{Ge.join(" ")}`),this.process=this.options.spawnClaudeCodeProcess(ne);',
    'else pe("Spawning Claude Code: one more line of it")',
  ].join("");
  expect([...wordsIn(between)]).toEqual(["Spawning Claude Code: one more line of it"]);
  expect([...wordsIn(`a("x" + y.join(" ") + "z"); b = "${long}";`)]).toEqual([long]);
  // Single-quoted is a literal too; an escaped one isn't kept as its bytes.
  expect([
    ...wordsIn(`c = '${long}'; d = "Claude\\u0027s words, written with an escape in them";`),
  ]).toEqual([long]);
  // Shorter than 32, or without Claude, it isn't the SDK's alone.
  expect([
    ...wordsIn('e = "Claude, too short"; f = "Long enough but naming nobody at all here";'),
  ]).toEqual([]);
  // Every word of the dev dependency's is one of its literals, whole.
  const code = readFileSync(join(installed, "sdk.mjs"), "utf8");
  const words = wordsIn(code);
  expect(words.size).toBeGreaterThan(0);
  for (const word of words) expect(code.includes(word), word).toBe(true);
});

test("an app of Matter's own holds nothing of the SDK, though its strings name it, its version and Claude", async () => {
  plant(
    "dist/main.js",
    `const SDK = { name: "${SDK}", version: "0.3.319" };\nconst title = "Claude";\n`,
  );
  plant("dist/main.js.map", JSON.stringify({ sources: ["../src/agent/claude-sdk-fetch.ts"] }));
  expect(await claudeSdkIn(app)).toEqual([]);
});

test("each way an app could hold the SDK is found: its files, a bundle of its code, a map of that bundle, a declaration, and any of those in the kit", async () => {
  const code = readFileSync(join(installed, "sdk.mjs"));
  plant(`resources/node_modules/${SDK}/package.json`, "{}");
  plant("dist/agent.js", Buffer.concat([Buffer.from("// bundled\n"), code]));
  plant("dist/agent.js.map", JSON.stringify({ sources: [`../node_modules/${SDK}/sdk.mjs`] }));
  plant("dist/types/agent.d.ts", `export type { Options } from "${SDK}";\n`);
  const kit = mkdtempSync(join(tmpdir(), "matter-sdk-absent-kit-"));
  try {
    mkdirSync(join(kit, "lib"), { recursive: true });
    writeFileSync(join(kit, "lib", "bundle.mjs"), code);
    mkdirSync(join(app, "artifacts", "kit"), { recursive: true });
    await create({ gzip: true, file: join(app, "artifacts", "kit", "kit.tgz"), cwd: kit }, ["lib"]);
  } finally {
    rmSync(kit, { recursive: true, force: true });
  }
  const found = await claudeSdkIn(app);
  const at = (path: string) => found.filter((line) => line.startsWith(path));
  expect(at(join("resources", "node_modules", "@anthropic-ai", "claude-agent-sdk"))).not.toEqual(
    [],
  );
  expect(at(`${join("dist", "agent.js")}:`)).toEqual([
    expect.stringContaining("code with the SDK's words"),
  ]);
  expect(at(join("dist", "agent.js.map"))).toEqual([expect.stringContaining("its bundle took")]);
  expect(at(join("dist", "types", "agent.d.ts"))).toEqual([
    expect.stringContaining("a declaration that names"),
  ]);
  expect(at(join("artifacts", "kit", "kit.tgz", "lib", "bundle.mjs"))).toEqual([
    expect.stringContaining("code with the SDK's words"),
  ]);
});

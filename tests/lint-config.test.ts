import { execFile, execFileSync } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { commandLine } from "../src/sdk/commands.ts";
import { tempFolder } from "./temp-folder.ts";

const run = promisify(execFile);

test("pnpm check leaves out what Git ignores and the local .claude folder", async () => {
  const checkout = await tempFolder("lint");
  execFileSync("git", ["init", "-q", checkout]);
  for (const path of [
    "biome.json",
    ".gitignore",
    "src/sdk/lint",
    "src/shell/no-blocking-box.js.grit",
  ])
    await cp(resolve(path), join(checkout, path), { recursive: true });
  // What a person's checkout holds and Git doesn't: none of it is Matter's to lint.
  const unformatted = '{"permissions":{"allow":[]}}\n';
  await mkdir(join(checkout, ".claude", "worktrees", "other"), { recursive: true });
  await writeFile(join(checkout, ".claude", "settings.local.json"), unformatted);
  // Another worktree, Claude Code keeps there: a checkout with its own config.
  await cp(resolve("biome.json"), join(checkout, ".claude", "worktrees", "other", "biome.json"));
  await writeFile(join(checkout, ".env.local.json"), unformatted);
  await writeFile(join(checkout, "src", "index.ts"), 'export const word = "Hello";\n');
  const [file, args, options] = commandLine(resolve("node_modules/.bin/biome"), ["check", "."]);
  // Biome writes its summary to stderr.
  const { stderr } = await run(file, args, { ...options, cwd: checkout });
  expect(stderr).toMatch(/Checked [1-9]\d* files?/);
});

test("the lint refuses Electron's blocking box however Matter's code names it, and nothing else", async () => {
  const checkout = await tempFolder("lint-box");
  execFileSync("git", ["init", "-q", checkout]);
  for (const path of [
    "biome.json",
    ".gitignore",
    "src/sdk/lint",
    "src/shell/no-blocking-box.js.grit",
  ])
    await cp(resolve(path), join(checkout, path), { recursive: true });
  // Each line refused is marked; the others name the box Matter uses, or the word.
  const lines = [
    'import { dialog } from "electron";',
    'export const a = () => dialog.showErrorBox("t", "m"); // refused',
    "export const b = { tell: dialog.showErrorBox }; // refused",
    'export const c = () => dialog["showErrorBox"]("t", "m"); // refused',
    "const { showErrorBox } = dialog; // refused",
    "const { showErrorBox: box, showMessageBox } = dialog; // refused",
    "export const e = ({ showErrorBox: own }: { showErrorBox(): void }) => own(); // refused",
    "const { showMessageBox: shown } = dialog;",
    'export const f = () => [showErrorBox, box, showMessageBox, shown, dialog.showMessageBox({ message: "m" })];',
    'export const g = { showErrorBox: "a word" };',
  ];
  await writeFile(join(checkout, "src", "boxes.ts"), `${lines.join("\n")}\n`);
  const [file, args, options] = commandLine(resolve("node_modules/.bin/biome"), [
    "lint",
    "--only=plugin",
    "src/boxes.ts",
  ]);
  const said = await run(file, args, { ...options, cwd: checkout }).then(
    ({ stdout, stderr }) => stdout + stderr,
    (failed: { stdout: string; stderr: string }) => failed.stdout + failed.stderr,
  );
  const refused = [...said.matchAll(/src[\\/]boxes\.ts:(\d+):\d+ plugin/g)].map(([, line]) =>
    Number(line),
  );
  const marked = lines.flatMap((line, at) => (line.endsWith("// refused") ? [at + 1] : []));
  expect(refused).toEqual(marked);
});

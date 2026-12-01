import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { desktopContract } from "../scripts/desktop-contract.ts";
import { tempFolder } from "./temp-folder.ts";

async function source(lineEnding = "\n") {
  const root = await tempFolder("desktop-contract");
  const files = {
    "src/contract/channels.ts":
      'import type {Bridge} from "../sdk/desktop.ts"; export type Requests = Bridge;',
    "src/shell/preload.ts": 'export const invoke = "request";',
    "src/sdk/desktop.ts":
      'import type {Reply} from "./reply.js"; export interface Bridge { read(): Reply }',
    "src/sdk/reply.ts": "export type Reply = string;",
    "src/renderer/App.tsx": 'export const title = "Matter";',
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), `${text}${lineEnding}`);
  }
  return root;
}

test("independent builds agree across checkouts, line endings and renderer-only edits", async () => {
  const desktop = await source();
  const renderer = await source("\r\n");
  const main = await desktopContract(desktop);
  await writeFile(join(renderer, "src/renderer/App.tsx"), 'export const title = "Edited";');
  expect((await desktopContract(renderer)).identity).toBe(main.identity);
  expect((await desktopContract(desktop)).identity).toBe(main.identity);
});

test.each([
  ["src/contract/channels.ts", "export type Requests = { newCall(): void };"],
  ["src/shell/preload.ts", 'export const invoke = "changed-request";'],
  ["src/sdk/desktop.ts", "export interface Bridge { write(value: string): void }"],
  ["src/sdk/reply.ts", "export type Reply = number;"],
])("a contract edit changes the identity: %s", async (file, text) => {
  const root = await source();
  const before = await desktopContract(root);
  await writeFile(join(root, file), text);
  expect((await desktopContract(root)).identity).not.toBe(before.identity);
});

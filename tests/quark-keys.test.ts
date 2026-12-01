import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { linkKit } from "../src/sdk/build/links.ts";
import { quarkKeys } from "../src/sdk/build/quark-keys.ts";
import { parseSourceManifest } from "../src/sdk/build/source-manifest.ts";
import { typeCheck } from "../src/sdk/build/type-check.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { tempFolder } from "./temp-folder.ts";

test("an allowed action or secret its quark.json doesn't declare fails the type check, at its line", async () => {
  const directory = await tempFolder("quark-keys");
  await mkdir(join(directory, "src"));
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  const entry = join(directory, "src/index.ts");
  await writeFile(
    entry,
    `import { defineService } from "@matter/sdk";
import { Secrets } from "@matter/sdk/backend";
export const declared = defineService("a", { send: { permission: "send" } });
export const prefixed = Secrets.get("token-work");
export const misspelt = defineService("b", { send: { permission: "sned" } });
export const unknown = Secrets.get("tokn");
`,
  );
  const keys = {
    permissions: [{ id: "send" }],
    secrets: [{ prefix: "token-", title: "Token", description: "A token." }],
  };
  let report = "";
  try {
    typeCheck(directory, [entry], keys);
  } catch (error) {
    report = problemOf(error).report ?? "";
  }
  expect(report.split("\n").filter((line) => line.startsWith("src/"))).toEqual([
    expect.stringMatching(/^src\/index\.ts\(5,/),
    expect.stringMatching(/^src\/index\.ts\(6,/),
  ]);
  // Without its quark.json's keys, any string is a key.
  expect(() => typeCheck(directory, [entry])).not.toThrow();
});

test("a settings page its quark.json doesn't declare fails the type check, drawn or opened", async () => {
  const directory = await tempFolder("quark-pages");
  await mkdir(join(directory, "ui"));
  await Effect.runPromise(linkKit(directory, resolve("node_modules")));
  const entry = join(directory, "ui/index.tsx");
  await writeFile(
    entry,
    `import { defineUi, type QuarkClient } from "@matter/sdk/window";
const Page = () => null;
export const drawn = defineUi({ settingsPages: { account: Page } });
export const opened = (client: QuarkClient) => client.openSettings("account");
export const misdrawn = defineUi({ settingsPages: { acount: Page } });
export const misopened = (client: QuarkClient) => client.openSettings("acount");
`,
  );
  let report = "";
  try {
    typeCheck(directory, [entry], { settingsPages: [{ id: "account" }] });
  } catch (error) {
    report = problemOf(error).report ?? "";
  }
  expect(report.split("\n").filter((line) => line.startsWith("ui/"))).toEqual([
    expect.stringMatching(/^ui\/index\.tsx\(5,/),
    expect.stringMatching(/^ui\/index\.tsx\(6,/),
  ]);
});

test("a quark's settings pages, allowed actions and secrets are its keys, and none is any key", () => {
  const source = parseSourceManifest({
    id: "keyed",
    title: "Keyed",
    version: "1",
    kit: KIT,
    description: "Keyed.",
    settingsPages: [{ id: "account", title: "Account" }],
    permissions: [{ id: "send", title: "Send messages" }],
    secrets: [
      { key: "token", title: "Token", description: "Its token." },
      { prefix: "db:", title: "Databases", description: "A database's password." },
    ],
  });
  const keys = quarkKeys(source);
  expect(keys).toContain('settingsPages: "account";');
  expect(keys).toContain('permissions: "send";');
  expect(keys).toContain('secrets: "token" | `db:');
  expect(quarkKeys({})).toContain("settingsPages: never;");
});

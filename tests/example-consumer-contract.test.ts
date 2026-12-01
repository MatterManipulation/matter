import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const PROVIDED = resolve("templates/examples/provider/public");
const CARRIED = resolve("templates/examples/consumer/contracts/example-provider");

const files = async (folder: string) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(folder.length + 1))
    .sort();

test("the consumer example carries the provider example's public/ as it is, its package.json naming the owner", async () => {
  const names = await files(PROVIDED);
  expect(await files(CARRIED)).toEqual(names);
  for (const name of names.filter((each) => each !== "package.json"))
    expect(await readFile(join(CARRIED, name)), name).toEqual(await readFile(join(PROVIDED, name)));
  const provided = JSON.parse(await readFile(join(PROVIDED, "package.json"), "utf8"));
  expect(JSON.parse(await readFile(join(CARRIED, "package.json"), "utf8"))).toEqual({
    ...provided,
    matterQuark: "example-provider",
  });
});

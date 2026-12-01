import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadAgentSettings, saveAgentSettings } from "../src/home/agent-settings.ts";
import { inHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

test("a home where the person hasn't chosen how agents work reads as no choice yet", async () => {
  const home = await tempFolder("agent-settings");
  expect(await inHome(home, loadAgentSettings(home))).toEqual({});
});

test("how agents work is kept, and nothing else", async () => {
  const home = await tempFolder("agent-settings");
  await inHome(home, saveAgentSettings(home, { access: "asks" }));
  expect(await inHome(home, loadAgentSettings(home))).toEqual({ access: "asks" });
  expect(JSON.parse(await readFile(join(home, "agent", "settings.json"), "utf8"))).toEqual({
    access: "asks",
  });
});

test("an access Matter doesn't know fails rather than reading as no choice", async () => {
  const home = await tempFolder("agent-settings");
  await mkdir(join(home, "agent"));
  await writeFile(join(home, "agent", "settings.json"), JSON.stringify({ access: "everything" }));
  await expect(inHome(home, loadAgentSettings(home))).rejects.toMatchObject({
    code: "HOME_FILE_UNREADABLE",
  });
});

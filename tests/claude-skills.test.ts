import { lstat, mkdir, readdir, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import { expect, test } from "vitest";
import { claudeSkillsDir, syncClaudeSkills } from "../src/agent/drivers/claude-skills.ts";
import { personSkillsFolder } from "../src/sdk/person-skills-folder.ts";
import { effectTest } from "./claude-effect.ts";
import { driverWith, fakeEngine, hostFor, START } from "./claude-harness.ts";
import { tempFolder } from "./temp-folder.ts";

test("claudeSkillsDir honours CLAUDE_CONFIG_DIR and falls back to ~/.claude/skills", () => {
  expect(claudeSkillsDir({}, "/home/alex", "linux")).toBe("/home/alex/.claude/skills");
  expect(claudeSkillsDir({ CLAUDE_CONFIG_DIR: "  " }, "/home/alex", "linux")).toBe(
    "/home/alex/.claude/skills",
  );
  expect(claudeSkillsDir({ CLAUDE_CONFIG_DIR: "/custom/claude" }, "/home/alex", "linux")).toBe(
    "/custom/claude/skills",
  );
  expect(claudeSkillsDir({ claude_config_dir: "D:\\claude-cfg" }, "C:\\Users\\Alex", "win32")).toBe(
    "D:\\claude-cfg\\skills",
  );
});

test("syncClaudeSkills leaves hidden skill folders out of Claude's skills", async () => {
  const home = await tempFolder("claude-hidden-skills");
  const source = personSkillsFolder(home);
  const target = claudeSkillsDir({}, home);
  for (const name of [".import-in-progress", ".create-in-progress", ".private", "visible"]) {
    await mkdir(join(source, name), { recursive: true });
    await writeFile(join(source, name, "SKILL.md"), "---\nname: visible\n---\n");
  }
  await Effect.runPromise(syncClaudeSkills(source, target));
  expect(await readdir(target)).toEqual(["visible"]);
});

effectTest(
  "syncClaudeSkills links skills, removes only same-named dead links, leaves real folders and aliases alone, and continues past bad entries",
  async () => {
    const home = await tempFolder("claude-skills");
    const agentsSkills = personSkillsFolder(home);
    const claudeConfig = join(home, "custom-claude");
    const claudeSkills = claudeSkillsDir({ CLAUDE_CONFIG_DIR: claudeConfig }, home);

    // Source skills: valid skill, folder without SKILL.md, colliding name, and a circular link (ELOOP).
    await mkdir(join(agentsSkills, "alpha"), { recursive: true });
    await writeFile(join(agentsSkills, "alpha", "SKILL.md"), "---\nname: alpha\n---\n");
    await mkdir(join(agentsSkills, "no-doc"), { recursive: true });
    await mkdir(join(agentsSkills, "keep-real"), { recursive: true });
    await writeFile(join(agentsSkills, "keep-real", "SKILL.md"), "---\nname: keep-real\n---\n");
    await symlink(join(agentsSkills, "bad-source"), join(agentsSkills, "bad-source"), "dir");

    // Existing Claude entries: real folder, same-named dead link, alias dead link, external dead link, and a circular link (ELOOP).
    await mkdir(join(claudeSkills, "keep-real"), { recursive: true });
    await writeFile(join(claudeSkills, "keep-real", "marker.txt"), "local");
    await symlink(join(agentsSkills, "deleted"), join(claudeSkills, "deleted"), "dir");
    await symlink(join(agentsSkills, "other-name"), join(claudeSkills, "alias"), "dir");
    await symlink(join(home, "elsewhere", "gone"), join(claudeSkills, "external"), "dir");
    await symlink(join(agentsSkills, "bad-target"), join(claudeSkills, "bad-target"), "dir");
    await symlink(join(claudeSkills, "bad-target"), join(agentsSkills, "bad-target"), "dir");

    const warnings: string[] = [];
    const engine = fakeEngine();
    const { engineDriver } = driverWith(engine, undefined, {
      env: { CLAUDE_CONFIG_DIR: claudeConfig },
      linkSkills: syncClaudeSkills(agentsSkills, claudeSkills),
    });
    const openedId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* engineDriver.open(
            { ...START, mode: "default" },
            {
              approve: () => Effect.succeed({ cancelled: true }),
              ask: () => Effect.succeed({ action: "cancel" }),
              askAsync: () => Effect.void,
            },
          );
          return opened.id;
        }),
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              warnings.push(String(message));
            }),
          ]),
        ),
      ),
    );
    expect(openedId).toBeTruthy();

    // Valid skill linked; folder without SKILL.md skipped; real folder untouched.
    expect((await lstat(join(claudeSkills, "alpha"))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(claudeSkills, "alpha"))).toBe(join(agentsSkills, "alpha"));
    await expect(lstat(join(claudeSkills, "no-doc"))).rejects.toThrow();
    expect((await lstat(join(claudeSkills, "keep-real"))).isSymbolicLink()).toBe(false);

    // Same-named dead link removed; alias dead link and external dead link left alone.
    await expect(lstat(join(claudeSkills, "deleted"))).rejects.toThrow();
    expect((await lstat(join(claudeSkills, "alias"))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(claudeSkills, "external"))).isSymbolicLink()).toBe(true);

    // Bad entries logged warnings without aborting either pass.
    expect((await lstat(join(claudeSkills, "bad-target"))).isSymbolicLink()).toBe(true);
    expect(warnings.some((line) => line.includes("checking Claude skill bad-target"))).toBe(true);
    expect(warnings.some((line) => line.includes("linking skill bad-source for Claude"))).toBe(
      true,
    );

    // Missing Claude skills folder is created automatically.
    const freshHome = await tempFolder("claude-skills-fresh");
    await mkdir(join(personSkillsFolder(freshHome), "beta"), { recursive: true });
    await writeFile(join(personSkillsFolder(freshHome), "beta", "SKILL.md"), "body");
    await Effect.runPromise(
      syncClaudeSkills(personSkillsFolder(freshHome), claudeSkillsDir({}, freshHome)),
    );
    expect((await lstat(join(freshHome, ".claude", "skills", "beta"))).isSymbolicLink()).toBe(true);

    // Top-level failure logs a warning and still starts the session.
    const blockedConfig = join(home, "not-a-dir");
    await writeFile(blockedConfig, "file");
    const blockedWarnings: string[] = [];
    const { driver: blockedDriver } = driverWith(fakeEngine(), undefined, {
      linkSkills: syncClaudeSkills(
        agentsSkills,
        claudeSkillsDir({ CLAUDE_CONFIG_DIR: blockedConfig }, home),
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              blockedWarnings.push(String(message));
            }),
          ]),
        ),
      ),
    });
    const session = await blockedDriver.open({ ...START, mode: "default" }, hostFor().host);
    await session.close("done");
    expect(blockedWarnings.some((line) => line.includes("linking skills for Claude"))).toBe(true);
  },
);

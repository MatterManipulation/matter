import { lstat, mkdir, readlink, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import { expect, test } from "vitest";
import {
  claudeSkillsDir,
  planClaudeSkillLinks,
  type SourceSkillEntry,
  syncClaudeSkills,
  type TargetSkillEntry,
} from "../src/agent/drivers/claude-skills.ts";
import { effectTest } from "./claude-effect.ts";
import { driverWith, fakeEngine, hostFor, START } from "./claude-harness.ts";
import { tempFolder } from "./temp-folder.ts";

const SOURCE = "/home/alex/.agents/skills";

test.each<{
  readonly name: string;
  readonly sourceDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly source: readonly SourceSkillEntry[];
  readonly target: readonly TargetSkillEntry[];
  readonly expected: {
    readonly remove: readonly string[];
    readonly create: readonly { readonly name: string; readonly target: string }[];
  };
}>([
  {
    name: "links a skill folder not present in Claude's folder",
    source: [{ name: "notes", kind: "folder", hasSkillMd: true }],
    target: [],
    expected: { remove: [], create: [{ name: "notes", target: `${SOURCE}/notes` }] },
  },
  {
    name: "skips a folder without SKILL.md and non-folder entries",
    source: [
      { name: "draft", kind: "folder", hasSkillMd: false },
      { name: "README.md", kind: "other" },
    ],
    target: [],
    expected: { remove: [], create: [] },
  },
  {
    name: "leaves a real folder of the same name alone",
    source: [{ name: "shared", kind: "folder", hasSkillMd: true }],
    target: [{ name: "shared", kind: "other" }],
    expected: { remove: [], create: [] },
  },
  {
    name: "leaves a live link alone",
    source: [{ name: "matter-work", kind: "folder", hasSkillMd: true }],
    target: [
      { name: "matter-work", kind: "link", target: `${SOURCE}/matter-work`, targetExists: true },
    ],
    expected: { remove: [], create: [] },
  },
  {
    name: "removes a dead link pointing into ~/.agents/skills",
    source: [],
    target: [{ name: "old", kind: "link", target: `${SOURCE}/old`, targetExists: false }],
    expected: { remove: ["old"], create: [] },
  },
  {
    name: "leaves a dead link pointing elsewhere or to a sibling prefix alone",
    source: [],
    target: [
      { name: "other", kind: "link", target: "/opt/skills/other", targetExists: false },
      {
        name: "sibling",
        kind: "link",
        target: `${SOURCE}-backup/sibling`,
        targetExists: false,
      },
      { name: "root", kind: "link", target: SOURCE, targetExists: false },
    ],
    expected: { remove: [], create: [] },
  },
  {
    name: "replaces a dead link into ~/.agents/skills when a skill of that name exists",
    source: [{ name: "renamed", kind: "folder", hasSkillMd: true }],
    target: [{ name: "renamed", kind: "link", target: `${SOURCE}/old-name`, targetExists: false }],
    expected: {
      remove: ["renamed"],
      create: [{ name: "renamed", target: `${SOURCE}/renamed` }],
    },
  },
  {
    name: "handles Windows junction targets with \\\\?\\ prefix and case-insensitive collisions",
    sourceDir: "C:\\Users\\Alex\\.agents\\skills",
    platform: "win32",
    source: [
      { name: "new-skill", kind: "folder", hasSkillMd: true },
      { name: "shared", kind: "folder", hasSkillMd: true },
    ],
    target: [
      { name: "Shared", kind: "other" },
      {
        name: "gone",
        kind: "link",
        target: "\\\\?\\C:\\Users\\alex\\.agents\\skills\\gone\\",
        targetExists: false,
      },
    ],
    expected: {
      remove: ["gone"],
      create: [{ name: "new-skill", target: "C:\\Users\\Alex\\.agents\\skills\\new-skill" }],
    },
  },
])(
  "planClaudeSkillLinks: $name",
  ({ sourceDir = SOURCE, platform = "linux", source, target, expected }) => {
    expect(planClaudeSkillLinks(sourceDir, source, target, platform)).toEqual(expected);
  },
);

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

effectTest(
  "Claude session start links ~/.agents/skills into CLAUDE_CONFIG_DIR/skills and continues on failure",
  async () => {
    const home = await tempFolder("claude-skills");
    const agentsSkills = join(home, ".agents", "skills");
    const claudeConfig = join(home, "custom-claude");
    const claudeSkills = join(claudeConfig, "skills");

    await mkdir(join(agentsSkills, "alpha"), { recursive: true });
    await writeFile(join(agentsSkills, "alpha", "SKILL.md"), "---\nname: alpha\n---\n");
    await mkdir(join(agentsSkills, "no-doc"), { recursive: true });
    await mkdir(join(agentsSkills, "keep-real"), { recursive: true });
    await writeFile(join(agentsSkills, "keep-real", "SKILL.md"), "---\nname: keep-real\n---\n");

    // Pre-existing real folder, dead link into ~/.agents/skills, and dead link elsewhere.
    await mkdir(join(claudeSkills, "keep-real"), { recursive: true });
    await writeFile(join(claudeSkills, "keep-real", "marker.txt"), "local");
    await symlink(join(agentsSkills, "deleted"), join(claudeSkills, "deleted"), "dir");
    await symlink(join(home, "elsewhere", "gone"), join(claudeSkills, "external"), "dir");

    const engine = fakeEngine();
    const session = await driverWith(engine, undefined, {
      userHome: home,
      env: { CLAUDE_CONFIG_DIR: claudeConfig },
    }).driver.open({ ...START, mode: "default" }, hostFor().host);
    await session.close("done");

    expect((await lstat(join(claudeSkills, "alpha"))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(claudeSkills, "alpha"))).toBe(join(agentsSkills, "alpha"));
    await expect(lstat(join(claudeSkills, "no-doc"))).rejects.toThrow();
    expect((await lstat(join(claudeSkills, "keep-real"))).isSymbolicLink()).toBe(false);
    await expect(lstat(join(claudeSkills, "deleted"))).rejects.toThrow();
    expect((await lstat(join(claudeSkills, "external"))).isSymbolicLink()).toBe(true);

    // Missing Claude skills folder is created automatically.
    const freshHome = await tempFolder("claude-skills-fresh");
    await mkdir(join(freshHome, ".agents", "skills", "beta"), { recursive: true });
    await writeFile(join(freshHome, ".agents", "skills", "beta", "SKILL.md"), "body");
    await Effect.runPromise(
      syncClaudeSkills(join(freshHome, ".agents", "skills"), join(freshHome, ".claude", "skills")),
    );
    expect((await lstat(join(freshHome, ".claude", "skills", "beta"))).isSymbolicLink()).toBe(true);

    // A failure linking skills logs a warning and never prevents the session from starting.
    const blockedConfig = join(home, "not-a-dir");
    await writeFile(blockedConfig, "file");
    const warnings: string[] = [];
    const engine2 = fakeEngine();
    const { engineDriver } = driverWith(engine2, undefined, {
      userHome: home,
      env: { CLAUDE_CONFIG_DIR: blockedConfig },
    });
    const session2 = await Effect.runPromise(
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
          expect(opened.id).toBeTruthy();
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
    expect(session2).toBeTruthy();
    expect(warnings.some((line) => line.includes("linking skills for Claude"))).toBe(true);
  },
);

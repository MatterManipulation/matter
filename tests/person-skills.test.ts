import { lstat, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import type { YourSkill } from "../src/contract/skills.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import {
  NoSkillInFolder,
  PersonSkills,
  SkillChanged,
  SkillExists,
  SkillGone,
  SkillHoldsLinks,
  SkillNameUnusable,
  skillFolder,
} from "../src/server/person-skills.ts";
import { quarkSkillListings } from "../src/server/quark-skill-listings.ts";
import { tempFolder } from "./temp-folder.ts";

/** Claude's skills folder, beside the person's in each test's home. */
const claudeOf = (root: string) => join(dirname(root), "claude-skills");
const skills = <A, E>(
  root: string,
  use: (service: PersonSkills["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    PersonSkills.use(use).pipe(Effect.provide(PersonSkills.layer(root, claudeOf(root)))),
  );
const failureOf = <A, E>(
  root: string,
  use: (service: PersonSkills["Service"]) => Effect.Effect<A, E>,
) => skills(root, (service) => Effect.flip(use(service)));
const yours = (root: string) => skills(root, (service) => service.yours);
const named = (list: readonly YourSkill[], name: string) => {
  const skill = list.find((entry) => entry.name === name);
  if (!skill) throw new Error(`no skill ${name}`);
  return skill;
};

const writeSkill = async (folder: string, front: string, body = "Do it well.") => {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "SKILL.md"), `---\n${front}\n---\n\n${body}\n`);
};
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

test("a skill's folder is one name in the skills folder, never a path out of it", () => {
  const root = "/home/someone/.agents/skills";
  expect(skillFolder(root, "release-notes")).toBe(join(root, "release-notes"));
  for (const name of ["", ".", "..", "../outside", "a/b", "a\\b", "c:", "x\0y"])
    expect(skillFolder(root, name)).toBeUndefined();
});

test("the list reads each skill's description and body, and one it can't read stays listed", async () => {
  const home = await tempFolder("skills-list");
  const root = join(home, "skills");
  expect(await yours(root)).toEqual([]);
  await writeSkill(join(root, "release-notes"), "name: release-notes\ndescription: Writes notes");
  await mkdir(join(root, "broken"));
  await mkdir(join(root, ".import-half"));
  await writeFile(join(root, "stray.txt"), "not a skill");
  const list = await yours(root);
  expect(list.map((skill) => skill.name)).toEqual(["broken", "release-notes"]);
  expect(named(list, "release-notes")).toMatchObject({
    state: "ready",
    description: "Writes notes",
    body: "Do it well.",
    linked: false,
  });
  expect(named(list, "broken")).toMatchObject({ state: "unreadable", files: join(root, "broken") });
});

test("removing a linked skill takes away the link alone, never what it leads to", async () => {
  const home = await tempFolder("skills-link");
  const root = join(home, "skills");
  const kept = join(home, "kept", "shared");
  await writeSkill(kept, "name: shared\ndescription: Shared");
  await mkdir(root);
  await symlink(kept, join(root, "shared"), "dir");
  const skill = named(await yours(root), "shared");
  expect(skill.linked).toBe(true);
  await skills(root, (service) => service.remove("shared", skill.revision));
  expect(await exists(join(root, "shared"))).toBe(false);
  expect(await readFile(join(kept, "SKILL.md"), "utf8")).toContain("name: shared");
});

test("a removal names one skill as it was seen: a path, a stale revision and a gone skill are refused", async () => {
  const home = await tempFolder("skills-remove");
  const root = join(home, "skills");
  const outside = join(home, "outside");
  await writeSkill(outside, "name: outside");
  await writeSkill(join(root, "mine"), "name: mine\ndescription: First");
  const seen = named(await yours(root), "mine");

  expect(
    await failureOf(root, (service) => service.remove("../outside", seen.revision)),
  ).toBeInstanceOf(SkillGone);
  expect(await exists(join(outside, "SKILL.md"))).toBe(true);

  await writeSkill(join(root, "mine"), "name: mine\ndescription: Changed by an agent");
  expect(await failureOf(root, (service) => service.remove("mine", seen.revision))).toBeInstanceOf(
    SkillChanged,
  );
  expect(await exists(join(root, "mine", "SKILL.md"))).toBe(true);

  const now = named(await yours(root), "mine");
  await skills(root, (service) => service.remove("mine", now.revision));
  expect(await exists(join(root, "mine"))).toBe(false);
  expect(await failureOf(root, (service) => service.remove("mine", now.revision))).toBeInstanceOf(
    SkillGone,
  );
});

test("an import copies the skill's own files under its name, and leaves nothing half built", async () => {
  const home = await tempFolder("skills-import");
  const root = join(home, "skills");
  const chosen = join(home, "downloads", "some-folder");
  await writeSkill(chosen, "name: tidy-commits\ndescription: Tidy");
  await mkdir(join(chosen, "scripts"));
  await writeFile(join(chosen, "scripts", "run.sh"), "echo tidy");

  expect(await skills(root, (service) => service.importFolder(chosen))).toEqual({
    name: "tidy-commits",
  });
  expect(await readFile(join(root, "tidy-commits", "scripts", "run.sh"), "utf8")).toBe("echo tidy");
  expect(await readdir(root)).toEqual(["tidy-commits"]);

  // Never over one already there.
  expect(await failureOf(root, (service) => service.importFolder(chosen))).toBeInstanceOf(
    SkillExists,
  );
  expect(await readdir(root)).toEqual(["tidy-commits"]);
});

test("an import refuses a folder with no skill, an unusable name, or any link, inside it or out", async () => {
  const home = await tempFolder("skills-refused");
  const root = join(home, "skills");
  const empty = join(home, "empty");
  await mkdir(empty);
  expect(await failureOf(root, (service) => service.importFolder(empty))).toBeInstanceOf(
    NoSkillInFolder,
  );

  const badName = join(home, "bad");
  await writeSkill(badName, "name: ../escape");
  expect(await failureOf(root, (service) => service.importFolder(badName))).toBeInstanceOf(
    SkillNameUnusable,
  );

  const secret = join(home, "secret.txt");
  await writeFile(secret, "private");
  const leaky = join(home, "leaky");
  await writeSkill(leaky, "name: leaky");
  await symlink(secret, join(leaky, "notes.txt"));
  expect(await failureOf(root, (service) => service.importFolder(leaky))).toBeInstanceOf(
    SkillHoldsLinks,
  );

  // A link to the skill's own file: its SKILL.md may name the link's path,
  // which a copy without it would break.
  const linked = join(home, "linked");
  await writeSkill(linked, "name: linked");
  await mkdir(join(linked, "scripts"));
  await writeFile(join(linked, "scripts", "run.sh"), "echo run");
  await symlink(join(linked, "scripts", "run.sh"), join(linked, "scripts", "start.sh"));
  expect(await failureOf(root, (service) => service.importFolder(linked))).toBeInstanceOf(
    SkillHoldsLinks,
  );
  // Nothing of a refused import is left in the skills folder.
  expect((await exists(root)) ? await readdir(root) : []).toEqual([]);
});

test("a skill Claude holds another of under its name says so; a link Claude has to it is the same skill", async () => {
  const home = await tempFolder("skills-claude");
  const root = join(home, "skills");
  const claude = claudeOf(root);
  for (const name of [
    "linked-for-claude",
    "claude-has-own",
    "claude-links-elsewhere",
    "not-in-claude",
  ])
    await writeSkill(join(root, name), `name: ${name}`);
  await mkdir(claude, { recursive: true });
  await symlink(join(root, "linked-for-claude"), join(claude, "linked-for-claude"), "dir");
  await writeSkill(join(claude, "claude-has-own"), "name: claude-has-own");
  await writeSkill(join(home, "elsewhere"), "name: claude-links-elsewhere");
  await symlink(join(home, "elsewhere"), join(claude, "claude-links-elsewhere"), "dir");

  const listed = await yours(root);
  expect(Object.fromEntries(listed.map((skill) => [skill.name, skill.claudeHasOwn]))).toEqual({
    "claude-has-own": true,
    "claude-links-elsewhere": true,
    "linked-for-claude": false,
    "not-in-claude": false,
  });
});

test("the quarks' skills listed are those agents get, from main's whole manifests", () => {
  const skilled = (
    id: string,
    status: QuarkDescriptor["status"],
    source: QuarkDescriptor["source"],
  ): QuarkDescriptor => ({
    manifest: {
      id,
      title: id,
      version: "1.0.0",
      kit: "2026.11.30.05",
      description: id,
      icon: "icon.svg",
      operations: [],
      skills: [{ name: `${id}-skill`, description: `About ${id}` }],
    },
    installation: `i-${id}`,
    revision: "r1",
    enabled: status !== "disabled",
    status,
    run: "none",
    source,
    skillsFolder: `/packages/${id}/skills`,
  });
  expect(
    quarkSkillListings([
      skilled("themes", "ready", { kind: "matter" }),
      skilled("notes", "ready", { kind: "folder", path: "/notes" }),
      skilled("off", "disabled", { kind: "folder", path: "/off" }),
    ]),
  ).toEqual([
    {
      installation: "i-themes",
      quark: "themes",
      name: "themes-skill",
      description: "About themes",
      fromMatter: true,
    },
    {
      installation: "i-notes",
      quark: "notes",
      name: "notes-skill",
      description: "About notes",
      fromMatter: false,
    },
  ]);
});

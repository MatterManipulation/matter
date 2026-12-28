import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { expect, test } from "vitest";
import type { YourSkill } from "../src/contract/skills.ts";
import { Connection } from "../src/door/connection.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { Home } from "../src/home/home.ts";
import "../src/quark-host/matter-tools.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { ChooserDesk } from "../src/server/choosers.ts";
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
import {
  SkillEntryExists,
  SkillFileChanged,
  SkillFolderHoldsHidden,
  SkillLinked,
  SkillNotText,
  SkillPathInvalid,
  SkillProtected,
} from "../src/server/skill-files.ts";
import { registerSkillsIpc } from "../src/server/skills-handlers.ts";
import { SkillsSync } from "../src/server/skills-sync.ts";
import { ownSkillsIn } from "./own-skills.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

/** Each agent's own skills folder, beside the person's in each test's home. */
const ownOf = (root: string) => ownSkillsIn(dirname(root));
const skills = <A, E>(
  root: string,
  use: (service: PersonSkills["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    PersonSkills.use(use).pipe(Effect.provide(PersonSkills.layer(root, ownOf(root)))),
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
  const { claude } = ownOf(root);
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

  const listed = (await yours(root)).filter((skill) => !skill.only);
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

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const PDF_BYTES = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");

test("tree lists flat slash-separated entries excluding hidden files and symlinks, and file classifies markdown, text, script, image, pdf path, and binary", async () => {
  const home = await tempFolder("skills-browse");
  const root = join(home, "skills");
  const skill = join(root, "release-notes");
  await writeSkill(
    skill,
    "name: release-notes\ndescription: Writes notes",
    "# Release Notes\n\nBody.",
  );
  await mkdir(join(skill, "scripts"), { recursive: true });
  await mkdir(join(skill, "assets"), { recursive: true });
  await writeFile(join(skill, "notes.txt"), "Plain notes");
  await writeFile(join(skill, "config.json"), '{"ok":true}');
  await writeFile(join(skill, "scripts", "run.sh"), "#!/usr/bin/env bash\necho hi\n");
  await writeFile(join(skill, "assets", "icon.png"), PNG_HEADER);
  await writeFile(join(skill, "assets", "guide.pdf"), PDF_BYTES);
  await writeFile(join(skill, "assets", "fake.pdf"), "<html>not a pdf</html>");
  await writeFile(join(skill, "assets", "blob.bin"), Buffer.from([0x00, 0xff, 0xfe, 0x01]));
  await writeFile(join(skill, ".hidden"), "secret");
  await writeFile(join(skill, "Thumbs.db"), "junk");

  const entries = await skills(root, (service) => service.tree("release-notes"));
  expect(entries.map((e) => [e.path, e.kind])).toEqual([
    ["SKILL.md", "file"],
    ["assets", "folder"],
    ["assets/blob.bin", "file"],
    ["assets/fake.pdf", "file"],
    ["assets/guide.pdf", "file"],
    ["assets/icon.png", "file"],
    ["config.json", "file"],
    ["notes.txt", "file"],
    ["scripts", "folder"],
    ["scripts/run.sh", "file"],
  ]);

  const skillDoc = await skills(root, (service) => service.file("release-notes", "SKILL.md"));
  expect(skillDoc).toMatchObject({
    kind: "markdown",
    description: "Writes notes",
    content: "# Release Notes\n\nBody.\n",
  });

  const textDoc = await skills(root, (service) => service.file("release-notes", "config.json"));
  expect(textDoc).toMatchObject({ kind: "text", language: "json", content: '{"ok":true}' });
  expect(textDoc.description).toBeUndefined();

  const scriptDoc = await skills(root, (service) =>
    service.file("release-notes", "scripts/run.sh"),
  );
  expect(scriptDoc).toMatchObject({
    kind: "script",
    language: "bash",
    content: "#!/usr/bin/env bash\necho hi\n",
  });

  const pngDoc = await skills(root, (service) => service.file("release-notes", "assets/icon.png"));
  expect(pngDoc.kind).toBe("image");
  expect(pngDoc.content).toBe(`data:image/png;base64,${PNG_HEADER.toString("base64")}`);

  const pdfDoc = await skills(root, (service) => service.file("release-notes", "assets/guide.pdf"));
  expect(pdfDoc.kind).toBe("pdf");
  expect(pdfDoc.content).toBe(await realpath(join(skill, "assets", "guide.pdf")));
  expect(pdfDoc.content.startsWith("data:")).toBe(false);

  // A renamed HTML file with .pdf extension is never treated as a PDF.
  const fakePdf = await skills(root, (service) => service.file("release-notes", "assets/fake.pdf"));
  expect(fakePdf.kind).toBe("text");

  const binDoc = await skills(root, (service) => service.file("release-notes", "assets/blob.bin"));
  expect(binDoc).toMatchObject({ kind: "binary", content: "" });

  // Binary, image, and PDF files cannot be saved via save().
  expect(
    await failureOf(root, (service) =>
      service.save("release-notes", "assets/icon.png", pngDoc.revision, "overwrite"),
    ),
  ).toBeInstanceOf(SkillNotText);
  expect(
    await failureOf(root, (service) =>
      service.save("release-notes", "assets/guide.pdf", pdfDoc.revision, "overwrite"),
    ),
  ).toBeInstanceOf(SkillNotText);
});

test("save and rename preserve custom YAML metadata, comments, nested keys, and allow clearing description with empty string", async () => {
  const home = await tempFolder("skills-yaml");
  const root = join(home, "skills");
  const skill = join(root, "deploy-app");
  await mkdir(skill, { recursive: true });
  const initial = [
    "---",
    "# Team skill metadata",
    "name: deploy-app",
    "description: Old description",
    "license: MIT",
    "metadata:",
    "  name: nested-keep-me",
    "  description: nested-desc-keep-me",
    "  tags:",
    "    - prod",
    "    - release",
    "custom-block: |",
    "  line one",
    "  line two",
    "---",
    "",
    "Original body.",
    "",
  ].join("\n");
  await writeFile(join(skill, "SKILL.md"), initial, "utf8");

  // Save body only (description omitted): frontmatter stays intact.
  const opened = await skills(root, (service) => service.file("deploy-app", "SKILL.md"));
  const savedBody = await skills(root, (service) =>
    service.save("deploy-app", "SKILL.md", opened.revision, "Updated body.\n"),
  );
  expect(savedBody.description).toBe("Old description");
  expect(savedBody.content).toBe("Updated body.\n");
  const afterBody = await readFile(join(skill, "SKILL.md"), "utf8");
  expect(afterBody).toContain("# Team skill metadata");
  expect(afterBody).toContain("license: MIT");
  expect(afterBody).toContain("  name: nested-keep-me");
  expect(afterBody).toContain("  description: nested-desc-keep-me");
  expect(afterBody).toContain("custom-block: |\n  line one\n  line two");

  // Update description with special YAML characters, then clear it with "".
  const savedDesc = await skills(root, (service) =>
    service.save(
      "deploy-app",
      "SKILL.md",
      savedBody.revision,
      "Updated body.\n",
      "Deploys: prod # fast",
    ),
  );
  expect(savedDesc.description).toBe("Deploys: prod # fast");

  const cleared = await skills(root, (service) =>
    service.save("deploy-app", "SKILL.md", savedDesc.revision, "Updated body.\n", ""),
  );
  expect(cleared.description).toBe("");
  const listedCleared = named(await yours(root), "deploy-app");
  expect(listedCleared.state === "ready" ? listedCleared.description : undefined).toBeUndefined();
  const afterClear = await readFile(join(skill, "SKILL.md"), "utf8");
  expect(afterClear).toContain("  description: nested-desc-keep-me");
  expect(afterClear).toContain("license: MIT");

  // Rename skill using YourSkill.revision: updates top-level name only, preserves custom YAML.
  await skills(root, (service) =>
    service.change("deploy-app", {
      kind: "rename",
      to: "ship-app",
      revision: listedCleared.revision,
    }),
  );
  expect(await exists(join(root, "deploy-app"))).toBe(false);
  const renamedRaw = await readFile(join(root, "ship-app", "SKILL.md"), "utf8");
  expect(renamedRaw).toContain("name: ship-app");
  expect(renamedRaw).toContain("  name: nested-keep-me");
  expect(renamedRaw).toContain("license: MIT");
  expect(renamedRaw).toContain("custom-block: |\n  line one\n  line two");
  expect(renamedRaw).toContain("Updated body.");

  // Reserved Windows name or stale revision refused.
  const renamedSkill = named(await yours(root), "ship-app");
  expect(
    await failureOf(root, (service) =>
      service.change("ship-app", { kind: "rename", to: "con", revision: renamedSkill.revision }),
    ),
  ).toBeInstanceOf(SkillNameUnusable);
  expect(
    await failureOf(root, (service) =>
      service.change("ship-app", {
        kind: "rename",
        to: "another-app",
        revision: "stale-revision",
      }),
    ),
  ).toBeInstanceOf(SkillChanged);
});

test("create skill, portable directory/file moves, case-only renames, nonempty folder rejection, and stale revision conflicts", async () => {
  const home = await tempFolder("skills-ops");
  const root = join(home, "skills");

  // Create fresh skill.
  await skills(root, (service) =>
    service.change("weekly-report", { kind: "create", description: "Writes the weekly report" }),
  );
  const created = named(await yours(root), "weekly-report");
  expect(created).toMatchObject({
    name: "weekly-report",
    state: "ready",
    description: "Writes the weekly report",
  });
  expect(
    await failureOf(root, (service) =>
      service.change("weekly-report", { kind: "create", description: "Duplicate" }),
    ),
  ).toBeInstanceOf(SkillExists);
  expect(
    await failureOf(root, (service) =>
      service.change("Bad Name!", { kind: "create", description: "Nope" }),
    ),
  ).toBeInstanceOf(SkillNameUnusable);

  // Create a file and its folder; refuse non-portable names and collisions.
  await skills(root, (service) =>
    service.change("weekly-report", { kind: "file", path: "Docs/Notes.md" }),
  );
  expect(
    await failureOf(root, (service) =>
      service.change("weekly-report", { kind: "file", path: "Docs/notes.md" }),
    ),
  ).toBeInstanceOf(SkillEntryExists);
  for (const badPath of ["CON", "Docs/foo*bar.md", ".secret", "Docs/trail."]) {
    expect(
      await failureOf(root, (service) =>
        service.change("weekly-report", { kind: "file", path: badPath }),
      ),
    ).toBeInstanceOf(SkillPathInvalid);
  }

  // Write into Docs/Notes.md and test autosave conflict refuses without clobbering.
  const notesDoc = await skills(root, (service) => service.file("weekly-report", "Docs/Notes.md"));
  await writeFile(join(root, "weekly-report", "Docs", "Notes.md"), "External edit", "utf8");
  const conflict = await failureOf(root, (service) =>
    service.save("weekly-report", "Docs/Notes.md", notesDoc.revision, "Stale save"),
  );
  expect(conflict).toBeInstanceOf(SkillFileChanged);
  expect(conflict.guidance).toBeTruthy();
  expect(await readFile(join(root, "weekly-report", "Docs", "Notes.md"), "utf8")).toBe(
    "External edit",
  );

  // Stale tree revision refuses move and remove.
  const treeBefore = await skills(root, (service) => service.tree("weekly-report"));
  const notesBefore = treeBefore.find((e) => e.path === "Docs/Notes.md");
  expect(notesBefore).toBeDefined();
  await writeFile(
    join(root, "weekly-report", "Docs", "Notes.md"),
    "External edit that changes size significantly",
    "utf8",
  );
  expect(
    await failureOf(root, (service) =>
      service.change("weekly-report", {
        kind: "move",
        path: "Docs/Notes.md",
        to: "Docs/Moved.md",
        revision: notesBefore?.revision ?? "",
      }),
    ),
  ).toBeInstanceOf(SkillFileChanged);

  // A case-only rename works on every disk.
  const treeNow = await skills(root, (service) => service.tree("weekly-report"));
  const notesNow = treeNow.find((e) => e.path === "Docs/Notes.md");
  await skills(root, (service) =>
    service.change("weekly-report", {
      kind: "move",
      path: "Docs/Notes.md",
      to: "Docs/notes.md",
      revision: notesNow?.revision ?? "",
    }),
  );
  const treeCase = await skills(root, (service) => service.tree("weekly-report"));
  expect(treeCase.some((e) => e.path === "Docs/notes.md")).toBe(true);

  // A folder moves with its files, never into itself or over a change.
  const docsNow = treeCase.find((e) => e.path === "Docs")?.revision ?? "";
  const move = (to: string, revision = docsNow) =>
    ({ kind: "move", path: "Docs", to, revision }) as const;
  expect(
    await failureOf(root, (service) => service.change("weekly-report", move("Docs/Sub"))),
  ).toBeInstanceOf(SkillPathInvalid);
  expect(
    await failureOf(root, (service) => service.change("weekly-report", move("archive", "stale"))),
  ).toBeInstanceOf(SkillFileChanged);
  await skills(root, (service) => service.change("weekly-report", move("archive/docs")));
  const treeMoved = await skills(root, (service) => service.tree("weekly-report"));
  expect(treeMoved.some((e) => e.path === "archive/docs/notes.md")).toBe(true);
  expect(treeMoved.some((e) => e.path === "Docs")).toBe(false);

  // SKILL.md cannot be moved or removed.
  const skillMdEntry = treeMoved.find((e) => e.path === "SKILL.md");
  expect(
    await failureOf(root, (service) =>
      service.change("weekly-report", {
        kind: "remove",
        path: "SKILL.md",
        revision: skillMdEntry?.revision ?? "",
      }),
    ),
  ).toBeInstanceOf(SkillProtected);
  expect(
    await failureOf(root, (service) =>
      service.change("weekly-report", {
        kind: "move",
        path: "SKILL.md",
        to: "OTHER.md",
        revision: skillMdEntry?.revision ?? "",
      }),
    ),
  ).toBeInstanceOf(SkillProtected);

  // Removing a folder takes what the person saw in it, and refuses once that changed.
  const archive = treeMoved.find((e) => e.path === "archive")?.revision ?? "";
  await writeFile(join(root, "weekly-report", "archive", "docs", "late.md"), "Written since");
  const removal = (revision: string) => ({ kind: "remove", path: "archive", revision }) as const;
  expect(
    await failureOf(root, (service) => service.change("weekly-report", removal(archive))),
  ).toBeInstanceOf(SkillFileChanged);
  const seen = await skills(root, (service) => service.tree("weekly-report"));
  const current = seen.find((e) => e.path === "archive")?.revision ?? "";
  // What the tree doesn't list never goes unseen; the system's own files don't count.
  const hidden = join(root, "weekly-report", "archive", "docs", ".env");
  await writeFile(hidden, "kept");
  await writeFile(join(root, "weekly-report", "archive", ".DS_Store"), "");
  expect(
    await failureOf(root, (service) => service.change("weekly-report", removal(current))),
  ).toBeInstanceOf(SkillFolderHoldsHidden);
  expect(await readFile(hidden, "utf8")).toBe("kept");
  await rm(hidden);
  await skills(root, (service) => service.change("weekly-report", removal(current)));
  await skills(root, (service) =>
    service.change("weekly-report", { kind: "folder", path: "Empty" }),
  );
  expect((await readdir(join(root, "weekly-report"))).sort()).toEqual(["Empty", "SKILL.md"]);
});

test("an agent's own skills list apart, and giving one to all moves it whole, linked back for Claude", async () => {
  const root = join(await tempFolder("skills-own"), "skills");
  const { claude, codex } = ownOf(root);
  await writeSkill(join(root, "shared"), "name: shared\ndescription: Everyone's");
  await writeSkill(join(claude, "api-design"), "name: api-design\ndescription: Endpoints");
  await writeFile(join(claude, "api-design", ".env"), "kept");
  await writeSkill(join(codex, "reviews"), "name: reviews\ndescription: Codex's");
  // What every agent already gets, or no agent reads as a skill, isn't one agent's own.
  await symlink(join(root, "shared"), join(claude, "shared"), "dir");
  await writeSkill(join(claude, "given"), "name: given\ndescription: Linked from the person's");
  await symlink(join(claude, "given"), join(root, "given"), "dir");
  await writeSkill(join(codex, ".system"), "name: system\ndescription: Codex's own");
  await mkdir(join(claude, "notes"));
  const own = (await yours(root)).filter((each) => each.only);
  expect(own.map(({ name, only }) => [name, only])).toEqual([
    ["api-design", "claude"],
    ["reviews", "codex"],
  ]);

  const { revision } = named(own, "api-design");
  const kept = await skills(root, (service) =>
    service.giveToAll("claude", [{ name: "api-design", revision }]),
  );
  expect(kept).toEqual([]);
  expect(await readFile(join(root, "api-design", ".env"), "utf8")).toBe("kept");
  expect((await lstat(join(claude, "api-design"))).isSymbolicLink()).toBe(true);
  expect(await realpath(join(claude, "api-design"))).toBe(await realpath(join(root, "api-design")));
  const given = named(await yours(root), "api-design");
  expect(given).toMatchObject({ claudeHasOwn: false, revision });
  expect(given.only).toBeUndefined();

  // Codex reads the person's folder itself: nothing is left in its own.
  await skills(root, (service) =>
    service.giveToAll("codex", [{ name: "reviews", revision: named(own, "reviews").revision }]),
  );
  expect(await exists(join(codex, "reviews"))).toBe(false);
  expect(await exists(join(root, "reviews", "SKILL.md"))).toBe(true);
});

test("a skill that can't be given to all stays where it is, and the others still move", async () => {
  const home = await tempFolder("skills-own-refused");
  const root = join(home, "skills");
  const { claude } = ownOf(root);
  await writeSkill(join(root, "taken"), "name: taken\ndescription: Mine");
  for (const name of ["taken", "changed", "Odd Name", "fine"])
    await writeSkill(join(claude, name), `name: ${name}\ndescription: Claude's`);
  await writeSkill(join(home, "elsewhere"), "name: linked\ndescription: Elsewhere");
  await symlink(join(home, "elsewhere"), join(claude, "linked"), "dir");
  // Outside the agent's folder, which no name may lead to.
  await writeSkill(join(home, "outside"), "name: outside\ndescription: Not Claude's");
  const given = (await yours(root)).flatMap(({ name, only, revision }) =>
    only ? [{ name, revision }] : [],
  );
  expect(given).toHaveLength(5);
  await writeFile(join(claude, "changed", "SKILL.md"), "Written since");

  const kept = await skills(root, (service) =>
    service.giveToAll("claude", [...given, { name: "../outside", revision: "any" }]),
  );
  expect(new Map(kept.map(({ name, problem }) => [name, problem.code]))).toEqual(
    new Map([
      ["changed", "SKILL_CHANGED"],
      ["linked", "SKILL_LINKED"],
      ["Odd Name", "SKILL_NAME_UNUSABLE"],
      ["taken", "SKILL_EXISTS"],
      ["../outside", "SKILL_GONE"],
    ]),
  );
  expect((await readdir(root)).sort()).toEqual(["fine", "taken"]);
  expect((await readdir(claude)).sort()).toEqual([
    "Odd Name",
    "changed",
    "fine",
    "linked",
    "taken",
  ]);
  expect(await readFile(join(root, "taken", "SKILL.md"), "utf8")).toContain("Mine");
  for (const name of ["taken", "changed", "Odd Name"])
    expect((await lstat(join(claude, name))).isDirectory()).toBe(true);
  expect(await exists(join(home, "outside", "SKILL.md"))).toBe(true);
  expect(
    await failureOf(root, (service) => service.only("claude").tree("../outside")),
  ).toBeInstanceOf(SkillGone);
});

test("linked skills and linked entries never allow arbitrary disk access or path escapes", async () => {
  const home = await tempFolder("skills-links");
  const root = join(home, "skills");
  const outside = join(home, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "top secret", "utf8");
  await writeSkill(join(outside, "ext-skill"), "name: ext-skill\ndescription: External");

  // Top-level linked skill is refused for tree, file, save, change.
  await mkdir(root, { recursive: true });
  await symlink(join(outside, "ext-skill"), join(root, "ext-skill"), "dir");
  expect(await failureOf(root, (service) => service.tree("ext-skill"))).toBeInstanceOf(SkillLinked);
  expect(await failureOf(root, (service) => service.file("ext-skill", "SKILL.md"))).toBeInstanceOf(
    SkillLinked,
  );
  expect(
    await failureOf(root, (service) =>
      service.change("ext-skill", { kind: "file", path: "pwn.txt" }),
    ),
  ).toBeInstanceOf(SkillLinked);

  // Real skill containing symlinked file & symlinked subfolder.
  const mine = join(root, "mine");
  await writeSkill(mine, "name: mine\ndescription: Mine");
  await symlink(join(outside, "secret.txt"), join(mine, "leak.txt"));
  await symlink(outside, join(mine, "linked-dir"), "dir");

  const entries = await skills(root, (service) => service.tree("mine"));
  expect(entries.map((e) => e.path)).toEqual(["SKILL.md"]);

  expect(await failureOf(root, (service) => service.file("mine", "leak.txt"))).toBeInstanceOf(
    SkillLinked,
  );
  expect(
    await failureOf(root, (service) => service.file("mine", "linked-dir/secret.txt")),
  ).toBeInstanceOf(SkillLinked);
  expect(
    await failureOf(root, (service) => service.save("mine", "leak.txt", "any", "clobber")),
  ).toBeInstanceOf(SkillLinked);
  expect(
    await failureOf(root, (service) =>
      service.change("mine", { kind: "file", path: "linked-dir/new.txt" }),
    ),
  ).toBeInstanceOf(SkillLinked);
  expect(await readFile(join(outside, "secret.txt"), "utf8")).toBe("top secret");

  // Path escapes refused.
  for (const bad of ["../outside/secret.txt", "/etc/passwd", "a/../SKILL.md", "a\\b"]) {
    expect(await failureOf(root, (service) => service.file("mine", bad))).toBeInstanceOf(
      SkillPathInvalid,
    );
  }
});

test("IPC handlers browse quark skills, refuse undeclared or linked quark entries, and trigger sync activity on personal writes", async () => {
  const home = await tempFolder("skills-ipc");
  const skillsRoot = join(home, "person-skills");
  const quarkPkgDir = join(home, "quark-pkg");
  const quarkSkillsDir = join(quarkPkgDir, "skills");
  const declared = join(quarkSkillsDir, "guide-skill");
  const secret = join(home, "outside-secret.txt");
  await writeFile(secret, "do not read", "utf8");
  await writeSkill(declared, "name: guide-skill\ndescription: Quark skill", "Quark body.");
  await writeFile(join(declared, "manual.pdf"), PDF_BYTES);
  await symlink(secret, join(declared, "escape.txt"));

  const installedQuark = {
    manifest: {
      id: "demo",
      title: "Demo",
      version: "1.0.0",
      kit: "2026.11.30.05",
      description: "Demo",
      icon: "icon.svg",
      operations: [],
      skills: [{ name: "guide-skill", description: "Quark skill" }],
    },
    installation: "i-demo",
    revision: "r1",
    enabled: true,
    directory: quarkPkgDir,
    source: { kind: "matter" as const },
  };

  let syncActivityCount = 0;
  const door = makeDoor<PersonSkills | SkillsSync | ChooserDesk | QuarkStates | Home>(() => {});
  registerSkillsIpc(door.answer);

  const scope = Effect.runSync(Scope.make());
  const connection = Effect.runSync(
    Connection.make("window", testSides().sides).pipe(Scope.provide(scope)),
  );
  const layer = Layer.mergeAll(
    PersonSkills.layer(skillsRoot, ownOf(skillsRoot)),
    Layer.succeed(SkillsSync, {
      onActivity: Effect.sync(() => {
        syncActivityCount += 1;
      }),
      soon: Effect.sync(() => {
        syncActivityCount += 1;
      }),
      view: Effect.succeed({ ok: true, enabled: false, unshared: [], heldBack: [] }),
      setEnabled: () => Effect.succeed({ ok: true, enabled: false, unshared: [], heldBack: [] }),
      heard: () => Effect.succeed(() => {}),
    } as unknown as SkillsSync["Service"]),
    Layer.succeed(ChooserDesk, {} as ChooserDesk["Service"]),
    QuarkStates.layer({
      installed: [installedQuark],
      permissions: { installations: {}, seeWindows: true },
    }),
    Home.layerTest(home),
  );

  const call = (channel: string, ...args: unknown[]) =>
    Effect.runPromise(door.dispatch(connection, channel, args).pipe(Effect.provide(layer)));

  // Quark tree and file reads.
  const qTree = await call("matter.skills.tree", {
    kind: "quark",
    quark: "demo",
    name: "guide-skill",
  });
  expect(qTree).toEqual({
    ok: true,
    value: [
      expect.objectContaining({ path: "SKILL.md", kind: "file" }),
      expect.objectContaining({ path: "manual.pdf", kind: "file" }),
    ],
  });

  const qSkillMd = await call(
    "matter.skills.file",
    { kind: "quark", quark: "demo", name: "guide-skill" },
    "SKILL.md",
  );
  expect(qSkillMd).toEqual({
    ok: true,
    value: expect.objectContaining({
      kind: "markdown",
      description: "Quark skill",
      content: "Quark body.\n",
    }),
  });

  const qPdf = await call(
    "matter.skills.file",
    { kind: "quark", quark: "demo", name: "guide-skill" },
    "manual.pdf",
  );
  expect(qPdf).toEqual({
    ok: true,
    value: expect.objectContaining({
      kind: "pdf",
      content: await realpath(join(declared, "manual.pdf")),
    }),
  });

  // Symlinked entry or undeclared quark skill refused.
  expect(
    await call(
      "matter.skills.file",
      { kind: "quark", quark: "demo", name: "guide-skill" },
      "escape.txt",
    ),
  ).toMatchObject({ ok: false, failure: { code: "SKILL_LINKED" } });
  expect(
    await call("matter.skills.tree", { kind: "quark", quark: "demo", name: "undeclared" }),
  ).toMatchObject({ ok: false, failure: { code: "SKILL_GONE" } });

  // Personal create + save (with omitted description and with "") trigger SkillsSync.onActivity.
  expect(
    await call(
      "matter.skills.change",
      { kind: "personal", name: "my-skill" },
      { kind: "create", description: "Init" },
    ),
  ).toEqual({ ok: true, value: undefined });
  expect(syncActivityCount).toBe(1);

  const opened = await call(
    "matter.skills.file",
    { kind: "personal", name: "my-skill" },
    "SKILL.md",
  );
  expect(opened.ok).toBe(true);
  const rev1 = (opened as { ok: true; value: { revision: string } }).value.revision;

  // 4-arg save (omitted description).
  const saved1 = await call(
    "matter.skills.save",
    { kind: "personal", name: "my-skill" },
    "SKILL.md",
    rev1,
    "First body\n",
  );
  expect(saved1).toMatchObject({
    ok: true,
    value: { kind: "markdown", content: "First body\n", description: "Init" },
  });
  expect(syncActivityCount).toBe(2);

  // 5-arg save clearing description with "".
  const rev2 = (saved1 as { ok: true; value: { revision: string } }).value.revision;
  const saved2 = await call(
    "matter.skills.save",
    { kind: "personal", name: "my-skill" },
    "SKILL.md",
    rev2,
    "First body\n",
    "",
  );
  expect(saved2).toMatchObject({
    ok: true,
    value: { kind: "markdown", content: "First body\n", description: "" },
  });
  expect(syncActivityCount).toBe(3);

  // Unreachable entry over IPC returns SKILL_ENTRY_GONE.
  expect(
    await call("matter.skills.file", { kind: "personal", name: "my-skill" }, "missing.md"),
  ).toMatchObject({ ok: false, failure: { code: "SKILL_ENTRY_GONE" } });
});

test("renaming a skill with undecodable instructions leaves the folder and bytes in place", async () => {
  const root = await tempFolder("skill-rename-encoding");
  const folder = join(root, "garden");
  const file = join(folder, "SKILL.md");
  const bytes = Buffer.from("---\nname: garden\ndescription: Garden\n---\n\nCafé\n", "latin1");
  await mkdir(folder);
  await writeFile(file, bytes);
  const { revision } = named(await yours(root), "garden");

  await expect(
    skills(root, (service) =>
      service.change("garden", { kind: "rename", to: "flowers", revision }),
    ),
  ).rejects.toBeInstanceOf(SkillNotText);
  expect(await readFile(file)).toEqual(bytes);
  expect(await exists(join(root, "flowers"))).toBe(false);
});

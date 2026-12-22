import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { PersonSkills } from "../src/server/person-skills.ts";
import { documentFromBytes } from "../src/server/skill-files.ts";
import {
  renameSkillMarkdown,
  splitSkillDocument,
  updateSkillMarkdown,
} from "../src/server/skill-frontmatter.ts";
import { ownSkillsIn } from "./own-skills.ts";
import { tempFolder } from "./temp-folder.ts";

const prefix =
  '\uFEFF---\r\n"name": garden # keep\r\ndescription: >-\r\n  My garden\r\n  notes\r\nmetadata:\r\n  name: flowers\r\n---\r\n\r\n';

test("editing a body preserves its byte order mark and metadata, renaming replaces only the top-level name", async () => {
  const root = await tempFolder("skill-edit");
  const folder = join(root, "garden");
  await mkdir(folder);
  await writeFile(join(folder, "SKILL.md"), `${prefix}First\r\n`, { mode: 0o600 });
  const layer = PersonSkills.layer(root, ownSkillsIn(join(root, ".own")));
  await Effect.runPromise(
    PersonSkills.use((service) =>
      Effect.gen(function* () {
        const doc = yield* service.file("garden", "SKILL.md");
        expect(doc.description).toBe("My garden notes");
        yield* service.save("garden", "SKILL.md", doc.revision, "Edited\n");
        const skill = (yield* service.yours)[0];
        if (!skill) throw new Error("Missing skill");
        yield* service.change("garden", {
          kind: "rename",
          to: "flowers",
          revision: skill.revision,
        });
      }),
    ).pipe(Effect.provide(layer)),
  );
  const result = join(root, "flowers", "SKILL.md");
  expect(await readFile(result, "utf8")).toBe(
    `${prefix.replace("garden #", "flowers #")}Edited\r\n`,
  );
  if (process.platform !== "win32") expect((await stat(result)).mode & 0o777).toBe(0o600);
});
test("editing a block scalar leaves nested values and the next field on their own lines", () => {
  expect(updateSkillMarkdown(`${prefix}Body`, "garden", "Body", "Weekly")).toBe(
    `${prefix.replace(">-\r\n  My garden\r\n  notes", "Weekly")}Body`,
  );
  expect(renameSkillMarkdown("---\nname: duplicate\nname: entry\n---\n", "new")).toBeUndefined();
});
test("an SVG with a long attribution is still an image", () => {
  const svg = Buffer.from(
    `<!-- ${"Credits ".repeat(120)} --><svg xmlns="http://www.w3.org/2000/svg"/>`,
  );
  expect(documentFromBytes("credit.svg", svg, "revision").kind).toBe("image");
});
test("an empty header ends before a horizontal rule in the body", () => {
  const text = "---\n---\nOpening\n---\nClosing";
  expect(updateSkillMarkdown(text, "notes", "Body", undefined)).toBe("---\n---\nBody");
});

test("a leading body blank line survives saves with and without a description edit", () => {
  const header = "---\nname: garden\ndescription: Garden\n---";
  for (const ending of ["", "\n"]) {
    for (const description of [undefined, "New description"]) {
      const body = "\nBody";
      const saved = updateSkillMarkdown(header + ending, "garden", body, description);
      expect(splitSkillDocument(saved ?? "").body).toBe(body);
    }
  }
  expect(updateSkillMarkdown(`${header}\nOld body`, "garden", "New body", undefined)).toBe(
    `${header}\nNew body`,
  );
});

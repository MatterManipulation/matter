// The quarks' skills as OpenCode is given them: copies that say how their tools are called.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect } from "vitest";
import { copySkills, opencodeSkillCopies } from "../src/agent/drivers/opencode-skill-copies.ts";
import { tempFolder } from "./temp-folder.ts";

const FRONT = "---\nname: draw\n---\n";

it.effect(
  "OpenCode's copy of a quark's skill says first how its tools are called, at one path for every conversation, and outlives its package",
  () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => tempFolder("opencode-skills"));
      const write = (path: string, text: string) => {
        mkdirSync(dirname(join(base, path)), { recursive: true });
        writeFileSync(join(base, path), text);
      };
      // One quark with operations, and one of skills alone.
      write("a1/quark.json", '{"id":"draw","operations":[{}],"skills":[{"name":"draw"}]}');
      write("a1/skills/draw/SKILL.md", `${FRONT}\nRead first.\n`);
      write("a1/skills/draw/arrows.md", "Arrows.");
      write("b2/quark.json", '{"id":"themes","operations":[],"skills":[{"name":"colours"}]}');
      write("b2/skills/colours/SKILL.md", `${FRONT}\nPick two.\n`);
      const root = opencodeSkillCopies(base);
      const copies = copySkills(base, [join(base, "a1", "skills"), join(base, "b2", "skills")]);

      // Two conversations start at once.
      const [given, beside] = yield* Effect.all([copies, copies], { concurrency: 2 });

      expect(given).toEqual([join(root, "a1"), join(root, "b2")]);
      expect(beside).toEqual(given);
      expect(readdirSync(root).sort()).toEqual(["a1", "b2"]);
      expect(readFileSync(join(root, "a1", "draw", "SKILL.md"), "utf8")).toBe(
        `${FRONT}Where this quark's tools aren't in your list, call them through \`matter_quark_call\`, with quark \`draw\`; \`operation\` is the tool's name, without \`matter_draw_\`.\n\nRead first.\n`,
      );
      expect(readFileSync(join(root, "a1", "draw", "arrows.md"), "utf8")).toBe("Arrows.");
      expect(readFileSync(join(root, "b2", "colours", "SKILL.md"), "utf8")).toBe(
        `${FRONT}\nPick two.\n`,
      );
      // An update takes the package away while the conversation goes on.
      rmSync(join(base, "a1"), { recursive: true });
      expect(existsSync(join(root, "a1", "draw", "SKILL.md"))).toBe(true);
    }),
);

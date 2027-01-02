// The quarks' skills as OpenCode is given them: copies that say how their tools are called.
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
      // Made once: a start that still names it is given the copy there is.
      expect(yield* copies).toEqual(given);
    }),
);

it.effect.runIf(process.platform !== "win32")(
  "a skill read-only, linked or beside a broken quark is still given to OpenCode: the package is never written to, and what can't be copied is given as it is",
  () =>
    Effect.gen(function* () {
      const base = yield* Effect.promise(() => tempFolder("opencode-skills"));
      const write = (path: string, text: string) => {
        mkdirSync(dirname(join(base, path)), { recursive: true });
        writeFileSync(join(base, path), text);
        return join(base, path);
      };
      const skills = (pack: string) => join(base, pack, "skills");
      const manifest = '{"id":"draw","operations":[{}],"skills":[{"name":"draw"}]}';
      for (const pack of ["locked", "linked", "bare"]) write(`${pack}/quark.json`, manifest);
      chmodSync(write("locked/skills/draw/SKILL.md", `${FRONT}\nRead first.\n`), 0o444);
      const shared = write("linked/shared.md", `${FRONT}\nShared.\n`);
      const secret = write("secret.md", "Not the quark's.");
      mkdirSync(join(skills("linked"), "draw"), { recursive: true });
      symlinkSync("../../shared.md", join(skills("linked"), "draw", "SKILL.md"));
      symlinkSync(secret, join(skills("linked"), "draw", "secret.md"));
      // Its skill is missing, and the last one's manifest can't be read.
      mkdirSync(join(skills("bare"), "draw"), { recursive: true });
      write("broken/quark.json", "{");

      const given = yield* copySkills(base, ["locked", "linked", "bare", "broken"].map(skills));

      const root = opencodeSkillCopies(base);
      expect(given).toEqual([
        join(root, "locked"),
        join(root, "linked"),
        skills("bare"),
        skills("broken"),
      ]);
      // Nothing half made is left.
      expect(readdirSync(root).sort()).toEqual(["linked", "locked"]);
      for (const pack of ["locked", "linked"])
        expect(readFileSync(join(root, pack, "draw", "SKILL.md"), "utf8")).toContain(
          "`matter_quark_call`",
        );
      expect(lstatSync(join(root, "linked", "draw", "SKILL.md")).isSymbolicLink()).toBe(false);
      expect(readFileSync(shared, "utf8")).toBe(`${FRONT}\nShared.\n`);
      expect(readdirSync(join(root, "linked", "draw"))).toEqual(["SKILL.md"]);
    }),
);

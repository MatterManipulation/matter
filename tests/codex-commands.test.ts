import { describe, expect, test } from "vitest";
import {
  commandIn,
  commandsOf,
  mentionedSkills,
  skillsOf,
} from "../src/agent/drivers/codex-commands.ts";
import { PROBE_SKILL } from "./codex-fixtures.ts";

describe("Codex's commands", () => {
  const listed = (skills: object[]) => skillsOf({ data: [{ skills }] } as never);

  test("skills are offered after Codex's own commands: enabled ones, each once, none named as one of Codex's", () => {
    const skill = (name: string, more: object = {}) => ({
      name,
      description: `${name}, in full`,
      path: `/skills/${name}/SKILL.md`,
      enabled: true,
      ...more,
    });
    const skills = listed([
      skill("tdd", { shortDescription: "Red, green, refactor" }),
      skill("pdf:pdf", { interface: { shortDescription: "Read PDFs" } }),
      skill("off", { enabled: false }),
      skill("review"),
      skill("tdd"),
    ]);
    expect(commandsOf(skills).map((command) => [command.name, command.description])).toEqual([
      ["review", expect.any(String)],
      ["review-branch", expect.any(String)],
      ["review-commit", expect.any(String)],
      ["compact", expect.any(String)],
      ["tdd", "Red, green, refactor"],
      ["pdf:pdf", "Read PDFs"],
    ]);
  });

  test("skills read as skills where they're named, and $name anywhere in the words carries the skill, as Codex's own box sends it", () => {
    const skills = listed([
      { ...PROBE_SKILL },
      { ...PROBE_SKILL, name: "pdf:pdf", path: "/skills/pdf/SKILL.md" },
    ]);
    expect(
      commandsOf(skills)
        .filter((command) => command.skill)
        .map((each) => each.name),
    ).toEqual(["matter-probe", "pdf:pdf"]);
    const mentioned = (text: string) => mentionedSkills([{ kind: "text", text }], skills);
    expect(mentioned("Read it with $pdf:pdf, then $matter-probe.")).toEqual([
      { type: "skill", name: "matter-probe", path: PROBE_SKILL.path },
      { type: "skill", name: "pdf:pdf", path: "/skills/pdf/SKILL.md" },
    ]);
    // A price, a name Codex doesn't offer, or a $ inside a word carries none.
    expect(mentioned("It costs $5, try $nothing or a$matter-probe")).toEqual([]);
  });

  test("a typed command runs as Codex runs it; other words are words", () => {
    const skills = listed([{ ...PROBE_SKILL }]);
    const typed = (text: string) => commandIn([{ kind: "text", text }], skills);
    expect(typed("/review")).toEqual({ kind: "review", target: { type: "uncommittedChanges" } });
    expect(typed("  /review only the tests")).toEqual({
      kind: "review",
      target: { type: "custom", instructions: "only the tests" },
    });
    expect(typed("/review-branch main")).toEqual({
      kind: "review",
      target: { type: "baseBranch", branch: "main" },
    });
    expect(typed("/review-commit 3d58b04")).toEqual({
      kind: "review",
      target: { type: "commit", sha: "3d58b04", title: null },
    });
    expect(typed("/review-branch")).toMatchObject({ kind: "incomplete" });
    expect(typed("/compact")).toEqual({ kind: "compact" });
    expect(typed("/matter-probe now")).toEqual({
      kind: "skill",
      input: [
        { type: "text", text: "$matter-probe now", text_elements: [] },
        { type: "skill", name: "matter-probe", path: PROBE_SKILL.path },
      ],
    });
    expect(typed("/nothing-codex-offers")).toBeUndefined();
    expect(typed("review")).toBeUndefined();
    expect(
      commandIn(
        [
          { kind: "text", text: "/review" },
          { kind: "image", mimeType: "image/png", data: "AA" },
        ],
        skills,
      ),
    ).toBeUndefined();
  });
});

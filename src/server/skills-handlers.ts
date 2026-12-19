import * as Effect from "effect/Effect";
import type { Answers } from "../door/dispatch.ts";
import { Home } from "../home/home.ts";
import { quarkSkill } from "../quark-host/matter-tools/quarks.ts";
import { publishedState } from "../quark-host/matter-tools/table.ts";
import { quarkGuide } from "../quark-host/quark-guide.ts";
import type { QuarkStates } from "../quark-host/quark-states.ts";
import { ChooserDesk } from "./choosers.ts";
import { PersonSkills } from "./person-skills.ts";

/** The guide's topics as the page shows them: each with when agents read it,
 * as its index lists them, without how a tool is called. */
const guideTopics = (home: string) =>
  Object.entries(quarkGuide({ home }).topics)
    .map(([name, { when }]) => `- **${name}**: ${when}`)
    .join("\n");

/** Settings → Skills: the person's own skills, a quark's skill read as
 * `matter_skill` reads it, and the guide to building quarks, read-only. */
export function registerSkillsIpc(
  answer: Answers<PersonSkills | ChooserDesk | QuarkStates | Home>["answer"],
) {
  answer("matter.skills.yours", () => PersonSkills.use((skills) => skills.yours));
  answer("matter.skills.read", (skill) =>
    skill.kind === "guide"
      ? Effect.map(Home, ({ path }) => guideTopics(path))
      : Effect.flatMap(publishedState, ({ quarks }) =>
          Effect.map(quarkSkill(quarks, skill.quark, skill.skill), ({ body }) => body),
        ),
  );
  answer("matter.skills.remove", (name, revision) =>
    PersonSkills.use((skills) => skills.remove(name, revision)),
  );
  answer("matter.skills.importFolder", () =>
    Effect.gen(function* () {
      const chosen = yield* ChooserDesk.use((desk) =>
        desk.folder({ title: "Import a skill", button: "Import" }),
      );
      if (!chosen) return null;
      return yield* PersonSkills.use((skills) => skills.importFolder(chosen));
    }),
  );
}

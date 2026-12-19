import * as Effect from "effect/Effect";
import type { GuideTopic } from "../contract/skills.ts";
import type { Answers } from "../door/dispatch.ts";
import { Home } from "../home/home.ts";
import { quarkSkill } from "../quark-host/matter-tools/quarks.ts";
import { publishedState } from "../quark-host/matter-tools/table.ts";
import { quarkGuide } from "../quark-host/quark-guide.ts";
import type { QuarkStates } from "../quark-host/quark-states.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { ChooserDesk } from "./choosers.ts";
import { PersonSkills } from "./person-skills.ts";
import { quarkSkillListings } from "./quark-skill-listings.ts";

/** A topic the guide doesn't have: the page only asks for ones it listed. */
class GuideTopicUnknown extends matterFailure<GuideTopicUnknown>()("GUIDE_TOPIC_UNKNOWN", {
  message: "The guide has no such topic now",
  guidance: "Open Building quarks again.",
}) {}

/** The guide's topics, each with when agents read it, as its index lists them. */
const guideTopics = (home: string): readonly GuideTopic[] =>
  Object.entries(quarkGuide({ home }).topics).map(([name, { when }]) => ({ name, when }));

/** One topic's text, as `matter_quark_guide` reads it to agents. */
const guideTopic = (home: string, topic: string) => {
  const guide = quarkGuide({ home });
  return Object.hasOwn(guide.topics, topic)
    ? Effect.succeed(guide.read(topic as keyof typeof guide.topics))
    : Effect.fail(new GuideTopicUnknown());
};

/** Settings → Skills: the person's own skills, a quark's skill read as
 * `matter_skill` reads it, and the guide to building quarks, read-only. */
export function registerSkillsIpc(
  answer: Answers<PersonSkills | ChooserDesk | QuarkStates | Home>["answer"],
) {
  answer("matter.skills.yours", () => PersonSkills.use((skills) => skills.yours));
  answer("matter.skills.quarks", () =>
    Effect.map(publishedState, ({ quarks }) => quarkSkillListings(quarks)),
  );
  answer("matter.skills.guide", () => Effect.map(Home, ({ path }) => guideTopics(path)));
  answer("matter.skills.read", (skill) =>
    skill.kind === "guide"
      ? Effect.flatMap(Home, ({ path }) => guideTopic(path, skill.topic))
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

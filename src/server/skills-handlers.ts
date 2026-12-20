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
import { PersonSkills, SkillGone } from "./person-skills.ts";
import { quarkSkillFolder, quarkSkillListings } from "./quark-skill-listings.ts";
import { listSkillTree, readSkillDocument } from "./skill-files.ts";
import { SkillsSync } from "./skills-sync.ts";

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

/** Settings → Skills: the person's own skills (browse, edit, manage),
 * a quark's skill read as `matter_skill` reads it, and the guide to building
 * quarks, read-only. */
export function registerSkillsIpc(
  answer: Answers<PersonSkills | SkillsSync | ChooserDesk | QuarkStates | Home>["answer"],
) {
  answer("matter.skills.yours", () =>
    Effect.gen(function* () {
      yield* SkillsSync.use((sync) => sync.onActivity);
      return yield* PersonSkills.use((skills) => skills.yours);
    }),
  );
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
    Effect.gen(function* () {
      yield* PersonSkills.use((skills) => skills.remove(name, revision));
      yield* SkillsSync.use((sync) => sync.onActivity);
    }),
  );
  answer("matter.skills.importFolder", () =>
    Effect.gen(function* () {
      const chosen = yield* ChooserDesk.use((desk) =>
        desk.folder({ title: "Import a skill", button: "Import" }),
      );
      if (!chosen) return null;
      const imported = yield* PersonSkills.use((skills) => skills.importFolder(chosen));
      yield* SkillsSync.use((sync) => sync.onActivity);
      return imported;
    }),
  );
  answer("matter.skills.sync", () => SkillsSync.use((sync) => sync.view));
  answer("matter.skills.setSync", (enabled) => SkillsSync.use((sync) => sync.setEnabled(enabled)));
  answer("matter.skills.tree", (source) =>
    Effect.gen(function* () {
      if (source.kind === "personal") {
        return yield* PersonSkills.use((skills) => skills.tree(source.name));
      }
      const { quarks } = yield* publishedState;
      const folder = quarkSkillFolder(quarks, source.quark, source.name);
      if (!folder) return yield* new SkillGone();
      return yield* listSkillTree(folder).pipe(
        Effect.catchTag("SKILL_ENTRY_GONE", () => Effect.fail(new SkillGone())),
      );
    }),
  );
  answer("matter.skills.file", (source, path) =>
    Effect.gen(function* () {
      if (source.kind === "personal") {
        return yield* PersonSkills.use((skills) => skills.file(source.name, path));
      }
      const { quarks } = yield* publishedState;
      const folder = quarkSkillFolder(quarks, source.quark, source.name);
      if (!folder) return yield* new SkillGone();
      return yield* readSkillDocument(folder, path);
    }),
  );
  answer("matter.skills.save", (name, path, revision, text, description) =>
    Effect.gen(function* () {
      const saved = yield* PersonSkills.use((skills) =>
        skills.save(name, path, revision, text, description),
      );
      yield* SkillsSync.use((sync) => sync.onActivity);
      return saved;
    }),
  );
  answer("matter.skills.change", (name, action) =>
    Effect.gen(function* () {
      yield* PersonSkills.use((skills) => skills.change(name, action));
      yield* SkillsSync.use((sync) => sync.onActivity);
    }),
  );
}

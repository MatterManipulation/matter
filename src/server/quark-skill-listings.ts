import type { QuarkSkillListing } from "../contract/skills.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { skillQuarks } from "../sdk/session-quarks.ts";

/** The skills of the quarks whose skills agents get, from main's own
 * manifests: the window's carry none. */
export const quarkSkillListings = (
  quarks: readonly QuarkDescriptor[],
): readonly QuarkSkillListing[] =>
  skillQuarks(quarks).flatMap((quark) =>
    (quark.manifest.skills ?? []).map((skill) => ({
      installation: quark.installation,
      quark: quark.manifest.id,
      name: skill.name,
      description: skill.description,
      fromMatter: quark.source.kind === "matter",
    })),
  );

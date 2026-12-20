import type { QuarkSkillListing } from "../contract/skills.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { skillQuarks } from "../sdk/session-quarks.ts";
import { skillFolder } from "./person-skills.ts";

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

/** Resolves an installed quark's declared skill folder from main's own
 * manifests, never accepting an undeclared name or path escape. */
export const quarkSkillFolder = (
  quarks: readonly QuarkDescriptor[],
  quark: string,
  skill: string,
): string | undefined => {
  const installed = quarks.find((entry) => entry.manifest.id === quark);
  if (!installed?.skillsFolder) return undefined;
  const names = (installed.manifest.skills ?? []).map((entry) => entry.name);
  if (!names.includes(skill)) return undefined;
  return skillFolder(installed.skillsFolder, skill);
};

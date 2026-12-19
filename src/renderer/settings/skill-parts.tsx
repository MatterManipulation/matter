import { IconFrame } from "@matter/ui";
import type { ShownSkill } from "../../contract/skills.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { QuarkIcon } from "../../ui/QuarkIcon.tsx";
import { NavIcon } from "../nav-icon.tsx";

/** A skill Settings → Skills opens in its page: one of the person's own, by
 * its folder's name, a quark's or the guide to building quarks. */
export type OpenedSkill =
  | { readonly kind: "yours"; readonly name: string }
  | Extract<ShownSkill, { kind: "quark" }>
  | { readonly kind: "guide" };

/** The guide agents read before they build or change a quark, listed with
 * the skills that come with Matter. */
export const GUIDE = {
  title: "Building quarks",
  description: "The guide agents read before they build or change a quark.",
} as const;

/** Skills' glyph in Settings' rail: an open book. */
export function SkillsGlyph() {
  return (
    <IconFrame className="matter-nav-icon">
      <path d="M12 7v14M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />
    </IconFrame>
  );
}

/** Import's glyph: into a tray. */
export function ImportGlyph() {
  return (
    <IconFrame>
      <path d="M12 15V3M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5" />
    </IconFrame>
  );
}

/** A quark's own icon, Matter's glyph for quarks where it has none. */
export function QuarkMark({ quark }: { quark: QuarkDescriptor | undefined }) {
  return quark?.iconUrl ? <QuarkIcon url={quark.iconUrl} /> : <NavIcon name="quarks" />;
}

/** An opened skill's name in the page's head, a quark's with its icon. */
export function SkillHeading({
  skill,
  quarks,
}: {
  skill: OpenedSkill;
  quarks: readonly QuarkDescriptor[];
}) {
  if (skill.kind === "guide") return GUIDE.title;
  if (skill.kind === "yours") return skillTitle(skill.name);
  return (
    <>
      <QuarkMark quark={quarks.find((quark) => quark.manifest.id === skill.quark)} />
      {skillTitle(skill.skill)}
    </>
  );
}

import { IconFrame } from "@matter/ui";
import { createContext } from "react";
import type { PersonalSkill, YourSkill } from "../../contract/skills.ts";
import type { AgentEngine } from "../../sdk/agents.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { QuarkIcon } from "../../ui/QuarkIcon.tsx";
import { NavIcon } from "../nav-icon.tsx";

/** A skill Settings → Skills opens in its page: one of the person's own, by
 * its folder's name (`only`: in that agent's own folder), a quark's or the
 * guide to building quarks. `path` is the file of the skill it shows, its
 * `SKILL.md` unless given. */
export type OpenedSkill =
  | {
      readonly kind: "yours";
      readonly name: string;
      readonly only?: AgentEngine;
      readonly path?: string;
    }
  | {
      readonly kind: "quark";
      readonly quark: string;
      readonly skill: string;
      readonly path?: string;
    }
  | { readonly kind: "guide" };

/** How main knows one of the person's skills. */
export const personalSkill = ({ name, only }: Pick<YourSkill, "name" | "only">): PersonalSkill => ({
  kind: "personal",
  name,
  ...(only ? { only } : {}),
});

/** Gives a skill only one agent has to all of them. */
export const USE_WITH_ALL = "Use with all agents";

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

/** The panel after Settings' page, where an opened skill's files go: `place`
 * once it is drawn. */
export const SkillPanel = createContext<
  | {
      readonly place: HTMLElement | null;
      /** Whether the open skill has files for it. Stable. */
      show(shown: boolean): void;
      /** A file was picked: a panel lying over the page is put away. */
      picked(): void;
    }
  | undefined
>(undefined);

/** An opened skill's name in the page's head, a quark's with its icon. */
/** An opened skill's name in words, as a phone's pill says it. */
export const skillHeadingWords = (skill: OpenedSkill): string =>
  skill.kind === "guide"
    ? GUIDE.title
    : skillTitle(skill.kind === "yours" ? skill.name : skill.skill);

export function SkillHeading({
  skill,
  quarks,
}: {
  skill: OpenedSkill;
  quarks: readonly QuarkDescriptor[];
}) {
  if (skill.kind === "guide") return GUIDE.title;
  const title = skillHeadingWords(skill);
  return (
    <>
      {skill.kind === "quark" && (
        <QuarkMark quark={quarks.find((quark) => quark.manifest.id === skill.quark)} />
      )}
      <span className="skill-heading" title={title}>
        {title}
      </span>
    </>
  );
}

import { Button, ListState, Pill, ProblemNotice } from "@matter/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SkillsBridge, YourSkill } from "../../contract/skills.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { skillQuarks } from "../../sdk/session-quarks.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { NavIcon } from "../nav-icon.tsx";
import { toastError } from "../QuarkPage.tsx";
import { useOnTheComputer } from "../shell/connection.tsx";
import { PageActions } from "./Setting.tsx";
import { GuidePage, QuarkSkillPage, YourSkillPage } from "./SkillPage.tsx";
import { GUIDE, ImportGlyph, type OpenedSkill, QuarkMark } from "./skill-parts.tsx";

/** What Teach a skill puts in Matter's message box, the caret after it, for
 * the person to finish: their first message then says what the skill is for.
 * The `teach-a-skill` skill of Matter's skills (`quarks/skills`) takes it from there. */
const TEACH = "Teach a skill: ";

/** The person's own skills as the page last read them. */
type Yours =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly skills: readonly YourSkill[] }
  | { readonly state: "failed"; readonly problem: Problem };

/** A skill of a quark, as the lists show it. */
interface QuarkSkillRow {
  readonly quark: QuarkDescriptor;
  readonly name: string;
  readonly description: string;
}

/** The skills of the quarks whose skills agents get (`skillQuarks`), split
 * by who made the quark: Matter, or anyone else. */
function quarkSkillRows(quarks: readonly QuarkDescriptor[]) {
  const rows = skillQuarks(quarks)
    .flatMap((quark) =>
      (quark.manifest.skills ?? []).map((skill) => ({
        quark,
        name: skill.name,
        description: skill.description,
      })),
    )
    .sort((left, right) => skillTitle(left.name).localeCompare(skillTitle(right.name)));
  return {
    matter: rows.filter((row) => row.quark.source.kind === "matter"),
    others: rows.filter((row) => row.quark.source.kind !== "matter"),
  };
}

/**
 * Settings → Skills: the person's own skills, as tiles after Teach a skill,
 * then the skills of the quarks agents get, Matter's and the person's
 * others', each opened in the same page. The person's own are read as the
 * list shows and as Settings comes into view; the quarks' come with the
 * computer's state.
 */
export function SkillsSettings({
  skills,
  quarks,
  shown,
  opened,
  onOpen,
  onAsk,
  onShowFiles,
  onOpenQuark,
  openExternal,
}: {
  skills: SkillsBridge;
  quarks: readonly QuarkDescriptor[];
  /** Settings is on screen. */
  shown: boolean;
  opened: OpenedSkill | undefined;
  /** Opens a skill in the page, or none for the list. */
  onOpen(skill: OpenedSkill | undefined): void;
  /** Shows Matter's conversation, `draft` in its box. */
  onAsk(draft: string): void;
  onShowFiles(path: string): Promise<void>;
  onOpenQuark(quarkId: string): void;
  openExternal(url: string): void;
}) {
  const onTheComputer = useOnTheComputer();
  const [yours, setYours] = useState<Yours>({ state: "reading" });
  /** Each read's number: only the latest one's answer is shown. */
  const reads = useRef(0);
  const readYours = useCallback(() => {
    reads.current += 1;
    const read = reads.current;
    skills.yours().then(
      (found) => read === reads.current && setYours({ state: "read", skills: found }),
      (cause) => read === reads.current && setYours({ state: "failed", problem: problemOf(cause) }),
    );
  }, [skills]);
  // Read again each time the list shows or a skill opens, and as Settings
  // comes into view: what agents wrote meanwhile shows then.
  const listed = opened === undefined;
  useEffect(() => {
    if (shown) readYours();
  }, [shown, listed, readYours]);

  const [importing, setImporting] = useState(false);
  const importFolder = () => {
    setImporting(true);
    skills
      .importFolder()
      .then((imported) => {
        if (!imported) return;
        readYours();
        onOpen({ kind: "yours", name: imported.name });
      }, toastError)
      .finally(() => setImporting(false));
  };

  /** The removal under way and the one that failed, by the skill's name. */
  const [removing, setRemoving] = useState<string>();
  const [refused, setRefused] = useState<{ name: string; problem: Problem }>();
  const remove = (seen: YourSkill) => {
    setRemoving(seen.name);
    setRefused(undefined);
    skills
      .remove(seen.name, seen.revision)
      .then(
        () => {
          onOpen(undefined);
        },
        (cause) => {
          setRefused({ name: seen.name, problem: problemOf(cause) });
          readYours();
        },
      )
      .finally(() => setRemoving(undefined));
  };

  const rows = quarkSkillRows(quarks);
  if (opened?.kind === "guide") return <GuidePage skills={skills} openExternal={openExternal} />;
  if (opened?.kind === "quark") {
    const row = [...rows.matter, ...rows.others].find(
      (each) => each.quark.manifest.id === opened.quark && each.name === opened.skill,
    );
    return row ? (
      <QuarkSkillPage
        skills={skills}
        quark={row.quark}
        skill={row}
        openExternal={openExternal}
        onOpenQuark={onOpenQuark}
      />
    ) : (
      <ListState>Agents don't get this skill now: its quark is off or was removed.</ListState>
    );
  }
  if (opened?.kind === "yours") {
    if (yours.state === "reading") return <WaitingLine>Reading your skills…</WaitingLine>;
    if (yours.state === "failed")
      return (
        <ListState>
          <ProblemNotice problem={yours.problem} />
        </ListState>
      );
    const skill = yours.skills.find((each) => each.name === opened.name);
    if (!skill) return <ListState>This skill was removed.</ListState>;
    return (
      <YourSkillPage
        skill={skill}
        onTheComputer={onTheComputer}
        removing={removing === skill.name}
        problem={refused?.name === skill.name ? refused.problem : undefined}
        openExternal={openExternal}
        onChange={() => onAsk(`Change my skill “${skillTitle(skill.name)}”: `)}
        onShowFiles={() => void onShowFiles(skill.files).catch(toastError)}
        onRemove={remove}
      />
    );
  }
  return (
    <div className="skills-page">
      {onTheComputer && (
        <PageActions>
          <Button
            size="sm"
            variant="ghost"
            icon={<ImportGlyph />}
            busy={importing}
            onClick={importFolder}
          >
            Import
          </Button>
        </PageActions>
      )}
      <section className="skills-section" aria-labelledby="skills-yours">
        <header className="skills-section-head">
          <h3 id="skills-yours" className="skills-section-title">
            Your skills
          </h3>
          <p className="skills-section-intro">
            Instructions for one kind of work. Agents read one when that work comes up.
          </p>
        </header>
        <div className="skills-tiles">
          <button type="button" className="skills-tile skills-teach" onClick={() => onAsk(TEACH)}>
            <span className="skills-tile-title">
              <NavIcon name="add" />
              Teach a skill
            </span>
            <span className="skills-tile-text">
              Say how you want something done. An agent writes it down.
            </span>
          </button>
          {yours.state === "read" &&
            yours.skills.map((skill) => (
              <button
                key={skill.name}
                type="button"
                className="skills-tile"
                onClick={() => onOpen({ kind: "yours", name: skill.name })}
              >
                <span className="skills-tile-title">{skillTitle(skill.name)}</span>
                {skill.state === "unreadable" ? (
                  <span className="skills-tile-text" data-tone="danger">
                    Matter can't read this skill.
                  </span>
                ) : (
                  skill.description && (
                    <span className="skills-tile-text" title={skill.description}>
                      {skill.description}
                    </span>
                  )
                )}
              </button>
            ))}
        </div>
        {yours.state === "reading" && <WaitingLine>Reading your skills…</WaitingLine>}
        {yours.state === "failed" && (
          <ListState>
            <ProblemNotice problem={yours.problem} />{" "}
            <Button size="sm" onClick={readYours}>
              Try again
            </Button>
          </ListState>
        )}
      </section>
      <QuarkSkills
        id="skills-matter"
        title="Comes with Matter"
        rows={rows.matter}
        guide={() => onOpen({ kind: "guide" })}
        onOpen={onOpen}
      />
      {rows.others.length > 0 && (
        <QuarkSkills
          id="skills-quarks"
          title="From your quarks"
          rows={rows.others}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

/** One group of quarks' skills, in columns: each its quark's icon, its name
 * and when agents use it, cut at two lines with all of it on hover. */
function QuarkSkills({
  id,
  title,
  rows,
  guide,
  onOpen,
}: {
  id: string;
  title: string;
  rows: readonly QuarkSkillRow[];
  /** Opens the guide to building quarks, listed last. */
  guide?: () => void;
  onOpen(skill: OpenedSkill): void;
}) {
  return (
    <section className="skills-section" aria-labelledby={id}>
      <header className="skills-section-head">
        <h3 id={id} className="skills-section-title">
          {title}
          <span className="skills-section-count">{rows.length + (guide ? 1 : 0)}</span>
        </h3>
      </header>
      <div className="skills-rows">
        {rows.map((row) => (
          <button
            key={`${row.quark.installation}/${row.name}`}
            type="button"
            className="skills-row"
            onClick={() => onOpen({ kind: "quark", quark: row.quark.manifest.id, skill: row.name })}
          >
            <QuarkMark quark={row.quark} />
            <span className="skills-row-words">
              <span className="skills-row-name">{skillTitle(row.name)}</span>
              <span className="skills-row-text" title={row.description}>
                {row.description}
              </span>
            </span>
          </button>
        ))}
        {guide && (
          <button type="button" className="skills-row" onClick={guide}>
            <NavIcon name="quarks" />
            <span className="skills-row-words">
              <span className="skills-row-name">{GUIDE.title}</span>
              <span className="skills-row-text">{GUIDE.description}</span>
            </span>
            <Pill size="xs" variant="ghost">
              Guide
            </Pill>
          </button>
        )}
      </div>
    </section>
  );
}

import {
  Button,
  HandRow,
  Icon,
  ListState,
  Pill,
  ProblemNotice,
  useInHand,
  WindowDock,
} from "@matter/ui";
import { useComputerAway } from "@matter/ui/host";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { QuarkSkillListing, SkillsBridge, YourSkill } from "../../contract/skills.ts";
import { AGENT_ENGINE_NAMES, AGENT_ENGINES, type AgentEngine } from "../../sdk/agents.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { skillQuarks } from "../../sdk/session-quarks.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { NavIcon } from "../nav-icon.tsx";
import { toastError } from "../QuarkPage.tsx";
import { useOnTheComputer } from "../shell/connection.tsx";
import { GuidePage } from "./GuidePage.tsx";
import { OnlyHere, useOnlyHereLabel } from "./OnlyHere.tsx";
import { NOTHING_HELD, type OnlyHeld, OnlyIn, sayGiven } from "./OnlyIn.tsx";
import { PageActions, useAwayReason } from "./Setting.tsx";
import { SkillForm } from "./SkillForm.tsx";
import { QuarkSkillPage, YourSkillPage } from "./SkillPage.tsx";
import { SkillSharing, sharingNote, useSkillSharing } from "./SkillSharing.tsx";
import { SKILL_FILE } from "./skill-files.ts";
import { GUIDE, ImportGlyph, type OpenedSkill, personalSkill, QuarkMark } from "./skill-parts.tsx";
import { useReading } from "./use-reading.ts";
import { WhichSheet } from "./WhichSheet.tsx";

/** What Teach a skill puts in Matter's message box, the caret after it, for
 * the person to finish: their first message then says what the skill is for.
 * The `skill-writing` skill of Matter's skills (`quarks/skills`) takes it from there. */
const TEACH = "Teach a skill: ";

/** A skill of a quark, as the lists show it. */
interface QuarkSkillRow {
  readonly quark: QuarkDescriptor;
  readonly name: string;
  readonly description: string;
}

/** The quarks' skills main listed, each beside the quark the page has of
 * it, for its icon and name; one the page doesn't have yet waits for it.
 * Split by who made the quark: Matter, or anyone else. */
function quarkSkillRows(listed: readonly QuarkSkillListing[], quarks: readonly QuarkDescriptor[]) {
  const rows = listed
    .flatMap((skill) => {
      const quark = quarks.find((each) => each.installation === skill.installation);
      return quark ? [{ ...skill, quark }] : [];
    })
    .sort((left, right) => skillTitle(left.name).localeCompare(skillTitle(right.name)));
  return {
    matter: rows.filter((row) => row.fromMatter),
    others: rows.filter((row) => !row.fromMatter),
  };
}

/** What changes which quarks' skills agents get: each such quark, as run. */
const skillQuarksKey = (quarks: readonly QuarkDescriptor[]) =>
  skillQuarks(quarks)
    .map((quark) => `${quark.installation}@${quark.revision}`)
    .sort()
    .join(" ");

/**
 * Settings → Skills: the person's own skills, as tiles after Teach a skill,
 * then the skills of the quarks agents get, Matter's and the person's
 * others', then those only one agent has, each opened in the same page. All
 * are read from main as the
 * list shows and as Settings comes into view; the quarks' also as the quarks
 * whose skills agents get change.
 */
export function SkillsSettings({
  skills,
  quarks,
  shown,
  others,
  opened,
  onOpen,
  onAsk,
  onShowFiles,
  onOpenQuark,
  openExternal,
  onUnsaved,
}: {
  skills: SkillsBridge;
  quarks: readonly QuarkDescriptor[];
  /** Settings is on screen. */
  shown: boolean;
  /** The person has other computers, which could share these. */
  others: boolean;
  opened: OpenedSkill | undefined;
  /** Opens a skill in the page, or none for the list. */
  onOpen(skill: OpenedSkill | undefined): void;
  /** Shows Matter's conversation, `draft` in its box. */
  onAsk(draft: string): void;
  onShowFiles(path: string): Promise<void>;
  onOpenQuark(quarkId: string): void;
  openExternal(url: string): void;
  /** Whether the opened file holds what isn't saved yet: Settings stays on
   * it until it is. Stable, as an atom's setter is. */
  onUnsaved(unsaved: boolean): void;
}) {
  const onTheComputer = useOnTheComputer();
  const hand = useInHand();
  const [yours, readYours] = useReading(useCallback(() => skills.yours(), [skills]));
  const sharing = useSkillSharing(skills, shown, readYours);
  const [quarkSkills, readQuarkSkills] = useReading(useCallback(() => skills.quarks(), [skills]));
  const listed = opened === undefined;
  // Read again each time the list shows or a skill opens, and as Settings
  // comes into view: what agents wrote meanwhile shows then.
  useEffect(() => {
    if (shown) readYours();
  }, [shown, listed, readYours]);
  // Read again as the quarks whose skills agents get change.
  const quarksKey = skillQuarksKey(quarks);
  useEffect(() => {
    if (shown) readQuarkSkills();
  }, [shown, quarksKey, readQuarkSkills]);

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

  const [creating, setCreating] = useState(false);
  // In the hand the bar's one act asks which of the two ways first.
  const [choosing, setChoosing] = useState(false);
  const disabled = useAwayReason();
  const onlyHereLabel = useOnlyHereLabel();
  // In the list once it matters: sharing is on, or there is a computer to
  // share with, since turning it on at either copies every other skill at once.
  // A skill's own page always offers it.
  const offersKeeping = others || (sharing.view?.ok === true && sharing.view.enabled);

  const [busy, setBusy] = useState(false);
  const away = useComputerAway();
  useEffect(() => {
    onUnsaved(busy && !away);
    return () => onUnsaved(false);
  }, [away, busy, onUnsaved]);
  const found =
    opened?.kind === "yours" && yours.state === "read"
      ? yours.value.find((each) => each.name === opened.name && each.only === opened.only)
      : undefined;
  /** The opened skill as last read. One that went, or can't be read, while
   * its file holds what isn't saved keeps its page until that is settled, and
   * one given to all agents until it is read where it is now. */
  const [last, setLast] = useState<YourSkill>();
  if (found && found !== last) setLast(found);

  // The list as the person left it, for when they come back from a skill.
  const [only, setOnly] = useState<Readonly<Partial<Record<AgentEngine, OnlyHeld>>>>({});
  const page = useRef<HTMLDivElement>(null);
  const left = useRef(0);
  const open = (skill: OpenedSkill) => {
    left.current = page.current?.closest(".settings-content")?.scrollTop ?? 0;
    onOpen(skill);
  };
  useLayoutEffect(() => {
    const content = listed && page.current?.closest(".settings-content");
    if (content) content.scrollTop = left.current;
  }, [listed]);

  /** Read, and there is none: the page says what a skill is. */
  const none = yours.state === "read" && yours.value.every((skill) => skill.only);
  const rows = quarkSkillRows(quarkSkills.state === "read" ? quarkSkills.value : [], quarks);
  if (opened?.kind === "guide") return <GuidePage skills={skills} openExternal={openExternal} />;
  if (opened?.kind === "quark") {
    if (quarkSkills.state === "reading") return <WaitingLine>Reading it…</WaitingLine>;
    if (quarkSkills.state === "failed")
      return (
        <ListState>
          <ProblemNotice problem={quarkSkills.problem} />
        </ListState>
      );
    const row = [...rows.matter, ...rows.others].find(
      (each) => each.quark.manifest.id === opened.quark && each.name === opened.skill,
    );
    return row ? (
      <QuarkSkillPage
        key={`${opened.quark}/${opened.skill}`}
        skills={skills}
        quark={row.quark}
        skill={row.name}
        path={opened.path ?? SKILL_FILE}
        onOpen={(path) => onOpen({ ...opened, path })}
        openExternal={openExternal}
        onOpenQuark={onOpenQuark}
      />
    ) : (
      <ListState>Agents don't get this skill now: its quark is off or was removed.</ListState>
    );
  }
  if (opened?.kind === "yours") {
    const held = busy || (yours.state === "read" && yours.again);
    const skill = found ?? (held && last?.name === opened.name ? last : undefined);
    if (!skill) {
      if (yours.state === "failed")
        return (
          <ListState>
            <ProblemNotice problem={yours.problem} />{" "}
            <Button size="sm" onClick={readYours}>
              Try again
            </Button>
          </ListState>
        );
      // One just made or renamed is in the answer on its way.
      if (yours.state === "reading" || yours.again)
        return <WaitingLine>Reading your skills…</WaitingLine>;
      return <ListState>This skill was removed.</ListState>;
    }
    return (
      <YourSkillPage
        key={skill.name}
        skills={skills}
        skill={skill}
        only={opened.only}
        path={opened.path ?? SKILL_FILE}
        sharing={sharing.view}
        onTheComputer={onTheComputer}
        busy={busy}
        onBusy={setBusy}
        onOpen={(path) => onOpen({ ...opened, path })}
        openExternal={openExternal}
        onChanged={readYours}
        onRenamed={(name) => onOpen({ ...opened, name })}
        onRemoved={() => onOpen(undefined)}
        onGiven={() => {
          const { only: _, ...given } = opened;
          onOpen(given);
          sayGiven([skill.name], 0);
        }}
        onAsk={() =>
          onAsk(
            opened.only
              ? `Change my skill “${skillTitle(skill.name)}” in ${AGENT_ENGINE_NAMES[opened.only]}'s own skills folder: `
              : `Change my skill “${skillTitle(skill.name)}”: `,
          )
        }
        onShowFiles={() => void onShowFiles(skill.files).catch(toastError)}
      />
    );
  }
  return (
    <div ref={page} className="skills-page">
      {hand && (
        <WindowDock
          label="Skills"
          lead={{ label: "New skill", quiet: true, disabled, onSelect: () => setChoosing(true) }}
        />
      )}
      <PageActions>
        {!hand && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Icon name="add" />}
            onClick={() => setCreating(true)}
          >
            New skill
          </Button>
        )}
        {onTheComputer && (
          <Button
            size="sm"
            variant="ghost"
            icon={<ImportGlyph />}
            busy={importing}
            onClick={importFolder}
          >
            Import
          </Button>
        )}
      </PageActions>
      {choosing && (
        <WhichSheet
          title="New skill"
          ways={[
            {
              icon: <Icon name="agent" />,
              name: "Ask an agent to write it",
              onSelect: () => onAsk(TEACH),
            },
            {
              icon: <Icon name="pencil" />,
              name: "Write it yourself",
              onSelect: () => setCreating(true),
            },
          ]}
          onClose={() => setChoosing(false)}
        />
      )}
      {creating && (
        <SkillForm
          title="New skill"
          action="Create"
          asksWhen
          onClose={() => setCreating(false)}
          onlyHereLabel={offersKeeping ? onlyHereLabel : undefined}
          onSubmit={async (folder, when, onlyHere) => {
            await skills.change(personalSkill({ name: folder }), {
              kind: "create",
              description: when,
              ...(onlyHere ? { onlyHere } : {}),
            });
            readYours();
            onOpen({ kind: "yours", name: folder });
          }}
        />
      )}
      <section className="skills-section" aria-labelledby="skills-yours">
        <header className="skills-section-head">
          <div>
            <h3 id="skills-yours" className="skills-section-title">
              Your skills
            </h3>
            {(!hand || none) && (
              <p className="skills-section-intro">
                Instructions for one kind of work. Agents read one when that work comes up. New
                conversations always have your latest.
              </p>
            )}
          </div>
          <SkillSharing {...sharing} />
        </header>
        <div className="skills-tiles">
          {!hand && (
            <button type="button" className="skills-tile skills-teach" onClick={() => onAsk(TEACH)}>
              <span className="skills-tile-title">
                <NavIcon name="add" />
                Teach a skill
              </span>
              <span className="skills-tile-text">
                Say how you want something done. An agent writes it down.
              </span>
            </button>
          )}
          {yours.state === "read" &&
            yours.value.map((skill) => {
              if (skill.only) return null;
              const note = sharingNote(sharing.view, skill.name);
              return (
                <div key={skill.name} className="skills-card">
                  <SkillTile
                    name={skillTitle(skill.name)}
                    text={skill.state === "ready" ? skill.description : undefined}
                    wrong={
                      skill.state === "unreadable" ? "Matter can't read this skill." : undefined
                    }
                    note={note}
                    onOpen={() => open({ kind: "yours", name: skill.name })}
                  />
                  {/* In the hand a row is one press: its page has the switch. */}
                  {offersKeeping && !hand && (
                    <OnlyHere
                      skills={skills}
                      sharing={sharing.view}
                      skill={skill}
                      onChanged={readYours}
                    />
                  )}
                </div>
              );
            })}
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
        guide={() => open({ kind: "guide" })}
        onOpen={open}
      />
      {quarkSkills.state === "failed" && (
        <ListState>
          <ProblemNotice problem={quarkSkills.problem} />{" "}
          <Button size="sm" onClick={readQuarkSkills}>
            Try again
          </Button>
        </ListState>
      )}
      {rows.others.length > 0 && (
        <QuarkSkills id="skills-quarks" title="From your quarks" rows={rows.others} onOpen={open} />
      )}
      {yours.state === "read" &&
        AGENT_ENGINES.map((engine) => {
          const own = yours.value.filter((skill) => skill.only === engine);
          return own.length > 0 ? (
            <OnlyIn
              key={engine}
              engine={engine}
              rows={own}
              skills={skills}
              held={only[engine] ?? NOTHING_HELD}
              hold={(next) =>
                setOnly((now) => ({ ...now, [engine]: next(now[engine] ?? NOTHING_HELD) }))
              }
              onOpen={open}
              onGiven={readYours}
            />
          ) : null;
        })}
    </div>
  );
}

/** A skill in the lists, one press to its page. Its description is written for
 * agents and runs long: the hand's row leaves it to the skill's page. */
function SkillTile({
  mark,
  name,
  kind,
  text,
  wrong,
  note,
  onOpen,
}: {
  mark?: ReactNode;
  name: string;
  /** What it is, where it is no skill. */
  kind?: string;
  text?: string | undefined;
  /** Why it can't be used, in its description's place. */
  wrong?: string | undefined;
  /** What else must be known of it. */
  note?: string | undefined;
  onOpen(): void;
}) {
  const hand = useInHand();
  if (hand)
    return (
      <HandRow
        icon={mark}
        name={name}
        value={kind}
        line={wrong ? <span data-tone="danger">{wrong}</span> : note}
        goes
        onClick={onOpen}
      />
    );
  return (
    <button type="button" className="skills-tile" onClick={onOpen}>
      <span className="skills-tile-title">
        {mark}
        <span>{name}</span>
        {kind && (
          <Pill size="xs" variant="ghost">
            {kind}
          </Pill>
        )}
      </span>
      {wrong ? (
        <span className="skills-tile-text" data-tone="danger">
          {wrong}
        </span>
      ) : (
        text && (
          <span className="skills-tile-text" title={kind ? undefined : text}>
            {text}
          </span>
        )
      )}
      {note && <span className="skills-share-note">{note}</span>}
    </button>
  );
}

/** Quark skills use the same tiles as personal skills, with their source icon. */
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
        </h3>
      </header>
      <div className="skills-tiles">
        {rows.map((row) => (
          <SkillTile
            key={`${row.quark.installation}/${row.name}`}
            mark={<QuarkMark quark={row.quark} />}
            name={skillTitle(row.name)}
            text={row.description}
            onOpen={() => onOpen({ kind: "quark", quark: row.quark.manifest.id, skill: row.name })}
          />
        ))}
        {guide && (
          <SkillTile
            mark={<NavIcon name="quarks" />}
            name={GUIDE.title}
            kind="Guide"
            text={GUIDE.description}
            onOpen={guide}
          />
        )}
      </div>
    </section>
  );
}

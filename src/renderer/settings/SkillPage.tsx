import { Button, ConfirmModal, Icon, ProblemNotice, SettingRow, SettingsCard } from "@matter/ui";
import { ConversationMarkdown } from "@matter/ui/host";
import { type ReactNode, useEffect, useState } from "react";
import type {
  GuideTopic,
  ShownSkill,
  SkillsBridge,
  SkillsSyncView,
  YourSkill,
} from "../../contract/skills.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { type Problem, problemOf } from "../../sdk/errors.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { GuideRow } from "./GuideRow.tsx";
import { sharingNote } from "./SkillSharing.tsx";
import { GUIDE } from "./skill-parts.tsx";

/** What an opened skill's page says it is in place of its text while that
 * can't be shown: being read, or why it can't be. */
type Text =
  | { readonly state: "reading" }
  | { readonly state: "read"; readonly text: string }
  | { readonly state: "failed"; readonly problem: Problem };

/** An opened skill: what it tells agents, the larger column, beside when
 * they use it and what the person can do with it; stacked when narrow, when
 * first. */
function SkillLayout({
  when,
  body,
  bodyTitle = "What it tells them",
  rows = false,
  acts,
}: {
  when: ReactNode;
  body: ReactNode;
  bodyTitle?: string;
  /** `body` is rows that reach the card's edges, not text set inside it. */
  rows?: boolean;
  acts?: ReactNode;
}) {
  return (
    <div className="skill-page">
      <div className="skill-page-grid">
        <div className="skill-page-when">
          <SettingsCard title="When agents use it">
            <p className="skill-when">{when}</p>
          </SettingsCard>
        </div>
        <div className="skill-page-body">
          <SettingsCard title={bodyTitle}>
            {rows ? body : <div className="skill-body">{body}</div>}
          </SettingsCard>
        </div>
        {acts && <div className="skill-page-acts">{acts}</div>}
      </div>
    </div>
  );
}

/** A skill's text as a person reads it: its Markdown drawn as text. */
function SkillText({ text, openExternal }: { text: string; openExternal(url: string): void }) {
  return text ? (
    <ConversationMarkdown text={text} onOpenLink={openExternal} />
  ) : (
    <p className="skill-quiet">It says nothing yet.</p>
  );
}

/** What a quark's skill or the guide tells agents, read as it opens: a page
 * opened for another meanwhile never shows this one's answer. */
function useShownText(skills: SkillsBridge, skill: ShownSkill): Text {
  const key = JSON.stringify(skill);
  const [text, setText] = useState<{ key: string; text: Text }>({
    key,
    text: { state: "reading" },
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` names `skill` by what it holds.
  useEffect(() => {
    let current = true;
    setText({ key, text: { state: "reading" } });
    skills.read(skill).then(
      (read) => current && setText({ key, text: { state: "read", text: read } }),
      (cause) => current && setText({ key, text: { state: "failed", problem: problemOf(cause) } }),
    );
    return () => {
      current = false;
    };
  }, [skills, key]);
  return text.key === key ? text.text : { state: "reading" };
}

function ShownText({ text, openExternal }: { text: Text; openExternal(url: string): void }) {
  if (text.state === "reading") return <WaitingLine>Reading it…</WaitingLine>;
  if (text.state === "failed") return <ProblemNotice problem={text.problem} />;
  return <SkillText text={text.text} openExternal={openExternal} />;
}

/** A skill of a quark the person has: what it tells agents, and the quark it
 * comes with, a press from that quark's page. */
export function QuarkSkillPage({
  skills,
  quark,
  skill,
  openExternal,
  onOpenQuark,
}: {
  skills: SkillsBridge;
  quark: QuarkDescriptor;
  skill: { readonly name: string; readonly description: string };
  openExternal(url: string): void;
  onOpenQuark(quarkId: string): void;
}) {
  const text = useShownText(skills, { kind: "quark", quark: quark.manifest.id, skill: skill.name });
  const { title } = quark.manifest;
  return (
    <SkillLayout
      when={skill.description}
      body={<ShownText text={text} openExternal={openExternal} />}
      acts={
        <SettingsCard>
          <SettingRow
            stacked
            name={`Comes with ${title}`}
            description={`It changes when ${title} updates. Turn ${title} off and agents no longer get it.`}
          >
            <Button size="sm" variant="ghost" onClick={() => onOpenQuark(quark.manifest.id)}>
              {`${title}'s page`}
            </Button>
          </SettingRow>
        </SettingsCard>
      }
    />
  );
}

/** One topic of the guide, read as it opens. */
function GuideTopicText({
  skills,
  topic,
  openExternal,
}: {
  skills: SkillsBridge;
  topic: string;
  openExternal(url: string): void;
}) {
  const text = useShownText(skills, { kind: "guide", topic });
  return (
    <div className="skill-body">
      <ShownText text={text} openExternal={openExternal} />
    </div>
  );
}

/** The guide agents read before they build or change a quark: a row for
 * each topic, with when agents read it, opening its text in place. */
export function GuidePage({
  skills,
  openExternal,
}: {
  skills: SkillsBridge;
  openExternal(url: string): void;
}) {
  const [topics, setTopics] = useState<
    | { readonly state: "reading" }
    | { readonly state: "read"; readonly topics: readonly GuideTopic[] }
    | { readonly state: "failed"; readonly problem: Problem }
  >({ state: "reading" });
  useEffect(() => {
    let current = true;
    skills.guide().then(
      (read) => current && setTopics({ state: "read", topics: read }),
      (cause) => current && setTopics({ state: "failed", problem: problemOf(cause) }),
    );
    return () => {
      current = false;
    };
  }, [skills]);
  return (
    <SkillLayout
      when={GUIDE.description}
      bodyTitle="Topics"
      rows
      body={
        topics.state === "reading" ? (
          <div className="skill-body">
            <WaitingLine>Reading it…</WaitingLine>
          </div>
        ) : topics.state === "failed" ? (
          <div className="skill-body">
            <ProblemNotice problem={topics.problem} />
          </div>
        ) : (
          topics.topics.map(({ name, when }) => (
            <GuideRow
              key={name}
              title={
                <span className="skill-topic">
                  <span className="skill-topic-name">{skillTitle(name)}</span>
                  <span className="skill-topic-when">{when}</span>
                </span>
              }
            >
              <GuideTopicText skills={skills} topic={name} openExternal={openExternal} />
            </GuideRow>
          ))
        )
      }
    />
  );
}

/** One of the person's own skills: what it tells agents, and changing it
 * with an agent, showing its files and removing it, after a confirmation, as
 * the person saw it. */
export function YourSkillPage({
  skill,
  sharing,
  onTheComputer,
  removing,
  problem,
  openExternal,
  onChange,
  onShowFiles,
  onRemove,
}: {
  skill: YourSkill;
  sharing: SkillsSyncView | undefined;
  /** Show files acts on the computer's own desktop: only there. */
  onTheComputer: boolean;
  removing: boolean;
  /** Why the last removal failed, if it did. */
  problem: Problem | undefined;
  openExternal(url: string): void;
  onChange(): void;
  onShowFiles(): void;
  /** Removes the skill as the confirmation showed it. */
  onRemove(seen: YourSkill): void;
}) {
  const [asking, setAsking] = useState<YourSkill>();
  const title = skillTitle(skill.name);
  const note = sharingNote(sharing, skill.name);
  const ready = skill.state === "ready";
  return (
    <SkillLayout
      when={
        !ready ? (
          <span className="skill-quiet">Matter can't read this skill.</span>
        ) : (
          (skill.description ?? <span className="skill-quiet">It doesn't say.</span>)
        )
      }
      body={
        ready ? (
          <SkillText text={skill.body} openExternal={openExternal} />
        ) : (
          <p className="skill-quiet">
            Its instructions are missing or can't be opened. An agent can fix it.
          </p>
        )
      }
      acts={
        <>
          <Button fill icon={<Icon name="agent" />} onClick={onChange}>
            Change it with an agent
          </Button>
          <div className="skill-acts-foot">
            {onTheComputer && (
              <Button size="sm" variant="ghost" icon={<Icon name="folder" />} onClick={onShowFiles}>
                Show files
              </Button>
            )}
            <Button size="sm" variant="danger" busy={removing} onClick={() => setAsking(skill)}>
              {removing ? "Removing…" : "Remove"}
            </Button>
          </div>
          <ProblemNotice problem={problem} />
          <p className="skill-note">Agents get a change in their next conversation.</p>
          {note && <p className="skill-note">{note}</p>}
          {skill.claudeHasOwn && (
            <p className="skill-note">
              Claude reads its own skill of this name, in its own skills folder, not this one.
            </p>
          )}
          {asking && (
            <ConfirmModal
              title={`Remove ${title}?`}
              destructive
              confirmLabel="Remove"
              onCancel={() => setAsking(undefined)}
              onConfirm={() => {
                setAsking(undefined);
                onRemove(asking);
              }}
              body={
                <p className="confirm-rows-summary">
                  {asking.linked
                    ? "Agents no longer get it. Its folder is a link: the link goes, and what it leads to stays."
                    : note
                      ? "Matter deletes this local folder. A shared copy on another computer may come back."
                      : sharing?.ok && sharing.enabled
                        ? "Matter deletes this folder here and removes the shared skill from your other computers when they connect."
                        : "Agents no longer get it, and its folder is deleted."}
                </p>
              }
            />
          )}
        </>
      }
    />
  );
}

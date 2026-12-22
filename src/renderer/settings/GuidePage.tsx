import { ProblemNotice, SettingsCard } from "@matter/ui";
import { ConversationMarkdown } from "@matter/ui/host";
import { useCallback, useEffect } from "react";
import type { SkillsBridge } from "../../contract/skills.ts";
import { skillTitle } from "../../sdk/skill-file.ts";
import { WaitingLine } from "../../ui/waiting.tsx";
import { GuideRow } from "./GuideRow.tsx";
import { GUIDE } from "./skill-parts.tsx";
import { useReading } from "./use-reading.ts";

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
  const [text, read] = useReading(
    useCallback(() => skills.read({ kind: "guide", topic }), [skills, topic]),
  );
  useEffect(read, [read]);
  return (
    <div className="skill-body">
      {text.state === "reading" ? (
        <WaitingLine>Reading it…</WaitingLine>
      ) : text.state === "failed" ? (
        <ProblemNotice problem={text.problem} />
      ) : (
        <ConversationMarkdown text={text.value} onOpenLink={openExternal} />
      )}
    </div>
  );
}

/** The guide agents read before they build or change a quark: a row for each
 * topic, with when agents read it, opening its text in place. Beside them,
 * when agents use the guide; stacked when narrow, when first. */
export function GuidePage({
  skills,
  openExternal,
}: {
  skills: SkillsBridge;
  openExternal(url: string): void;
}) {
  const [topics, read] = useReading(useCallback(() => skills.guide(), [skills]));
  useEffect(read, [read]);
  return (
    <div className="skill-page">
      <div className="skill-page-grid">
        <div className="skill-page-when">
          <SettingsCard title="When agents use it">
            <p className="skill-when">{GUIDE.description}</p>
          </SettingsCard>
        </div>
        <div className="skill-page-body">
          <SettingsCard title="Topics">
            {topics.state === "reading" ? (
              <div className="skill-body">
                <WaitingLine>Reading it…</WaitingLine>
              </div>
            ) : topics.state === "failed" ? (
              <div className="skill-body">
                <ProblemNotice problem={topics.problem} />
              </div>
            ) : (
              topics.value.map(({ name, when }) => (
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
            )}
          </SettingsCard>
        </div>
      </div>
    </div>
  );
}

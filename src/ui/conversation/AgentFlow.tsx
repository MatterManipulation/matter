import { type ReactElement, useContext, useEffect } from "react";
import { firstLine } from "../../sdk/turn-answer.ts";
import { Icon } from "../icons.tsx";
import { keyed } from "./Diff.tsx";
import type { AnswerEntry, AskedEntry, Part } from "./flow-types.ts";
import { MarkdownText } from "./markdown/MarkdownText.tsx";
import { Chevron, Glyph, Sign } from "./marks.tsx";
import { PageView } from "./PageView.tsx";
import { PlanCard } from "./PlanCard.tsx";
import { QuestionJournal, questionAsker } from "./question-asker.ts";
import { answeredWords, askedLines } from "./requests.ts";
import { SubagentRun } from "./SubagentRows.tsx";
import { CardRow, WorkRun } from "./ToolRows.tsx";
import { EntryDetailsContext, FindFold, SubagentJournal, useOpen } from "./transcript-context.tsx";

/** Parts as they read in order, one under another. Thinking reads only where
 * it is asked for (`opened`), inside its counted work line while a turn runs. What the person chose not to see of the work stays out
 * (`shownParts`). `streaming` is the part whose words are still arriving.
 * `plan` is the turn's plan, keyed, drawn before the part at its index
 * (`planAt`): every part keeps its element and place among its siblings
 * whether or not it is there, so words being selected as a turn ends stay
 * selected. */
export function AgentFlow({
  parts,
  opened = false,
  streaming,
  thinking,
  readOnly = false,
  live = false,
  plan,
}: {
  parts: readonly Part[];
  /** The person opened what it draws, a fold's steps: its thinking reads. */
  opened?: boolean;
  streaming?: string | undefined;
  thinking?: string | undefined;
  /** The agent is read-only: its plans' Implement says so first. */
  readOnly?: boolean;
  live?: boolean;
  plan?: { at: number; element: ReactElement } | undefined;
}) {
  const drawn = parts.map((part, index) =>
    part.kind === "thought" && !opened ? null : (
      <PartView
        key={part.key}
        part={part}
        streaming={part.key === streaming}
        thinking={part.key === thinking}
        readOnly={readOnly}
        working={live && index === parts.length - 1}
      />
    ),
  );
  return plan ? [...drawn.slice(0, plan.at), plan.element, ...drawn.slice(plan.at)] : drawn;
}

function PartView({
  part,
  streaming,
  thinking,
  readOnly,
  working,
}: {
  part: Part;
  streaming: boolean;
  thinking: boolean;
  readOnly: boolean;
  working: boolean;
}) {
  switch (part.kind) {
    case "text":
      return (
        <div className="conversation-prose" data-entry={part.key}>
          <MarkdownText text={part.text} record={part.key} streaming={streaming} />
          {streaming && <span className="conversation-cursor" />}
        </div>
      );
    case "thought":
      // Its reasoning opens from one quiet word; the model's own sentences are inside.
      return (
        <Thought
          text={part.text}
          record={part.key}
          ids={part.ids}
          title="Thinking"
          working={thinking}
        />
      );
    // A call alone draws as the run it starts once another follows (keyed
    // alike, `foldParts`), so it stays the same row as the run grows.
    case "tool":
      return <WorkRun parts={[part]} working={working} />;
    case "tools":
      return <WorkRun parts={part.parts} working={working} />;
    case "subagents":
      return <SubagentRun calls={part.calls} />;
    case "page":
      return <PageView page={part.page} />;
    case "card":
      return <CardRow row={part.row} />;
    case "proposal":
      return <PlanCard proposal={part.proposal} readOnly={readOnly} />;
    case "answer":
      return <Answered answer={part.answer} entry={part.key} />;
    case "asked":
      return <Asked asked={part.asked} />;
  }
}

/** What the agent asked the person and how they answered, in the words they
 * read and gave: it stands where the call that asked would. */
function Asked({ asked }: { asked: AskedEntry }) {
  const original = useContext(QuestionJournal);
  const journal = useContext(SubagentJournal);
  const who = questionAsker(asked, original ?? journal);
  return (
    <div className="conversation-asked" data-entry={asked.id}>
      {who && (
        <p>
          <span className="conversation-asked-question">{who} asked</span>
        </p>
      )}
      {keyed(askedLines(asked), (line) => line.asked).map(({ key, item }) => (
        <p key={key}>
          <Icon name="question" className="conversation-asked-icon" />
          <span className="conversation-asked-question">{item.asked}</span>
          {item.replied && <span className="conversation-asked-reply">{item.replied}</span>}
        </p>
      ))}
    </div>
  );
}

/** How the person answered an approval apart from a step, in a word, where
 * that changed what happened, and the reason they gave a decline. */
function Answered({ answer, entry }: { answer: AnswerEntry; entry?: string }) {
  const words = answeredWords(answer);
  // Allowed once, it is a step like any other: nothing to say but a reason given.
  if (words === undefined && !answer.note) return null;
  return (
    <p className="conversation-answered" data-entry={entry}>
      {words}
      {words && " "}
      {answer.note && <q className="conversation-answered-note">{answer.note}</q>}
    </p>
  );
}

/** The agent's thinking, as its engine summarized it: a step's row with its
 * first line, which opens to the whole of it in the words' own ink. */
export function Thought({
  text,
  record,
  ids,
  title,
  working = false,
}: {
  text: string;
  record: string;
  ids?: readonly string[];
  title?: string;
  working?: boolean;
}) {
  const [open, setOpen] = useOpen(`thought:${record}`, () => false);
  const details = useContext(EntryDetailsContext);
  const memberIds = ids ?? [record];
  const trimmedIds = details ? memberIds.filter((id) => details.trimmed.has(id)) : [];
  const isTrimmed = trimmedIds.length > 0;
  const detailFailure = details
    ? trimmedIds.map((id) => details.failed.get(id)).find((msg) => msg !== undefined)
    : undefined;
  const toLoad = details
    ? trimmedIds.filter((id) => !details.loading.has(id) && !details.failed.has(id))
    : [];
  const toLoadKey = toLoad.join("\0");
  useEffect(() => {
    if (open && toLoadKey) void details?.load(toLoadKey.split("\0"));
  }, [open, toLoadKey, details]);
  return (
    <div className="conversation-tool conversation-thought" data-entry={record}>
      <button
        type="button"
        className="conversation-tool-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {working ? <Sign working /> : <Glyph kind="think" />}
        <span className="conversation-tool-title">{title ?? (firstLine(text) || "Thought")}</span>
        <Chevron direction="right" />
      </button>
      <FindFold foldKey={`thought:${record}`} open={open} className="conversation-thought-text">
        {isTrimmed ? (
          detailFailure ? (
            <div className="conversation-tool-body">
              <span className="conversation-tool-label">{detailFailure}</span>
              <button
                type="button"
                className="conversation-details"
                onClick={() => void details?.load(trimmedIds)}
              >
                Try again
              </button>
            </div>
          ) : (
            <span className="conversation-tool-label">Loading…</span>
          )
        ) : (
          <MarkdownText text={text} record={record} />
        )}
      </FindFold>
    </div>
  );
}

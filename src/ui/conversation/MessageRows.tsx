// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx

import {
  type CSSProperties,
  memo,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { EndedTask } from "../../sdk/agent-entries.ts";
import { capitalized } from "../../sdk/agent-stamp.ts";
import type { AgentAttachment as Attachment } from "../../sdk/attachments.ts";
import type { ToolCard as KeptCard } from "../../sdk/cards.ts";
import { type ContextItem, contextTitle } from "../../sdk/context-items.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import type { GluonRef } from "../../sdk/gluons.ts";
import { firstLine } from "../../sdk/turn-answer.ts";
import { GluonRows } from "../gluons/GluonRows.tsx";
import { Icon } from "../icons.tsx";
import { QuarkIcon } from "../QuarkIcon.tsx";
import { relativeTime, useNow } from "../relative-time.ts";
import { Tooltip } from "../Tooltip.tsx";
import { SentAttachments } from "./attachments.tsx";
import { ConversationHostContext } from "./host.ts";
import { MarkdownText } from "./markdown/MarkdownText.tsx";
import { Chevron, Glyph, MatterSign, StepIcon } from "./marks.tsx";
import type { ConversationActivity } from "./Transcript.tsx";
import { type StepOwner, stepOf } from "./tool-steps.ts";
import { FindFold, Finding, useOpen } from "./transcript-context.tsx";
import { HeldByLimit } from "./turn-actions.tsx";
import type { JournalMessage } from "./types.ts";
import { servedStep, taskLine } from "./work-sentences.ts";

export type Delivery = JournalMessage["delivery"];

export type Sender = NonNullable<JournalMessage["quark"]>;

/** An answer's first words, as a control on it is named by: no two read alike. */
export const opening = (text: string) => {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 48 ? `${line.slice(0, 47)}…` : line;
};

/** When an entry was written, said quietly; nothing for a message not written yet. */
export function Time({ at }: { at: number | undefined }) {
  const now = useNow();
  if (at === undefined) return null;
  return (
    <time className="conversation-time" dateTime={new Date(at).toISOString()}>
      {relativeTime(at, now)}
    </time>
  );
}

/** Whether a message went into a turn that still runs. */
export function wentIntoRunning(
  delivery: Delivery,
  active: ConversationActivity | undefined,
): boolean {
  return (
    delivery.state === "accepted" && delivery.steered === true && active?.turn === delivery.turn
  );
}

/** One of the person's messages, in a quiet bubble. It is faded only while it
 * waits for its turn. When it was sent, and that it was delivered into a
 * running answer, show as the person points at it; a doubt about it, or
 * that it never went, shows always. A message taller than eight lines folds
 * to them, and opens whole on asking. Drawn again only when it changes, as
 * every row is, not on each word streamed into the answer after it. */
export const UserMessage = memo(function UserMessage({
  row,
  sender,
  text,
  attachments,
  context,
  gluons,
  delivery,
  delivered = false,
  waiting = false,
  at,
  schedule,
  showSource,
  back,
  waitsOnAgent = false,
  waitsForTurn = false,
  heldByLimit = false,
  heldByCutOff = false,
}: {
  /** Steered into the running turn, its agent hasn't gone on from it yet:
   * dimmed, with a clock, until it has or Send now sends it. */
  waitsOnAgent?: boolean;
  /** Next in the queue while a turn runs that couldn't take it in: it says
   * when it goes, since nothing else shows that it will. */
  waitsForTurn?: boolean;
  /** The first a usage limit holds, with no turn running: it says so, with Send now. */
  heldByLimit?: boolean;
  /** Held behind an interrupted turn waiting for the person to press Continue. */
  heldByCutOff?: boolean;
  /** Brings a quote's source into view, opened: false when the conversation no longer holds it. */
  showSource(entry: string): boolean | Promise<boolean>;
  /** Its row, where the conversation scrolls to once it is sent. */
  row?: string;
  /** Another agent that sent this message (Lead or a starting subagent):
   * drawn as a bubble with a sender and time line over it, distinct from the person's own. */
  sender?: string;
  text: string;
  /** The schedule that sent it for the person. */
  schedule?: string;
  attachments?: readonly Attachment[];
  /** The files, links and passages it carries, by name. */
  context?: readonly ContextItem[];
  /** Quarks' live items it carries, drawn as they are now. */
  gluons?: readonly GluonRef[];
  delivery?: Delivery;
  /** It went into a turn that still runs. */
  delivered?: boolean;
  waiting?: boolean;
  at?: number;
  /** It was refused, or Stop may have come before its agent read it
   * (`maybeUnread`), and how it goes back into the box, where there is one. */
  back?: {
    message: JournalMessage;
    putBack?(message: JournalMessage): Promise<Problem | undefined>;
  };
}) {
  const showMeta =
    !sender ||
    delivered ||
    waitsOnAgent ||
    waitsForTurn ||
    heldByLimit ||
    heldByCutOff ||
    delivery?.state === "unknown" ||
    delivery?.state === "dropped";
  const body = (
    <>
      {sender && (
        <div className="conversation-user-from">
          <span className="conversation-user-sender" title={sender}>
            {sender}
          </span>
          <Time at={at} />
        </div>
      )}
      {schedule && <h3 className="conversation-user-schedule">{schedule}</h3>}
      {context && <SentContext context={context} showSource={showSource} />}
      {/* Markdown as the box showed it, drawn as answers are, and under it
          the files it carried, in the same bubble. */}
      {(text.trim() || attachments) && (
        <UserBubble id={row}>
          {text.trim() && <MarkdownText text={text} record={row} />}
          {attachments && (
            <div className="conversation-user-carried">
              <SentAttachments attachments={attachments} />
            </div>
          )}
        </UserBubble>
      )}
      {/* The live items it carried, under the bubble and outside its fold:
          a card of one line each, opening beside at a press. */}
      {gluons && (
        <div className="conversation-user-held">
          <GluonRows gluons={gluons} label="Gluons" />
        </div>
      )}
      {showMeta && (
        <div className="conversation-user-meta">
          {(!sender || delivered) && (
            <span className="conversation-user-quiet">
              {!sender && <Time at={at} />}
              {delivered && <span>Delivered</span>}
            </span>
          )}
          {waitsOnAgent && (
            <Icon name="clock" className="conversation-user-clock" label="Waiting" />
          )}
          {waitsForTurn && <span>Sends when this turn ends</span>}
          {heldByLimit && <HeldByLimit />}
          {heldByCutOff && !heldByLimit && <span>Waiting until you continue</span>}
          {delivery?.state === "unknown" && (
            <span data-tone="warn">May not have reached the agent. Not sent again.</span>
          )}
          <Undelivered delivery={delivery} />
        </div>
      )}
      {back && <GiveBack {...back} />}
    </>
  );
  if (sender)
    return (
      <section
        className="conversation-user"
        aria-label={`Message from ${sender}`}
        data-from="agent"
        data-row={row}
        data-entry={row}
        data-waiting={waiting || waitsOnAgent ? "" : undefined}
      >
        {body}
      </section>
    );
  return (
    <div
      className="conversation-user"
      data-row={row}
      data-entry={row}
      data-waiting={waiting || waitsOnAgent ? "" : undefined}
    >
      {body}
    </div>
  );
});

/** The files, links and quotes a sent message carried, by name, whoever
 * sent it: a quote opens its source where the conversation still holds it. */
function SentContext({
  context,
  showSource,
}: {
  context: readonly ContextItem[];
  showSource?: ((entry: string) => boolean | Promise<boolean>) | undefined;
}) {
  return (
    <ul className="conversation-attached" aria-label="Quotes, files and links">
      {context.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a sent message's items never move, and two can be alike
        <li key={index} className="conversation-attachment">
          {item.kind === "text" && item.source && showSource ? (
            <QuoteSource text={item.text} source={item.source} show={showSource} />
          ) : (
            <span className="conversation-attachment-name">{contextTitle(item)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A message's bubble, folded to eight lines when it is taller, with a fade
 * where it is cut and Show full message under it. */
function UserBubble({ id, children }: { id: string | undefined; children: ReactNode }) {
  const [whole, setWhole] = useOpen(`message:${id}`, () => false);
  const [tall, setTall] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bubble.current;
    if (!element) return;
    // Shown whole (the person opened it, or Find did), it is folded for the
    // measure alone, before anything is drawn: a short message that Find
    // opened has nothing to show less of. Measured again at every width,
    // whole or folded: a row is first laid out narrower than it ends up.
    const measure = () => {
      if (whole) element.setAttribute("data-folded", "");
      setTall(element.scrollHeight > element.clientHeight + 1);
      if (whole) element.removeAttribute("data-folded");
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => resized.disconnect();
  }, [whole]);
  return (
    <>
      <div
        ref={bubble}
        data-find-fold={`message:${id}`}
        className="conversation-user-text"
        data-folded={!whole ? "" : undefined}
        data-cut={tall && !whole ? "" : undefined}
      >
        {children}
      </div>
      {tall && (
        <button
          type="button"
          className="conversation-user-more"
          aria-expanded={whole}
          onClick={() => setWhole(!whole)}
        >
          {whole ? "Show less" : "Show full message"}
        </button>
      )}
    </>
  );
}

/** Said under one of the person's messages that was refused, with why, or
 * that Stop may have come before its agent read: Edit, a pencil, puts it
 * into the box whole, to change and send again or delete, and leaves it here. */
function GiveBack({
  message,
  putBack,
}: {
  message: JournalMessage;
  putBack?(message: JournalMessage): Promise<Problem | undefined>;
}) {
  const [putting, setPutting] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const { delivery } = message;
  return (
    <div className="conversation-user-back">
      {delivery.state === "rejected" ? (
        <span data-tone="danger">
          {delivery.reason ? `Not delivered: ${delivery.reason}` : "Not delivered"}
        </span>
      ) : (
        <span>You pressed Stop, maybe before the agent read this</span>
      )}
      {putBack && (
        <Tooltip label="Edit">
          <button
            type="button"
            className="conversation-user-edit"
            disabled={putting}
            onClick={async () => {
              setPutting(true);
              setProblem(undefined);
              setProblem(await putBack(message));
              setPutting(false);
            }}
          >
            <Glyph kind="edit" />
          </button>
        </Tooltip>
      )}
      {problem && (
        <span role="alert" data-tone="danger">
          {problemLine(problem)}
        </span>
      )}
    </div>
  );
}

/** A passage the person quoted, as its first line: pressed, it brings the
 * answer it came from into view, opened, or says that answer is gone. */
function QuoteSource({
  text,
  source,
  show,
}: {
  text: string;
  source: string;
  show(entry: string): boolean | Promise<boolean>;
}) {
  const [says, setSays] = useState<string>();
  const ask = () => {
    const shown = show(source);
    if (typeof shown === "boolean")
      return setSays(shown ? undefined : "Its answer is no longer in the conversation.");
    setSays("Loading earlier…");
    void shown.then((found) => setSays(found ? undefined : "Its answer couldn't be loaded."));
  };
  return (
    <>
      <button type="button" className="conversation-quote-source" onClick={ask}>
        {text.trim().split("\n")[0]}
      </button>
      {says && <span role="status">{says}</span>}
    </>
  );
}

/** What a quark told the agent: an event across the conversation, the
 * quark's icon and title to the agent's name on a divider, its words under
 * it, so it reads as Matter's doing, never the person's words or the agent's.
 * What it passed on from another agent names that agent first (`writer`,
 * in Matter's words, as the quark said it), then, quietly, the quark. What
 * came with it shows as it does under a person's message. */
export const QuarkMessage = memo(function QuarkMessage({
  id,
  quark,
  writer,
  iconUrl,
  agent,
  text,
  context,
  gluons,
  showSource,
  delivery,
  waiting = false,
  at,
}: {
  /** The files, links and passages it carries, by name. */
  context?: readonly ContextItem[] | undefined;
  /** Quarks' live items it carries, drawn as they are now. */
  gluons?: readonly GluonRef[] | undefined;
  showSource?: ((entry: string) => boolean | Promise<boolean>) | undefined;
  id: string;
  quark: Sender;
  writer?: string | undefined;
  iconUrl: string | undefined;
  /** The agent it went to, where its conversation names one: Matter's own
   * by its engine; a quark's one agent never. */
  agent: string | undefined;
  text: string;
  delivery?: Delivery;
  waiting?: boolean;
  at?: number;
}) {
  const from = writer ? capitalized(writer) : quark.title;
  return (
    <section
      className="conversation-quark"
      aria-label={writer ? `From ${writer}, via ${quark.title}` : `From ${quark.title}`}
      data-row={id}
      data-waiting={waiting ? "" : undefined}
    >
      <header>
        {iconUrl && <QuarkIcon url={iconUrl} />}
        <span className="conversation-quark-from" title={writer ? from : undefined}>
          {from}
        </span>
        {/* The writer is the quark's word, as its text is: the quark that
            passed it on stays named beside it. */}
        {writer && <span className="conversation-quark-via">via {quark.title}</span>}
        {agent && (
          <>
            <span aria-hidden="true">→</span>
            <span>{agent}</span>
          </>
        )}
        <Time at={at} />
      </header>
      {context && <SentContext context={context} showSource={showSource} />}
      <PassingWords id={id} name={from} text={text} />
      {gluons && (
        <div className="conversation-user-held">
          <GluonRows gluons={gluons} label="Gluons" />
        </div>
      )}
      {delivery?.state === "unknown" && (
        <span data-tone="warn">May not have reached the agent</span>
      )}
      <Undelivered delivery={delivery} />
    </section>
  );
});

/** What one agent wrote to another, or to all here: who, to whom, each by
 * the name the person knows, and its words as written, apart from what each
 * answers. */
export const AgentMessage = memo(function AgentMessage({
  id,
  text,
  from,
  to,
  delivery,
  waiting = false,
  at,
}: {
  id: string;
  text: string;
  from: Extract<JournalMessage["from"], { kind: "agent" }>;
  /** The agent it went to, by name; none where it went to all here. */
  to?: string | undefined;
  delivery?: Delivery;
  waiting?: boolean;
  at?: number;
}) {
  // Agents talk among themselves at length: the person sees one line of it
  // and opens what they want to read.
  const key = `message:${id}`;
  const [open, setOpen] = useOpen(key, () => false);
  return (
    <section
      className="conversation-agent-message"
      aria-label={to ? `${from.name} to ${to}` : from.name}
      data-row={id}
      data-waiting={waiting ? "" : undefined}
      data-open={open ? "" : undefined}
    >
      <button
        type="button"
        className="conversation-agent-message-who"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="conversation-author">{from.name}</span>
        {to && (
          <>
            <span aria-hidden="true">→</span>
            <span className="conversation-author">{to}</span>
          </>
        )}
        {!open && <span className="conversation-agent-message-line">{firstLine(text)}</span>}
        <Time at={at} />
      </button>
      <FindFold foldKey={key} open={open} className="conversation-agent-message-text">
        <MarkdownText text={text} record={id} />
      </FindFold>
      {(delivery?.state === "unknown" ||
        delivery?.state === "rejected" ||
        delivery?.state === "dropped") && (
        <div className="conversation-user-meta">
          {delivery.state === "unknown" && (
            <span data-tone="warn">May not have reached the agent</span>
          )}
          <Undelivered delivery={delivery} />
        </div>
      )}
    </section>
  );
});

/** A view's colour for an author, as the CSS that draws its dot reads it. */
export const authorStyle = (color: string | undefined) =>
  color ? ({ "--conversation-author": color } as CSSProperties) : undefined;

/** The card of a task that finished, which can be long: one line named by
 * its view's title, opening in place to the card as a step's chip opens. */
function TaskCard({
  id,
  card,
  draw,
  opener,
  owner,
  newest,
}: {
  id: string;
  card: KeptCard;
  draw: (card: KeptCard) => ReactNode;
  /** Its way to its quark's window, at the end of its row. */
  opener: ((card: KeptCard) => ReactNode) | undefined;
  owner: StepOwner;
  /** The newest task's, which is open, as a call's card shows under it,
   * until a newer one ends or the person folds it. */
  newest: boolean;
}) {
  const key = `task:${id}`;
  const [open, setOpen] = useOpen(key, () => false, newest, true);
  const finding = useContext(Finding);
  return (
    <div className="conversation-tool conversation-task-card">
      <button
        type="button"
        className="conversation-tool-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <StepIcon owner={owner} kind={undefined} />
        <span className="conversation-tool-title">{card.title ?? card.quark.title}</span>
        <Chevron direction="right" />
      </button>
      {opener?.(card)}
      <FindFold foldKey={key} open={open} className="conversation-card">
        {(open || finding.keys.has(key)) && draw(card)}
      </FindFold>
    </div>
  );
}

/** Matter's own message to its agent: its mark, its line, and what it
 * brought, opened on request. A task that ended reads instead as one quiet
 * line on the answers' edge, whose tool and how it ended, in plain words;
 * the agent reads Matter's own. The newest task's card starts open and its
 * gluons show their previews, as the newest answer's do; an older one's is
 * one line each until opened. Quiet, apart from the person's words and the
 * agent's. */
export const MatterMessage = memo(function MatterMessage({
  id,
  text,
  data,
  task,
  delivery,
  waiting = false,
  newest = false,
  at,
}: {
  id: string;
  text: string;
  data: string | undefined;
  task?: EndedTask | undefined;
  delivery?: Delivery;
  waiting?: boolean;
  /** The newest task that ended in the transcript. */
  newest?: boolean;
  at?: number;
}) {
  const host = useContext(ConversationHostContext);
  if (task)
    return (
      <div className="conversation-matter" data-row={id} data-waiting={waiting ? "" : undefined}>
        <p
          className="conversation-task-line"
          data-tone={task.status === "failed" ? "warn" : undefined}
        >
          {taskLine(task, host?.quarks?.tool)}
        </p>
        {task.status === "done" && task.card && host?.card && (
          <TaskCard
            id={id}
            card={task.card}
            draw={host.card}
            opener={host.cardOpener}
            owner={stepOf(servedStep(task.tool), host.quarks?.tool).owner}
            newest={newest}
          />
        )}
        {task.status === "done" && task.gluons && (
          <div className="conversation-held">
            <GluonRows gluons={task.gluons} label="Gluons" previews={newest} previewOnAsk />
          </div>
        )}
        {delivery?.state === "unknown" && (
          <span className="conversation-user-meta" data-tone="warn">
            May not have reached the agent
          </span>
        )}
        <Undelivered delivery={delivery} />
      </div>
    );
  return (
    <div className="conversation-matter" data-row={id} data-waiting={waiting ? "" : undefined}>
      <PassingWords id={id} name="Matter" text={text} data={data} mark />
      <div className="conversation-user-meta">
        <Time at={at} />
        {delivery?.state === "unknown" && (
          <span data-tone="warn">May not have reached the agent</span>
        )}
        <Undelivered delivery={delivery} />
      </div>
    </div>
  );
});

/** A message that never went, where nothing says why under it: a refused
 * one says so with Edit (`GiveBack`). */
function Undelivered({ delivery }: { delivery: Delivery | undefined }) {
  if (delivery?.state !== "dropped") return null;
  return <span data-tone="danger">Not delivered</span>;
}

/** Words written to the agent that the person reads in passing, as Matter's
 * and a quark's are: their first line, cut to fit, which opens in place to
 * the whole of them as written and what they brought. A fitting one-line
 * quark message stays text; Matter's open line names its writer. */
function PassingWords({
  id,
  name,
  text,
  data,
  mark = false,
}: {
  id: string;
  /** Who wrote them, as the closed line says when there are no words. */
  name: string;
  text: string;
  data?: string | undefined;
  mark?: boolean;
}) {
  const key = `message:${id}`;
  const [open, setOpen] = useOpen(key, () => false);
  const [preview, setPreview] = useState<HTMLSpanElement | null>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = preview;
    if (!element) return;
    const measure = () => setCut(element.scrollWidth > element.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(measure);
    resized.observe(element);
    return () => resized.disconnect();
  }, [preview, text]);
  // Its first line as it reads, its code spans kept to draw as code and a
  // link or picture as its words.
  const line = text
    .split("\n")
    .find((each) => each.trim())
    ?.replace(/^\s*(?:#+|[-*>]|\d+\.)\s+/, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)/g, "")
    .trim();
  // A fence opens a block, no line to read: the writer's name stands for it.
  const shown = line && !line.startsWith("```") ? line : undefined;
  if (!text.trim() && data === undefined) return null;
  const more = mark || cut || open || text.trim().includes("\n") || !shown || data !== undefined;
  const words = (
    <>
      {mark && <MatterSign />}
      {/* The full text is searched in the fold, so the preview never counts twice. */}
      <span ref={setPreview} className="conversation-passing-line" data-find-skip="">
        {mark && open ? name : shown ? withCode(shown) : name}
      </span>
      {more && <Chevron direction={open ? "down" : "right"} />}
    </>
  );
  return (
    <>
      {more ? (
        <button
          type="button"
          className="conversation-passing"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {words}
        </button>
      ) : (
        <div className="conversation-passing">{words}</div>
      )}
      <FindFold foldKey={key} open={open} className="conversation-passing-more">
        {text.trim() && <MarkdownText text={text} record={id} />}
        {data !== undefined && <pre>{data}</pre>}
      </FindFold>
    </>
  );
}

/** A line with its `code` spans drawn as code, the rest as it reads. */
function withCode(line: string): ReactNode {
  const parts = line.split(/(`[^`]+`)/);
  if (parts.length === 1) return line;
  return parts.map((part, index) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: a span is its place in the line, which is drawn whole
      <code key={index}>{part.slice(1, -1)}</code>
    ) : (
      part
    ),
  );
}

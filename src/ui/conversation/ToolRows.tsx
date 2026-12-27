// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { AGENT_STANDING_WORDS } from "../../sdk/agent-state.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import type { ToolImage } from "../../sdk/images.ts";
import { workingLine } from "../../sdk/working-line.ts";
import { GluonRows } from "../gluons/GluonRows.tsx";
import { Icon, type IconName } from "../icons.tsx";
import { AgentFlow } from "./AgentFlow.tsx";
import { Diff, keyed } from "./Diff.tsx";
import type { CardRowEntry, WorkPart } from "./flow-types.ts";
import { stepsSummary, thoughtsTogether } from "./folding.ts";
import { AnswerOwner, type ConversationHost, ConversationHostContext } from "./host.ts";
import { Picture, useHostImage } from "./markdown/MarkdownImage.tsx";
import { Chevron, PASS_TICKS, StepIcon, useStep } from "./marks.tsx";
import { answeredWords, appShown } from "./requests.ts";
import { terminalSpans } from "./terminal-output.ts";
import { finished, insideForAgent, picturesForAgent, stepOf } from "./tool-steps.ts";
import {
  AnsweredUnder,
  AskedNow,
  AskedUnder,
  EntryDetailsContext,
  FindFold,
  Folds,
  LatestAnswer,
  LiveStep,
  useOpen,
} from "./transcript-context.tsx";
import type { ConversationRequest, ConversationTool as ToolEntry } from "./types.ts";
import { servedLine, servedStep, workSentence } from "./work-sentences.ts";
import { shortPaths } from "./work-status.ts";

const STATUS_MARK: Record<
  Exclude<ToolEntry["status"], "pending" | "in_progress">,
  { mark: IconName; label: string }
> = {
  completed: { mark: "check", label: "Done" },
  failed: { mark: "close", label: "Failed" },
  cancelled: { mark: "stopped", label: "Cancelled" },
  interrupted: { mark: "stopped", label: "Interrupted" },
  declined: { mark: "stopped", label: "Declined" },
};

function StatusMark({ status }: { status: ToolEntry["status"] }) {
  if (status === "pending" || status === "in_progress")
    return (
      <span
        className="conversation-tool-status"
        data-status="running"
        role="status"
        aria-label="Running"
      />
    );
  const { mark, label } = STATUS_MARK[status];
  return (
    <span className="conversation-tool-status" data-status={status} role="img" aria-label={label}>
      <Icon name={mark} />
    </span>
  );
}

/** A step's words, cut in the middle when they run long, so the file they
 * end with, the name of whichever of `paths` they end with, always shows
 * whole: a change to several files names them all, the last at the end. */
function Words({ text, paths }: { text: string; paths: readonly string[] }) {
  const name = paths
    .map((path) => path.split(/[\\/]/).at(-1) ?? "")
    .find((each) => each && each.length < text.length && text.endsWith(each));
  if (!name) return text;
  return (
    <span className="conversation-cut">
      <span>{text.slice(0, -name.length)}</span>
      <span>{name}</span>
    </span>
  );
}

function where(location: { path: string; line?: number }): string {
  return location.line === undefined ? location.path : `${location.path}:${location.line}`;
}

/** What a payload costs the context, as an estimate (characters / 4): named
 * approximate, for a call whose result filled the context. */
function Size({ chars }: { chars: number | undefined }) {
  if (chars === undefined) return null;
  const tokens = Math.round(chars / 4);
  return (
    <span className="conversation-tool-size">
      ~{tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}K` : tokens} tokens
    </span>
  );
}

/** The line a waiting approval of the call carries, its quark's words for it. */
const describedOf = (waiting: readonly ConversationRequest[]) =>
  waiting.flatMap((request) =>
    request.kind === "approval" && request.approval.described ? [request.approval.described] : [],
  )[0];

/** One tool call as a row: its sign and what it is, with its card or app
 * under it; what went in and came out, and the edits it made, when opened.
 * Its pictures show under it until its row hides them, and the rest then
 * opens from a line of its own under them. A running step has a light pass
 * over it, and the live row (`live`) says it as running; a finished one marks
 * only what went wrong. */
function ToolCard({ call }: { call: ToolEntry }) {
  const onStep = useContext(LiveStep);
  const live = onStep?.id === call.id;
  const host = useContext(ConversationHostContext);
  const owner = useContext(AnswerOwner);
  const [open, setOpen] = useOpen(`step:${call.id}`, (calls) => calls.has(call.id));
  // Its pictures start shown, however late they arrive, until the person hides them.
  const [shown, setShown] = useOpen(`pictures:${call.id}`, (calls) => calls.has(call.id), true);
  const { status } = call;
  const running = !finished(call);
  const asked = useContext(AskedUnder);
  const answers = useContext(AnsweredUnder);
  const answer = answers[call.id];
  const latestAnswer = useContext(LatestAnswer);
  const { card } = call;
  const waiting = asked[call.id] ?? [];
  const { label: titled, owner: stepOwner } = stepOf(call, host?.quarks?.tool);
  // Its quark's line for the call names it once known: on the approval that
  // waits, then on its own record once it ran.
  const label = describedOf(waiting) ?? call.described ?? titled;
  // A long path reads as its file's name; the whole is on hover and inside.
  const words = live ? workingLine(call, label) : label;
  const shortened = shortPaths(words);
  const row = useRef<HTMLButtonElement>(null);
  useStep(row, running ? PASS_TICKS : undefined);
  // A tool whose pictures are its agent's alone shows none of them.
  const images = picturesForAgent(call, host?.quarks?.tool) ? undefined : call.images;
  const pictures = images && owner && host?.toolImage && (
    <ToolImages images={images} owner={owner} read={host.toolImage} label={label} />
  );
  const details = useContext(EntryDetailsContext);
  const isTrimmed = Boolean(details?.trimmed.has(call.id));
  const detailFailure = details?.failed.get(call.id);
  const hasDetails =
    !insideForAgent(call) &&
    (isTrimmed ||
      Boolean(
        call.input || call.output || call.diffs?.length || (call.locations?.length ?? 0) > 1,
      ));
  const opens = hasDetails || pictures !== undefined;
  const expanded = pictures ? shown : open;
  useEffect(() => {
    if (open && isTrimmed && !details?.loading.has(call.id) && !detailFailure)
      void details?.load([call.id]);
  }, [open, isTrimmed, details, call.id, detailFailure]);
  const askedNow = useContext(AskedNow);
  // Once answered, how, in a word at the row's end, and the reason given for a decline under it.
  const said = answer && waiting.length === 0 ? answeredWords(answer) : "";
  // What went in, then what came out.
  const inside = (
    <FindFold foldKey={`step:${call.id}`} open={open}>
      {isTrimmed ? (
        <div className="conversation-tool-body">
          {detailFailure ? (
            <>
              <span className="conversation-tool-label">{detailFailure}</span>
              <button
                type="button"
                className="conversation-details"
                onClick={() => void details?.load([call.id])}
              >
                Try again
              </button>
            </>
          ) : (
            <span className="conversation-tool-label">Loading…</span>
          )}
        </div>
      ) : (
        <>
          {((call.locations?.length ?? 0) > 1 || !!call.diffs?.length || !!call.input) && (
            <div className="conversation-tool-body">
              {(call.locations?.length ?? 0) > 1 && (
                <ul className="conversation-tool-files">
                  {call.locations?.map((location) => (
                    <li key={where(location)}>{where(location)}</li>
                  ))}
                </ul>
              )}
              {keyed(call.diffs ?? [], (diff) => diff.path).map(({ key, item }) => (
                <Diff key={key} diff={item} />
              ))}
              {call.input && (
                <>
                  <span className="conversation-tool-label">
                    input <Size chars={call.inputChars} />
                  </span>
                  <pre>{call.input}</pre>
                </>
              )}
            </div>
          )}
          {call.output && (!call.diffs?.length || status === "failed") && (
            <div className="conversation-tool-body">
              <span className="conversation-tool-label">
                result <Size chars={call.outputChars} />
              </span>
              <Output text={call.output} running={running} />
            </div>
          )}
        </>
      )}
    </FindFold>
  );
  const showsStepIcon = status === "pending" || status === "in_progress" || status === "completed";
  const shownQuark =
    showsStepIcon && stepOwner.kind === "quark" && stepOwner.icon
      ? stepOwner.installation
      : undefined;
  const headRow = (
    <button
      ref={row}
      type="button"
      className="conversation-tool-row"
      aria-expanded={opens ? expanded : undefined}
      disabled={!opens}
      onClick={() => (pictures ? setShown(!shown) : setOpen(!open))}
    >
      {showsStepIcon ? (
        <StepIcon owner={stepOwner} kind={call.toolKind} />
      ) : (
        <StatusMark status={status} />
      )}
      {running && <StatusMark status={status} />}
      <span className="conversation-tool-title" title={shortened === words ? undefined : words}>
        <Words text={shortened} paths={(call.locations ?? []).map((location) => location.path)} />
      </span>
      {/* What it waits on is answered over the box, whose card is the ask:
        while its own card shows there, the row doesn't say it again; once
        answered, how, in a word. */}
      {waiting.length > 0 &&
        !(askedNow?.kind === "approval" && askedNow.approval.call === call.id) && (
          <span className="conversation-tool-waiting">{AGENT_STANDING_WORDS.approval}</span>
        )}
      {said && <span className="conversation-tool-answer">{said}</span>}
      {opens && <Chevron direction="right" />}
    </button>
  );
  const held = call.gluons?.length ? (
    <div className="conversation-held">
      <GluonRows
        gluons={call.gluons}
        label="Gluons"
        previews={latestAnswer}
        shownQuark={shownQuark}
      />
    </div>
  ) : null;
  const opener = (card || call.opened) && host?.cardOpener?.(card, call.opened);
  const answerNote =
    said && answer?.note ? <q className="conversation-tool-answer-note">{answer.note}</q> : null;
  const shownCard =
    card && host?.card ? <div className="conversation-card">{host.card(card)}</div> : null;
  const endedLine = call.ended ? <p className="conversation-card-state">{call.ended}</p> : null;
  const wrapHeld = Boolean(held && !(opener || answerNote || shownCard || endedLine));
  return (
    <>
      {/* Always this shape, so the call is the same row as it starts and ends. */}
      <div
        className="conversation-tool"
        data-status={status}
        data-live={live ? "" : undefined}
        data-entry={call.id}
      >
        {wrapHeld ? (
          <div
            className="conversation-tool-head"
            data-inline={!latestAnswer ? "" : undefined}
            data-opens={opens ? "" : undefined}
          >
            {headRow}
            {held}
          </div>
        ) : (
          <>
            {headRow}
            {opener}
            {answerNote}
            {shownCard}
            {endedLine}
            {held}
          </>
        )}
        {/* A quark's card is drawn natively; any other server's app, framed,
          once its call runs. */}
        {!call.card &&
          call.app &&
          owner &&
          host?.app &&
          appShown(
            call,
            (asked[call.id] ?? []).flatMap((request) =>
              request.kind === "approval" ? [request.approval] : [],
            ),
          ) && (
            <div className="conversation-app">{host.app({ ...call, app: call.app }, owner)}</div>
          )}
        {pictures && <Hideable shown={shown}>{pictures}</Hideable>}
        {pictures
          ? hasDetails && (
              <Hideable shown={shown}>
                <button
                  type="button"
                  className="conversation-details"
                  aria-label={`Details of ${label}`}
                  aria-expanded={open}
                  onClick={() => setOpen(!open)}
                >
                  Details <Chevron direction="right" />
                </button>
                {inside}
              </Hideable>
            )
          : inside}
      </div>
    </>
  );
}

/** What one of Matter's calls showed where its engine names no call for it
 * to sit under: a row of its own, named as a task's line is, with the card
 * open under it, or the failure's own words where a card that drew while the
 * call ran went, its gluons, and the way to the window it opened. A row with
 * none of them draws nothing. */
export function CardRow({ row }: { row: CardRowEntry }) {
  const host = useContext(ConversationHostContext);
  const latestAnswer = useContext(LatestAnswer);
  if (!row.card && row.ended === undefined && !row.gluons && !row.opened) return null;
  const quarkTools = host?.quarks?.tool;
  const stepOwner = stepOf(servedStep(row.tool), quarkTools).owner;
  const shownQuark =
    stepOwner.kind === "quark" && stepOwner.icon ? stepOwner.installation : undefined;
  const headRow = (
    <button type="button" className="conversation-tool-row" disabled>
      <StepIcon owner={stepOwner} kind={undefined} />
      <span className="conversation-tool-title">{servedLine(row, quarkTools)}</span>
    </button>
  );
  const held = row.gluons?.length ? (
    <div className="conversation-held">
      <GluonRows
        gluons={row.gluons}
        label="Gluons"
        previews={latestAnswer}
        shownQuark={shownQuark}
      />
    </div>
  ) : null;
  const opener = (row.card || row.opened) && host?.cardOpener?.(row.card, row.opened);
  const shownCard =
    row.card && host?.card ? <div className="conversation-card">{host.card(row.card)}</div> : null;
  const endedLine = row.ended ? <p className="conversation-card-state">{row.ended}</p> : null;
  const wrapHeld = Boolean(held && !(opener || shownCard || endedLine));
  return (
    <div className="conversation-tool" data-entry={row.id}>
      {wrapHeld ? (
        <div className="conversation-tool-head" data-inline={!latestAnswer ? "" : undefined}>
          {headRow}
          {held}
        </div>
      ) : (
        <>
          {headRow}
          {opener}
          {shownCard}
          {endedLine}
          {held}
        </>
      )}
    </div>
  );
}

/** What a call put out, in the colours a terminal would show it in
 * (`terminalSpans`). While the call runs and its engine streams its output,
 * it grows here, and the box keeps to its end until the person scrolls up in it. */
function Output({ text, running }: { text: string; running: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const follows = useRef(true);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && running && follows.current) element.scrollTop = element.scrollHeight;
  });
  return (
    <pre
      ref={box}
      className="conversation-output"
      onScroll={(event) => {
        const element = event.currentTarget;
        follows.current = element.scrollHeight - element.clientHeight - element.scrollTop < 8;
      }}
    >
      {terminalSpans(text).map((span, index) =>
        span.style ? (
          // Spans are rebuilt whole with each chunk, and never move.
          // biome-ignore lint/suspicious/noArrayIndexKey: a span is its place in the output
          <span key={index} {...span.style}>
            {span.text}
          </span>
        ) : (
          span.text
        ),
      )}
    </pre>
  );
}

/** What a step's row hides: it eases away and back, and stays drawn, so a
 * picture returns at once with nothing read again. */
function Hideable({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <div className="conversation-hideable" inert={!shown}>
      <div>{children}</div>
    </div>
  );
}

/** The pictures a call made or returned, under its chip, each opening large;
 * one that is gone says so. Named by the step, and by their place when there
 * are several. */
function ToolImages({
  images,
  owner,
  read,
  label,
}: {
  images: readonly ToolImage[];
  owner: ConversationAddress;
  read: NonNullable<ConversationHost["toolImage"]>;
  label: string;
}) {
  return (
    <div className="conversation-tool-images">
      {images.map((image, index) => (
        <ToolPicture
          key={image.id}
          image={image}
          owner={owner}
          read={read}
          name={images.length > 1 ? `${label}, ${index + 1} of ${images.length}` : label}
        />
      ))}
    </div>
  );
}

function ToolPicture({
  image,
  owner,
  read,
  name,
}: {
  image: ToolImage;
  owner: ConversationAddress;
  read: NonNullable<ConversationHost["toolImage"]>;
  name: string;
}) {
  const url = useHostImage(`${JSON.stringify(owner)} ${image.id}`, () => read(image, owner));
  return (
    <Picture
      url={url}
      alt={name}
      label={name}
      words={<span className="conversation-image-words">The picture can't be shown</span>}
    />
  );
}

/** A run keeps one counted line while it grows. A step the person already
 * opened stays itself until they close it, retaining its details and focus. */
export function WorkRun({
  parts,
  working = false,
}: {
  parts: readonly WorkPart[];
  working?: boolean;
}) {
  const folds = useContext(Folds);
  const foldKey = `run:${parts[0]?.key}`;
  const [open, setOpen] = useOpen(
    foldKey,
    (calls) => parts.some((part) => calls.has(part.key)),
    parts.some(
      (part) =>
        folds?.folds.get(`${part.kind === "tool" ? "step" : "thought"}:${part.key}`) === true,
    ),
  );
  const alone = useRef<ReadonlySet<string>>(new Set());
  const drawnAlone = new Set<string>();
  const rows: ReactNode[] = [];
  let work: WorkPart[] = [];
  const flush = (active: boolean) => {
    const first = work[0];
    if (!first) return;
    if (
      (work.length === 1 && first.kind === "tool") ||
      work.every(
        (part) => part.kind === "tool" && ["cancelled", "interrupted"].includes(part.call.status),
      )
    ) {
      // With no work to count, stopped calls keep their own named rows.
      for (const part of work) {
        if (part.kind !== "tool") continue;
        drawnAlone.add(part.call.id);
        rows.push(<ToolCard key={part.key} call={part.call} />);
      }
    } else if (!work.some((part) => part.kind === "tool")) {
      const thoughts = thoughtsTogether(work);
      rows.push(
        <AgentFlow
          key={first.key}
          parts={thoughts}
          opened
          thinking={active ? thoughts.at(-1)?.key : undefined}
        />,
      );
    } else
      rows.push(
        <WorkRunRow
          key={first.key}
          parts={work}
          working={active}
          foldKey={foldKey}
          open={open}
          setOpen={setOpen}
        />,
      );
    work = [];
  };
  for (const part of parts) {
    if (
      part.kind === "tool" &&
      alone.current.has(part.call.id) &&
      folds?.folds.get(`step:${part.call.id}`) === true
    ) {
      flush(false);
      drawnAlone.add(part.call.id);
      rows.push(<ToolCard key={part.key} call={part.call} />);
    } else work.push(part);
  }
  flush(working);
  useLayoutEffect(() => {
    alone.current = drawnAlone;
  });
  return rows;
}

/** Counts come from the same summary as a finished turn. Its open view is
 * the ordered journal parts, without a second grouping by tool kind. */
function WorkRunRow({
  parts,
  working,
  foldKey,
  open,
  setOpen,
}: {
  parts: readonly WorkPart[];
  working: boolean;
  foldKey: string;
  open: boolean;
  setOpen(open: boolean): void;
}) {
  const quarkTools = useContext(ConversationHostContext)?.quarks?.tool;
  const first = parts[0];
  const running = parts.findLast((part) => part.kind === "tool" && !finished(part.call));
  const call = running?.kind === "tool" ? running.call : undefined;
  const representative = call ?? parts.find((part) => part.kind === "tool")?.call;
  const calls = parts.flatMap((part) => (part.kind === "tool" ? [part.call] : []));
  const stopped =
    calls.length > 0 &&
    calls.every((call) => ["cancelled", "interrupted", "declined"].includes(call.status));
  const summary = stepsSummary(parts, quarkTools);
  const counts = workSentence(summary);
  const current =
    call || working ? workingLine(call, call && stepOf(call, quarkTools).label) : undefined;
  const words = [counts, current].filter(Boolean).join(" · ");
  const declined = summary.reduce((sum, group) => sum + group.declined, 0);
  const row = useRef<HTMLButtonElement>(null);
  useStep(row, call || working ? PASS_TICKS : undefined);
  const inside = thoughtsTogether(parts);
  const thought = inside.at(-1);
  return (
    <div
      className="conversation-tool"
      data-run=""
      data-entry={first?.key}
      data-status={call?.status ?? (working ? "in_progress" : undefined)}
    >
      <button
        ref={row}
        type="button"
        className="conversation-tool-row"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {stopped ? (
          <StatusMark status="cancelled" />
        ) : representative ? (
          <StepIcon
            owner={stepOf(representative, quarkTools).owner}
            kind={representative.toolKind}
          />
        ) : (
          <Icon name="think" />
        )}
        <span className="conversation-tool-title" title={words}>
          {shortPaths(counts)}
          {current && (
            <span data-find-skip="">
              {counts ? " · " : ""}
              {shortPaths(current)}
            </span>
          )}
          {declined > 0 && (
            <span className="conversation-tool-declined">
              {words ? " · " : ""}
              {declined} declined
            </span>
          )}
        </span>
        <Chevron direction="right" />
      </button>
      <FindFold foldKey={foldKey} open={open} className="conversation-tool-fold">
        <AgentFlow
          parts={inside}
          opened
          thinking={working && thought?.kind === "thought" ? thought.key : undefined}
        />
      </FindFold>
    </div>
  );
}

// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelineWorkGroupRows.tsx
import {
  Children,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useDeferredValue,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { AgentAuthor, AgentEntry } from "../../sdk/agent-entries.ts";
import type { AgentAttachment as Attachment } from "../../sdk/attachments.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { failureError, type Problem, problemLine, problemOf } from "../../sdk/errors.ts";
import { repeatText, type ScheduleView } from "../../sdk/schedules.ts";
import { WaitsContext } from "../gluons/waits.ts";
import { Button } from "../primitives.tsx";
import { useClockStyle } from "../relative-time.ts";
import { AgentOutput, CompactionLine } from "./AgentOutput.tsx";
import { OpenAttachment } from "./attachments.tsx";
import { useComputerAway } from "./away.ts";
import { ConversationRail } from "./ConversationRail.tsx";
import { useControls } from "./controls.ts";
import { earlierRow, ROWS_SHOWN } from "./drawing.ts";
import { EarlierContext, rowsHeld } from "./earlier.ts";
import { entryFacts, maybeUnread } from "./entry-facts.ts";
import { FindBar } from "./FindBar.tsx";
import { liveRowOf, queuedMessages, rowsOf } from "./flow.ts";
import { AnswerOwner, ConversationHostContext, KeptCopy, keptHost, OpensFile } from "./host.ts";
import {
  AgentMessage,
  MatterMessage,
  QuarkMessage,
  UserMessage,
  wentIntoRunning,
} from "./MessageRows.tsx";
import type { FilePlace } from "./markdown/file-paths.ts";
import { MarkdownText, MarkdownWords, OpenExternal, OpenPath } from "./markdown/MarkdownText.tsx";
import { Chevron } from "./marks.tsx";
import { FrameWheel } from "./PageView.tsx";
import { answersByCall, askedAtOf, type LiveWait, personWaitOf, waitingCalls } from "./requests.ts";
import { SubagentRow } from "./SubagentRows.tsx";
import {
  AnsweredUnder,
  AskedNow,
  AskedUnder,
  Finding,
  Folds,
  holds,
  LatestAnswer,
  Quoting,
  Reveal,
  requestKey,
  SubagentJournal,
} from "./transcript-context.tsx";
import { laidOutTop, topRow } from "./transcript-geometry.ts";
import {
  ForkedFrom,
  HeldByLimit,
  HeldCutOff,
  ModelUnreachable,
  type TranscriptActions,
  TranscriptActionsContext,
  UsageLimit,
} from "./turn-actions.tsx";
import { answerer, type Wait, waitsByTurn, workedTime } from "./turn-lines.ts";
import type { ConversationRequest, JournalMessage } from "./types.ts";
import { useEarlierPart } from "./use-earlier-part.ts";
import { useFollowing } from "./use-following.ts";
import { useQuoteSource } from "./use-quote-source.ts";
import { useRail } from "./use-rail.ts";
import { useTranscriptFind } from "./use-transcript-find.ts";
import { useTurnAnnouncements } from "./use-turn-announcements.ts";
import { useVisibleRows } from "./use-visible-rows.ts";
import { useWaitsOutOfView, type WaitsOutOfView } from "./use-waits-out-of-view.ts";
import { agentThinking } from "./work-status.ts";

export { SubagentRow };

export type ConversationTranscriptProps = {
  entries: readonly AgentEntry[];
  active?: ConversationActivity;
  requests?: readonly ConversationRequest[];
  /** Who answers when an entry has no recorded author. */
  name: string;
  onOpenLink(url: string): void | Promise<void>;
  onOpenAttachment(attachment: Attachment): void | Promise<void>;
  /** The answers' colour, as the view shows the agent elsewhere; the accent without one. */
  color?: string;
  empty?: ReactNode;
  children?: ReactNode;
  /** The person's messages waiting are drawn by the conversation, in the
   * one shape every waiting message has (`WaitingMessages`), as while its
   * agent gets ready before it can start: not here too. */
  queueWaits?: string;
  /** Whether the person follows its end, each time that changes. */
  onFollowing?(following: boolean): void;
  /** The conversation the answers are in: their relative image paths are
   * read from its folder, and a plan's Implement goes to it. */
  owner?: ConversationAddress;
  /** Whether the agent was made read-only, so Implement asks first. */
  readOnly?: boolean;
  /** The person quotes a passage of an answer, by `from`, into their next
   * message: `source` is the record it is in, where the sent quote goes back to. */
  onQuote?(text: string, from: string, source: string): void;
  /** Puts one of the person's messages Stop may have come before its agent
   * read (`maybeUnread`) back into the box whole, to send again or delete;
   * the message stays as it is. What went wrong, if it couldn't. */
  onPutBack?(message: JournalMessage): Promise<Problem | undefined>;
  /** How many messages the person has sent from this conversation's own box:
   * the next of theirs to appear is one they just sent, and moves to the top.
   * One that comes from elsewhere (another window, a schedule) never does. */
  sent?: number;
  /** The message box over its foot rests as one line (a compact page). */
  boxRests?: boolean;
  /** The conversation's schedules, which its scheduled messages name. */
  schedules?: readonly ScheduleView[];
  /** What the person can do from it beyond answering, where offered. */
  actions?: TranscriptActions;
  /** Where the person left it, which it opens at again. */
  where?: ConversationPlace;
  /** It is a copy the device kept: drawn with nothing that reaches anything
   * live (`keptHost`), no file to open and nothing to quote. */
  kept?: boolean;
};

/** Open folds and the scroll anchor, kept by the host across restarts.
 * The anchor names the row at the view’s top and its offset above that edge. */
export interface ConversationPlace {
  folds: Map<string, boolean>;
  scroll?: { row: string; above: number };
  changed?(): void;
}

/** The conversation as it reads: the person's messages, the agent's output
 * with its tool calls in the order they came, how turns ended, and what the
 * agent waits for the person to decide. */
export function ConversationTranscript({
  entries,
  active,
  requests = NO_REQUESTS,
  onOpenLink,
  onOpenAttachment,
  name,
  color,
  empty,
  children,
  onFollowing,
  sent,
  boxRests,
  owner,
  readOnly,
  onQuote,
  onPutBack,
  schedules,
  actions,
  where,
  queueWaits,
  kept = false,
}: ConversationTranscriptProps) {
  const [problem, setProblem] = useState<import("../../sdk/errors.ts").Problem>();
  /** What the device kept lacks the row the person left: the live read opens
   * it anew, there or at the latest. */
  const [lacked] = useState(
    () => kept && !!where?.scroll && !entries.some(({ id }) => id === where.scroll?.row),
  );
  // What opens from the answers stays the same function while what it opens
  // with does: every link, path and attachment reads it, and a new one would
  // draw them all again for each streamed word.
  const open = useCallback(async (run: () => void | Promise<void>) => {
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      setProblem(problemOf(error));
    }
  }, []);
  // A file an answer names opens where its quark says, else from the
  // conversation's own folder in the person's app for it.
  const given = useContext(ConversationHostContext);
  const host = useMemo(() => (kept && given ? keptHost(given) : given), [kept, given]);
  const quarkOpens = useContext(OpensFile);
  const opensFile = kept ? undefined : quarkOpens;
  const away = host?.away !== undefined;
  const { openFile } = useControls();
  const openPath = useMemo(
    () =>
      opensFile
        ? (file: FilePlace) => void open(() => opensFile(file))
        : owner && !away && !kept
          ? (file: FilePlace) =>
              void open(async () => {
                const opened = await openFile(owner, file.path);
                if (!opened.ok) throw failureError(opened.problem);
              })
          : undefined,
    [open, owner, opensFile, away, openFile, kept],
  );
  const openLink = useCallback(
    (url: string) => void open(() => onOpenLink(url)),
    [open, onOpenLink],
  );
  const openAttachment = useCallback(
    (attachment: Attachment) => void open(() => onOpenAttachment(attachment)),
    [open, onOpenAttachment],
  );
  const { tell, waits: outOfView } = useWaitsOutOfView();
  return (
    <ConversationHostContext.Provider value={host}>
      <WaitsContext.Provider value={tell}>
        <OpensFile.Provider value={opensFile}>
          <KeptCopy.Provider value={kept}>
            <SubagentJournal.Provider value={entries}>
              <TranscriptActionsContext.Provider value={actions ?? NO_ACTIONS}>
                <OpenPath.Provider value={openPath}>
                  <OpenExternal.Provider value={openLink}>
                    <OpenAttachment.Provider value={openAttachment}>
                      <TranscriptBody
                        key={lacked && !kept ? "live" : "opened"}
                        entries={entries}
                        active={active}
                        requests={requests}
                        name={name}
                        color={color}
                        empty={empty}
                        problem={problem}
                        {...(onFollowing ? { onFollowing } : {})}
                        {...(sent !== undefined ? { sent } : {})}
                        {...(boxRests !== undefined ? { boxRests } : {})}
                        {...(owner ? { owner } : {})}
                        {...(readOnly ? { readOnly } : {})}
                        {...(onQuote && !kept ? { onQuote } : {})}
                        {...(onPutBack ? { onPutBack } : {})}
                        {...(schedules ? { schedules } : {})}
                        {...(where ? { where } : {})}
                        {...(queueWaits ? { queueWaits } : {})}
                        outOfView={outOfView}
                      >
                        {children}
                      </TranscriptBody>
                    </OpenAttachment.Provider>
                  </OpenExternal.Provider>
                </OpenPath.Provider>
              </TranscriptActionsContext.Provider>
            </SubagentJournal.Provider>
          </KeptCopy.Provider>
        </OpensFile.Provider>
      </WaitsContext.Provider>
    </ConversationHostContext.Provider>
  );
}

const NO_ACTIONS: TranscriptActions = {};

const NO_REQUESTS: readonly ConversationRequest[] = [];

const NO_SCHEDULES: readonly ScheduleView[] = [];

function TranscriptBody({
  entries,
  active,
  requests = NO_REQUESTS,
  name,
  color,
  empty,
  children,
  problem,
  onFollowing,
  sent = 0,
  boxRests = false,
  owner,
  readOnly = false,
  onQuote,
  onPutBack,
  schedules = NO_SCHEDULES,
  where,
  queueWaits,
  outOfView,
}: Omit<ConversationTranscriptProps, "onOpenLink" | "onOpenAttachment"> & {
  problem?: import("../../sdk/errors.ts").Problem;
  /** What waits for the person out of view, which the pill over the end says. */
  outOfView: WaitsOutOfView | undefined;
}) {
  /** Where the person left it, with what they opened and closed, kept with
   * the conversation where it keeps it, and here alone otherwise. */
  const [localPlace] = useState<ConversationPlace>(() => ({ folds: new Map() }));
  const spot = where ?? localPlace;
  const conversationHost = useContext(ConversationHostContext);
  const quarks = conversationHost?.quarks;
  const shownTools = conversationHost?.toolCalls ?? "showAll";
  const clock = useClockStyle();
  const quarkTools = quarks?.tool;
  const facts = useMemo(() => entryFacts(entries), [entries]);
  const allQueued = useMemo(() => queuedMessages(facts.structure), [facts.structure]);
  const queued = useMemo(
    () => (queueWaits ? allQueued.filter((message) => message.from.kind !== "person") : allQueued),
    [allQueued, queueWaits],
  );
  // Only a turn that runs makes the next message wait for its end: with none
  // yet (its agent connecting to start one with it), the live row says that.
  const turnRuns = active !== undefined && !active.starting;
  const earlier = useContext(EarlierContext);
  const computerAway = useComputerAway();
  const older = earlier?.older;
  const host = useContext(ConversationHostContext);
  const resumeMode = host?.resumeMode;
  const openResumeSettings = host?.openResumeSettings;
  const { waiting, held, cutOffHeld } = useContext(TranscriptActionsContext);
  const rows = useMemo(() => {
    const all = rowsOf(entries, quarkTools, resumeMode, cutOffHeld);
    return older ? rowsHeld(all, older) : all;
  }, [entries, quarkTools, resumeMode, cutOffHeld, older]);
  const unread = useMemo(() => maybeUnread(facts.structure), [facts.structure]);
  // A usage limit holds what waits: the first it holds says so, whoever sent it.
  const firstHeld =
    held && !turnRuns ? queued.find((message) => held.ids.has(message.id)) : undefined;
  const firstCutOffHeld = cutOffHeld && !turnRuns ? queued[0] : undefined;
  /** Which schedule sent a message: by how it repeats, while it is there. */
  const scheduledBy = (message: JournalMessage) => {
    if (!message.schedule) return {};
    const schedule = schedules.find((each) => each.id === message.schedule?.id);
    return {
      schedule: schedule ? `Scheduled · ${repeatText(schedule.repeat, clock)}` : "Scheduled",
    };
  };
  const liveRow = active && liveRowOf(rows, active);
  // What the running turn says of itself, under its newest words.
  const doing = active ? agentThinking(entries, active.turn) : undefined;
  const started = active
    ? entries.findLast((entry) => entry.kind === "start" && entry.turn === active.turn)?.at
    : undefined;
  // A helper's card shown before the running turn began, over the tree's
  // box, isn't what that turn waits on: it works on beside it.
  const itsRequests = requests.filter(
    (request) => !(request.helper && started !== undefined && askedAtOf(request) < started),
  );
  const itsCards = itsRequests.map(askedAtOf);
  const waitingAt = itsCards.length > 0 ? Math.min(...itsCards) : active?.waitingAt;
  // Its own card waits on the person, a card outside this transcript being a
  // quark's confirmation, an approval; a helper's card alone is its helper's
  // to say, over the box, and the turn waits on its work (`LiveWait`).
  const own = itsRequests.filter((request) => !request.helper);
  const waitsHere: LiveWait | undefined =
    own.length > 0
      ? personWaitOf(own)
      : itsRequests.length > 0
        ? "waiting"
        : waitingAt !== undefined
          ? "approval"
          : undefined;
  const waits = useMemo(() => waitsByTurn(entries), [entries]);
  /** The live line's wait: nothing to say while its own card is over the box. */
  const lineWait = (): LiveWait | undefined => (shownHere ? "asked" : waitsHere);
  const liveSince = liveTime(started, (active && waits.get(active.turn ?? "")) || [], waitingAt);
  const latestAnswer = rows.findLast((row) => row.kind === "agent");
  // The newest task that ended, whose card and gluons show as the newest answer's do.
  const latestTask = rows.findLast(
    (row) => row.kind === "matter" && row.entry.task?.status === "done",
  );
  const { first, setFirst, from, to, tail, calm } = useVisibleRows({ rows, spot });
  // What waits is answered over the box; the steps it is for say they wait.
  const under = useMemo(() => waitingCalls(requests), [requests]);
  const waitingSteps = useMemo(() => new Set(Object.keys(under)), [under]);
  // The card the panel over the box shows, its own to say: none drawn alone.
  const askedNow = useContext(AskedNow);
  const shownHere =
    askedNow !== undefined && own.some((request) => requestKey(request) === requestKey(askedNow));
  const answers = useMemo(() => answersByCall(facts.answers), [facts.answers]);
  const { announced } = useTurnAnnouncements({ entries, rows, name });
  const heard = useDeferredValue(announced);
  const {
    scroller,
    content,
    room,
    dockSpace,
    inView,
    following,
    away,
    touched,
    pressed,
    placed,
    seen,
    kept,
    place,
    setFollowing,
    take,
    keep,
    gliding,
    glided,
    wheelInFrame,
    picked,
    setPicked,
    pick,
  } = useFollowing({
    spot,
    rows,
    queued,
    messages: facts.messages,
    sent,
    active,
    boxRests,
    onFollowing,
    first,
    setFirst,
    from,
    calm,
    onQuote,
    name,
  });
  // Left at a row that isn't held, as it opens or as the live read, holding
  // less, takes the place of what the phone kept: the latest, never between.
  const keptCopy = useContext(KeptCopy);
  const opened = useEffectEvent(() => {
    const row = spot.scroll?.row;
    if (keptCopy || !row || queued.some(({ id }) => id === row)) return;
    if (rows.some((each) => each.key === row || holds(each, new Set([row])))) return;
    setFollowing(true);
    setFirst(undefined);
  });
  useLayoutEffect(() => opened(), [keptCopy]);
  const { finding, findMatch, findState, showMatch, selectMatch, closeFind } = useTranscriptFind({
    scroller,
    inView,
    setFollowing,
    kept,
    place,
  });
  const { askEarlier, holdWhileAsked, readUp, finger, coming } = useEarlierPart({
    earlier,
    rows,
    from,
    calm,
    setFirst,
    scroller,
    content,
    inView,
    following,
    kept,
    keep,
    finding: finding > 0,
  });
  /** Brings what the person asked to see into view, leaving the end. */
  const bringIntoView = (element: HTMLElement, holder: HTMLElement) => {
    setFollowing(false);
    const top = laidOutTop(holder, element) - element.scrollTop;
    const height = inView();
    if (top < 24 || top + holder.offsetHeight > height - 24)
      place(element, element.scrollTop + top - height / 3);
    keep(element, holder);
  };
  const { rail, measure, go } = useRail({
    scroller,
    rows,
    entries,
    from,
    to,
    tail,
    calm,
    setFirst,
    setFollowing,
    place,
    keep,
  });
  // The rail, read once a glide has come to rest.
  useLayoutEffect(() => {
    glided.current = measure;
  });
  const wheelOverRail = useCallback(
    (event: React.WheelEvent<HTMLElement>) => {
      take(event.deltaY < 0);
      if (scroller.current) scroller.current.scrollTop += event.deltaY;
    },
    [scroller, take],
  );
  const { asked, showSource } = useQuoteSource({
    entries,
    structure: facts.structure,
    quarkTools,
    rows,
    earlier,
    from,
    to,
    tail,
    calm,
    setFirst,
    scroller,
    bringIntoView,
  });
  // Hold the off-screen height of rows not drawn yet (96px intrinsic + 14px gap + 14px user top margin).
  let gapHeight = 0;
  if (to < tail) {
    let missing = tail - to;
    let users = rows[tail]?.kind === "user" ? 1 : 0;
    for (let i = to; i < tail; i++) {
      if (finding > 0 && rows[i]?.key === findMatch?.row) missing--;
      else if (rows[i]?.kind === "user") users++;
    }
    if (missing > 0) gapHeight = missing * 110 - 14 + users * 14;
  }
  const gapBefore = gapHeight > 0 ? rows[tail]?.key : undefined;
  return (
    <div className="matter-conversation conversation-frame">
      <div
        ref={scroller}
        className="matter-conversation conversation-transcript"
        role="log"
        aria-label="Conversation"
        aria-live="off"
        // A wheel up, not a swipe across, or a finger drawing the words down.
        onWheel={(event) => take(event.deltaY < 0 && -event.deltaY >= Math.abs(event.deltaX))}
        onTouchStart={(event) => {
          touched.current = event.touches[0]?.clientY;
          take(false);
          finger(event.target);
        }}
        onTouchMove={(event) => {
          const y = event.touches[0]?.clientY;
          take(y !== undefined && touched.current !== undefined && y > touched.current);
          touched.current = y;
        }}
        onPointerDown={(event) => {
          take(false);
          if (event.button === 0) pressed.current = true;
        }}
        onMouseUp={pick}
        onKeyUp={pick}
        onScroll={(event) => {
          const element = event.currentTarget;
          const atEnd = element.scrollHeight - element.clientHeight - element.scrollTop < 2;
          // The one event Matter's own last move causes is Matter's; any
          // other is the person's or the browser's.
          const was = placed.current ?? seen.current;
          const own = placed.current !== undefined && element.scrollTop === placed.current;
          placed.current = undefined;
          seen.current = element.scrollTop;
          // The wheel, touch or key that scrolls up has left the end already;
          // up while they press, they drag the scrollbar or a selection. Down
          // to the end, as far as rounding goes, the view follows it again.
          // The browser's own moves, anchoring what shows or holding the end
          // as rows shrink, leave it as it was.
          if (!own) {
            if (element.scrollTop < was) {
              if (pressed.current) setFollowing(false);
            } else if (atEnd) setFollowing(true);
          }
          // Away from the latest, what is drawn holds still; back at it, only the latest are drawn.
          if (following.current) setFirst(undefined);
          else if (first === undefined) setFirst(rows[from]?.key);
          const inner = content.current;
          if (!following.current && inner) {
            // Kept for when it is drawn again, as the person leaves it.
            spot.scroll = topRow(element, inner);
            spot.changed?.();
            readUp();
            holdWhileAsked();
          }
          // The glide's own frames move the view a little at a time: the rail
          // is read as each batch draws and once the glide comes to rest
          // (`glided`), whether or not a scroll event says so.
          if (!own || !gliding()) measure();
        }}
      >
        {/* Read as words: the Markdown's marks go, and nothing in it can take the focus.
            Read in a render after the one that ends the turn: a whole answer
            parsed in that frame makes it late. */}
        <section className="conversation-announcer" aria-label="Completed turns" aria-live="polite">
          <MarkdownWords text={heard} />
        </section>
        {/* The welcome is for a conversation nothing has happened in: a turn the agent starts
            in it (Matter's greeting) takes its place. */}
        {rows.length === 0 &&
          !active &&
          queued.length === 0 &&
          Children.toArray(children).length === 0 &&
          empty}
        <div ref={content} className="conversation-content">
          {problem && <p role="alert">{problemLine(problem)}</p>}
          {(coming || (earlier && from === 0)) && (
            <div className="conversation-earlier">
              {earlier?.problem && <p role="alert">{problemLine(earlier.problem)}</p>}
              <Button
                size="sm"
                aria-disabled={coming || earlier?.loading}
                onClick={() => {
                  setFollowing(false);
                  askEarlier();
                }}
              >
                {coming || earlier?.loading ? "Loading earlier…" : "Show earlier"}
              </Button>
            </div>
          )}
          <Folds.Provider value={spot}>
            <Finding.Provider value={findState}>
              <Quoting.Provider value={onQuote}>
                <FrameWheel.Provider value={wheelInFrame}>
                  <Reveal.Provider value={asked}>
                    <AskedUnder.Provider value={under}>
                      <AnsweredUnder.Provider value={answers}>
                        {rows
                          .filter(
                            (row, index) =>
                              (index >= from && (index < to || index >= tail)) ||
                              (finding > 0 && row.key === findMatch?.row),
                          )
                          .map((row) => {
                            if (row.kind === "user")
                              return (
                                <UserMessage
                                  key={row.key}
                                  row={row.key}
                                  text={row.entry.text}
                                  showSource={showSource}
                                  {...(row.entry.attachments
                                    ? { attachments: row.entry.attachments }
                                    : {})}
                                  {...(row.entry.context ? { context: row.entry.context } : {})}
                                  {...(row.entry.gluons ? { gluons: row.entry.gluons } : {})}
                                  delivery={row.entry.delivery}
                                  // Steered into the running turn, it waits until its agent goes on from it.
                                  {...(waiting?.has(row.entry.id)
                                    ? { waitsOnAgent: true }
                                    : // Delivered says so only while the turn it went into runs.
                                      { delivered: wentIntoRunning(row.entry.delivery, active) })}
                                  at={row.entry.at}
                                  {...scheduledBy(row.entry)}
                                  {...(unread.has(row.entry.id) ||
                                  row.entry.delivery.state === "rejected"
                                    ? {
                                        back: {
                                          message: row.entry,
                                          ...(onPutBack ? { putBack: onPutBack } : {}),
                                        },
                                      }
                                    : {})}
                                />
                              );
                            if (row.kind === "matter")
                              return row.entry.quark ? (
                                <QuarkMessage
                                  key={row.key}
                                  id={row.key}
                                  agent={row.entry.to?.name}
                                  quark={row.entry.quark}
                                  writer={row.entry.writer}
                                  iconUrl={quarks?.senderIcon(row.entry.quark.id)}
                                  text={row.entry.text}
                                  context={row.entry.context}
                                  gluons={row.entry.gluons}
                                  showSource={showSource}
                                  delivery={row.entry.delivery}
                                  at={row.entry.at}
                                />
                              ) : row.entry.from.kind === "agent" &&
                                row.entry.writer !== undefined ? (
                                <UserMessage
                                  key={row.key}
                                  row={row.key}
                                  sender={row.entry.from.name}
                                  text={row.entry.text}
                                  showSource={showSource}
                                  {...(row.entry.attachments
                                    ? { attachments: row.entry.attachments }
                                    : {})}
                                  {...(row.entry.context ? { context: row.entry.context } : {})}
                                  {...(row.entry.gluons ? { gluons: row.entry.gluons } : {})}
                                  delivery={row.entry.delivery}
                                  at={row.entry.at}
                                />
                              ) : row.entry.from.kind === "agent" ? (
                                <AgentMessage
                                  key={row.key}
                                  id={row.key}
                                  text={row.entry.text}
                                  from={row.entry.from}
                                  to={row.entry.to?.name}
                                  delivery={row.entry.delivery}
                                  at={row.entry.at}
                                />
                              ) : (
                                <MatterMessage
                                  key={row.key}
                                  id={row.key}
                                  text={row.entry.text}
                                  data={row.entry.data}
                                  task={row.entry.task}
                                  newest={row === latestTask}
                                  delivery={row.entry.delivery}
                                  at={row.entry.at}
                                />
                              );
                            if (row.kind === "agent") {
                              const live = liveRow === row;
                              return (
                                <AnswerOwner.Provider key={row.key} value={owner}>
                                  <LatestAnswer.Provider value={row === latestAnswer}>
                                    <AgentOutput
                                      id={row.key}
                                      name={answerer(row.author, name)}
                                      ordinal={row.ordinal}
                                      color={color}
                                      parts={row.parts}
                                      {...(row.plan ? { plan: row.plan } : {})}
                                      readOnly={readOnly}
                                      {...(row.fold ? { fold: row.fold } : {})}
                                      {...(row.took !== undefined ? { took: row.took } : {})}
                                      {...(row.fast ? { fast: true } : {})}
                                      at={row.at}
                                      live={live}
                                      waiting={live ? lineWait() : undefined}
                                      {...(live && active?.retrying
                                        ? { retrying: active.retrying }
                                        : {})}
                                      {...(live && doing ? { doing } : {})}
                                      {...(live && liveSince !== undefined
                                        ? { since: liveSince }
                                        : {})}
                                      {...(row.inherited ? { inherited: true } : {})}
                                      {...(!live && row.end ? { end: row.end } : {})}
                                    />
                                  </LatestAnswer.Provider>
                                </AnswerOwner.Provider>
                              );
                            }
                            if (row.kind === "subagent-ended")
                              return (
                                <div
                                  key={row.key}
                                  className="conversation-subagents"
                                  data-row={row.key}
                                >
                                  <SubagentRow part={row.part} end={row.end} />
                                </div>
                              );
                            if (row.kind === "compaction")
                              return <CompactionLine key={row.key} entry={row.entry} />;
                            if (row.kind === "fork")
                              return <ForkedFrom key={row.key} entry={row.entry} />;
                            // A plan's usage limit says when it resets and what follows, in its place.
                            return row.end?.outcome === "failed" &&
                              row.end.cause?.kind === "modelUnreachable" ? (
                              <ModelUnreachable
                                key={row.key}
                                row={row.key}
                                text={row.text}
                                latest={row.latest === true}
                              />
                            ) : row.end?.heldCutOff ? (
                              <HeldCutOff
                                key={row.key}
                                row={row.key}
                                end={row.end}
                                reason={row.end.heldCutOff}
                              />
                            ) : row.end?.outcome === "failed" &&
                              row.end.cause?.kind === "usageLimit" ? (
                              <UsageLimit
                                key={row.key}
                                row={row.key}
                                end={row.end}
                                latest={row.latest === true}
                                schedules={schedules}
                                helper={owner?.kind === "helper"}
                              />
                            ) : (
                              <p
                                key={row.key}
                                className="conversation-line"
                                data-row={row.key}
                                data-tone={row.tone}
                              >
                                {row.text}
                                {row.cutOff && openResumeSettings && (
                                  <span className="conversation-line-tail">
                                    {"\u00a0·\u00a0"}
                                    <button
                                      type="button"
                                      className="conversation-line-link"
                                      onClick={openResumeSettings}
                                    >
                                      Settings
                                    </button>
                                  </span>
                                )}
                              </p>
                            );
                          })
                          .flatMap((node) =>
                            gapBefore !== undefined && node.key === gapBefore
                              ? [
                                  <div
                                    key="__gap__"
                                    aria-hidden="true"
                                    style={{
                                      height: gapHeight,
                                      flex: "none",
                                      contentVisibility: "visible",
                                      overflowAnchor: "none",
                                    }}
                                  />,
                                  node,
                                ]
                              : [node],
                          )}
                      </AnsweredUnder.Provider>
                    </AskedUnder.Provider>
                  </Reveal.Provider>
                  {active && liveRow?.kind !== "agent" && (
                    <AnswerOwner.Provider value={owner}>
                      <AgentOutput
                        id={`starting:${active.turn}`}
                        name={active.agent.name}
                        color={color}
                        parts={[]}
                        live
                        waiting={lineWait()}
                        {...(active.retrying ? { retrying: active.retrying } : {})}
                        {...(active.starting ? { starting: active.starting } : {})}
                        {...(active.readying ? { readying: active.readying } : {})}
                        {...(doing ? { doing } : {})}
                        {...(liveSince !== undefined ? { since: liveSince } : {})}
                      />
                    </AnswerOwner.Provider>
                  )}
                </FrameWheel.Provider>
              </Quoting.Provider>
              {queued.map((message) => (
                <Fragment key={message.id}>
                  {message.from.kind !== "person" ? (
                    message.quark ? (
                      <QuarkMessage
                        key={message.id}
                        id={message.id}
                        agent={message.to?.name}
                        quark={message.quark}
                        writer={message.writer}
                        iconUrl={quarks?.senderIcon(message.quark.id)}
                        text={message.text}
                        context={message.context}
                        gluons={message.gluons}
                        showSource={showSource}
                        waiting
                      />
                    ) : message.from.kind === "agent" && message.writer !== undefined ? (
                      <UserMessage
                        key={message.id}
                        row={message.id}
                        sender={message.from.name}
                        text={message.text}
                        showSource={showSource}
                        {...(message.attachments ? { attachments: message.attachments } : {})}
                        {...(message.context ? { context: message.context } : {})}
                        {...(message.gluons ? { gluons: message.gluons } : {})}
                        waiting
                        at={message.at}
                      />
                    ) : message.from.kind === "agent" ? (
                      <AgentMessage
                        key={message.id}
                        id={message.id}
                        text={message.text}
                        from={message.from}
                        to={message.to?.name}
                        waiting
                      />
                    ) : (
                      <MatterMessage
                        key={message.id}
                        id={message.id}
                        text={message.text}
                        data={message.data}
                        task={message.task}
                        waiting
                      />
                    )
                  ) : (
                    <UserMessage
                      key={message.id}
                      row={message.id}
                      text={message.text}
                      showSource={showSource}
                      {...(message.attachments ? { attachments: message.attachments } : {})}
                      {...(message.context ? { context: message.context } : {})}
                      {...(message.gluons ? { gluons: message.gluons } : {})}
                      waiting
                      {...(turnRuns && message === queued[0] ? { waitsForTurn: true } : {})}
                      {...(message === firstHeld ? { heldByLimit: true } : {})}
                      {...(message === firstCutOffHeld ? { heldByCutOff: true } : {})}
                      {...scheduledBy(message)}
                    />
                  )}
                  {/* Another sender's first: the same line, under it. */}
                  {message === firstHeld && message.from.kind !== "person" && (
                    <div className="conversation-user-meta">
                      <HeldByLimit />
                    </div>
                  )}
                  {message === firstCutOffHeld &&
                    message !== firstHeld &&
                    message.from.kind !== "person" && (
                      <div className="conversation-user-meta">
                        <span>Waiting until you continue</span>
                      </div>
                    )}
                </Fragment>
              ))}
            </Finding.Provider>
          </Folds.Provider>
          {children}
        </div>
        <div ref={room} className="conversation-room" aria-hidden="true" />
        <div ref={dockSpace} className="conversation-dock-space" aria-hidden="true" />
        {picked && onQuote && (
          <button
            type="button"
            className="conversation-quote"
            style={{ top: picked.top, left: picked.left }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onQuote(picked.text, picked.from, picked.source);
              document.getSelection()?.removeAllRanges();
              setPicked(undefined);
            }}
          >
            Quote
          </button>
        )}
      </div>
      {outOfView ? (
        <button
          type="button"
          className="conversation-latest"
          data-waits=""
          onClick={() => scroller.current && bringIntoView(scroller.current, outOfView.list)}
        >
          <Chevron direction={outOfView.up ? "up" : "down"} />
          {outOfView.count === 1 ? "1 waits for you" : `${outOfView.count} wait for you`}
        </button>
      ) : (
        away && (
          <button
            type="button"
            className="conversation-latest"
            onClick={() => {
              setFollowing(true);
              setFirst(undefined);
            }}
          >
            <Chevron direction="down" />
            Scroll to end
          </button>
        )
      )}
      {finding > 0 && (
        <FindBar
          asked={finding}
          rows={rows}
          shown={shownTools}
          quarkTools={quarkTools}
          waiting={waitingSteps}
          live={liveRow?.key}
          rest={earlier && (earlier.problem || computerAway ? "unread" : "loading")}
          onSelect={selectMatch}
          within={content}
          onReveal={showMatch}
          onClose={() => {
            // A match drawn alone in an unfilled gap stays where the person is when Find closes.
            if (findMatch && to < rows.length) {
              const at = rows.findIndex((row) => row.key === findMatch.row);
              if (at >= to && at < tail) {
                const holder = scroller.current?.querySelector<HTMLElement>(
                  `[data-row="${CSS.escape(findMatch.row)}"]`,
                );
                if (scroller.current && holder) keep(scroller.current, holder);
                calm.current = true;
                setFirst(earlierRow(rows, at, ROWS_SHOWN / 4) ?? findMatch.row);
              }
            }
            closeFind();
          }}
        />
      )}
      <ConversationRail
        marks={rail.marks}
        current={rail.current}
        onGo={go}
        // Lying over the conversation, the rail scrolls it as what it covers would.
        onWheel={wheelOverRail}
      />
    </div>
  );
}

export interface ConversationActivity {
  agent: AgentAuthor;
  turn: string | null;
  waiting: boolean;
  /** A card shown outside this transcript waits from this instant. */
  waitingAt?: number;
  /** Its engine tries the turn's request again (`AgentState.retrying`). */
  retrying?: "unreachable" | "problem" | undefined;
  /** No turn runs yet: the person's message that starts it is on its way
   * (`sending`), or its computer holds it (`starting`) (`turnActivity`). */
  starting?: "sending" | "starting";
  /** What its engine readies before the turn can start, as its SDK
   * downloading, said in place of Starting. */
  readying?: string;
}

export function ConversationMarkdown({
  text,
  onOpenLink,
  readme,
}: {
  text: string;
  onOpenLink(url: string): void;
  readme?: string;
}) {
  return (
    <OpenExternal.Provider value={onOpenLink}>
      <MarkdownText text={text} record={undefined} readme={readme} />
    </OpenExternal.Provider>
  );
}

/** The moment the live turn's counter counts from, from its start and the
 * waits on the person its answers record (`workedTime`, as its fold reads
 * it), the waits behind it left out; none while a card shown at `waiting`
 * waits, when it doesn't work: its line then says no time, and counts on
 * from where it was once the card is answered. */
function liveTime(
  start: number | undefined,
  waits: readonly Wait[],
  waiting: number | undefined,
): number | undefined {
  if (start === undefined || waiting !== undefined) return undefined;
  const last = waits.reduce((at, wait) => Math.max(at, wait.to), start);
  return last - workedTime(start, last, waits);
}

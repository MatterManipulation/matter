import {
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { helperHere } from "../../sdk/agent-entries.ts";
import { CONTEXT_LIMITS } from "../../sdk/context-items.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { failureError } from "../../sdk/errors.ts";
import { focusBack } from "../focus-back.ts";
import { WindowFrameContext } from "../frame.tsx";
import { useNow } from "../relative-time.ts";
import { AllowedKey } from "./AllowedKey.tsx";
import type { AnswerBox, AnswerSlot } from "./answer-box.ts";
import { useComputerAway } from "./away.ts";
import type { BackgroundCommand } from "./CommandRow.tsx";
import {
  type ComposerHandle,
  ConversationComposer,
  type ConversationComposerProps,
} from "./Composer.tsx";
import { suggestsCompact } from "./compact.ts";
import { TreeAsks } from "./computer-boundary.tsx";
import { usePersonAct } from "./controls.ts";
import { EarlierContext, earlierOf } from "./earlier.ts";
import { entryFacts } from "./entry-facts.ts";
import { FarHelperView } from "./FarHelperView.tsx";
import { rowsOf } from "./flow.ts";
import { HelperView } from "./HelperView.tsx";
import { AnswerOwner, ConversationHostContext } from "./host.ts";
import { Working } from "./marks.tsx";
import { QuestionJournal } from "./question-asker.ts";
import { PendingPanel, useAskInFrontOf } from "./RequestCards.tsx";
import { pendingAsks, waitingSubagents, withTreeAsks } from "./requests.ts";
import { SchedulesButton } from "./SchedulesPanel.tsx";
import { readSideShare, SideDivider } from "./SideDivider.tsx";
import { SubagentView } from "./SubagentView.tsx";
import { useSchedules } from "./schedules.ts";
import { findCall, revealed, subagentParts } from "./subagent-reading.ts";
import { ConversationTranscript, type ConversationTranscriptProps } from "./Transcript.tsx";
import { stepOf } from "./tool-steps.ts";
import { AskedNow, SubagentsWaiting } from "./transcript-context.tsx";
import { type TranscriptActions, TranscriptActionsContext } from "./turn-actions.tsx";
import type { ConversationRequest } from "./types.ts";
import { useCaughtUp } from "./use-caught-up.ts";
import { useDockHeight } from "./use-dock-height.ts";
import { INITIAL_SUBAGENT_LIST, SubagentStarterContext, WorkStrip } from "./WorkStrip.tsx";

const NO_REQUESTS: readonly ConversationRequest[] = [];

/** The box while it answers a question: the words typed for it, and nothing
 * a message carries (files, gluons, paths, commands, the history). */
function answeringProps(
  {
    find: _find,
    attachments: _files,
    gluons: _gluons,
    onSchedule: _schedule,
    ...plain
  }: ConversationComposerProps,
  slot: AnswerSlot,
): ConversationComposerProps {
  return {
    ...plain,
    draft: { text: slot.words, chips: [] },
    onDraftChange: (next) => slot.write(next.text),
    onSend: async () => slot.send(),
    label: "Your own answer",
    placeholder: "Or answer in your own words",
    entries: [],
    commands: [],
    ownCommands: [],
  };
}

/**
 * A conversation as Matter draws it, for Matter's own agent and a quark's
 * alike: what was said, and over its foot what the host says and the message
 * box, which carries the agent's controls, and its schedules' clock and the
 * allowed actions' key while each has something to say.
 * Files dropped on it go to `dropFiles`, when it takes them.
 */
export function AgentConversationView({
  label,
  life,
  folder,
  transcript,
  notices,
  notBack,
  composer,
  dropFiles,
  caughtUp,
  compact,
  schedules,
  allowedActions = true,
  aside,
  boxless,
  backgroundCommands,
}: {
  label: string;
  /** The life it shows, read live or as the device kept it: another life
   * draws its transcript anew, and the kept one becoming live doesn't. */
  life?: ConversationAddress | undefined;
  folder?: string | undefined;
  transcript: ConversationTranscriptProps;
  notices?: ReactNode;
  /** What of a message Stop gave back couldn't come back with it, and why. */
  notBack?: string;
  composer: ConversationComposerProps;
  dropFiles?: (files: FileList) => void;
  /** Told when the person has read to the latest entry, at `at`. */
  caughtUp?: { at: number; onCaughtUp(at: number): void };
  /** The agent's context, which a message after idle suggests compacting first. */
  compact?: {
    owner: ConversationAddress;
    used: number | undefined;
    cacheExpiresAt?: number | undefined;
    compacting?: boolean | undefined;
  };
  /** The conversation its schedules are set on. */
  schedules?: ConversationAddress;
  /** Whether its box offers the allowed actions' key: none for a side
   * question, which reaches no tools of Matter's. */
  allowedActions?: boolean;
  /** What shows beside it, a side question, given how its words come into this box. */
  aside?: (quoteInChat: (text: string) => void) => ReactNode;
  /** It takes nothing written here: no box, and in its place this line, or
   * none where its notices already say why. */
  boxless?: string | null;
  /** The commands its agent left running in the background, shown with its subagents. */
  backgroundCommands?: readonly BackgroundCommand[] | undefined;
}) {
  const starter = useContext(SubagentStarterContext);
  const scheduled = useSchedules(schedules);
  /** Counts the + menu's Schedule… presses, each opening a new schedule. */
  const [scheduling, setScheduling] = useState(0);
  const [section, setSection] = useState<HTMLElement | null>(null);
  useDockHeight(section);
  const [following, setFollowing] = useState(true);
  /** Sends from this box, so the transcript moves each to its place as it appears. */
  const [sent, setSent] = useState(0);
  /** Open ancestors stay mounted, so Back keeps their scroll and folds too. */
  const [opened, setOpened] = useState<readonly { id: string; from: Element | null }[]>([]);
  const [listState, setListState] = useState(INITIAL_SUBAGENT_LIST);
  const [sideShare, setSideShare] = useState(readSideShare);
  const list = { state: listState, setState: setListState };
  const restoring = useRef<Element | null>(null);
  const structure = entryFacts(transcript.entries).structure;
  const closeSubagent = useCallback(() => {
    const last = opened.at(-1);
    restoring.current = last?.from ?? null;
    setOpened(opened.slice(0, -1));
  }, [opened]);
  const openSubagent = useCallback(
    (call: string) => {
      const ancestors = revealed(structure, call);
      const below = opened.filter(({ id }) => id !== call && ancestors.has(id));
      const from = opened[below.length]?.from ?? document.activeElement;
      setOpened([...below, { id: call, from }]);
    },
    [opened, structure],
  );
  useLayoutEffect(() => {
    const element = restoring.current;
    if (!element) return;
    if (element.isConnected) focusBack(element);
    else if (opened.length === 0) box.current?.focus();
    restoring.current = null;
  }, [opened]);
  /** The message box, which passages quoted from answers go into as chips. */
  const box = useRef<ComposerHandle>(null);
  // A question over the box takes the person's own words in it, while the
  // message they are writing is empty: one they had begun stays theirs.
  const [slot, offer] = useState<AnswerSlot>();
  const { draft } = composer;
  // On a compact page the box rests as one line, each conversation's until opened.
  const rests = useContext(WindowFrameContext)?.compact === true;
  const [openBox, setOpenBox] = useState<string>();
  const { conversation } = composer;
  const boxOpen = openBox === conversation;
  const rest = useMemo(
    () =>
      rests
        ? {
            open: boxOpen,
            setOpen: (open: boolean) => setOpenBox(open ? conversation : undefined),
          }
        : undefined,
    [rests, boxOpen, conversation],
  );
  const messageEmpty =
    draft.text.trim() === "" &&
    draft.chips.length === 0 &&
    !composer.attachments?.items.length &&
    !composer.gluons?.items.length;
  const answerBox = useMemo(
    (): AnswerBox => ({ offer, answers: messageEmpty, focus: () => box.current?.focus() }),
    [messageEmpty],
  );
  const answering = messageEmpty ? slot : undefined;
  useCaughtUp(section, following && opened.length === 0, caughtUp);
  const act = usePersonAct();
  /** The suggestion to compact first, holding the message until the person picks. */
  /** Whether the person chose to skip Compact and send for the current thread state. */
  const [keepFullFor, setKeepFullFor] = useState<string | null>(null);
  const [compactingOnSend, setCompactingOnSend] = useState(false);
  const now = useNow();
  // While a plan waits for Implement, what the person types changes it, and the box says so.
  const planOpen =
    transcript.entries.findLast((entry) => entry.kind === "proposal")?.state === "open";
  const dropping = (event: DragEvent) => !!dropFiles && event.dataTransfer.types.includes("Files");
  /** An answer's words, from the side question beside it, as a quote in this box. */
  const quoteInChat = (text: string) => {
    const line = text.trim().split("\n")[0] ?? "";
    box.current?.quote({
      kind: "text",
      title: `Side question: ${line}`.slice(0, CONTEXT_LIMITS.titleChars),
      text,
    });
  };
  const beside = aside?.(quoteInChat);
  const host = useContext(ConversationHostContext);
  const away = useComputerAway();
  const quarkTools = host?.quarks?.tool;
  const idleCompaction = host?.idleCompaction ?? "auto";
  const earlier = useContext(EarlierContext);
  const { entries } = transcript;
  // Ordered again only when the requests or the calls change, never with a
  // streamed word.
  const calls = entryFacts(entries).answers;
  const givenRequests = transcript.requests;
  const steps = useMemo(
    () =>
      new Map(
        calls.flatMap((entry) => (entry.kind === "tool" ? [[entry.id, entry] as const] : [])),
      ),
    [calls],
  );
  // A helper's own view shows its tree's asks after its own; the first of
  // its tree on its computer (none above it) holds them for those inside.
  const tree = useContext(TreeAsks);
  const inHelper = transcript.owner?.kind === "helper";
  const asks = useMemo(() => {
    const own = pendingAsks(givenRequests ?? [], calls, quarkTools);
    return inHelper && tree ? withTreeAsks(own, tree, steps) : own;
  }, [givenRequests, calls, quarkTools, inHelper, tree, steps]);
  // The card its panel shows in front, which its transcript and a subagent's
  // view over it read too (`AskedNow`).
  const inFront = useAskInFrontOf(asks);
  const waiting = useMemo(
    () =>
      waitingSubagents(
        asks.map(({ request }) => request),
        steps,
      ),
    [asks, steps],
  );
  const givenActions = transcript.actions;
  const openedId = opened.at(-1)?.id;
  const actions = useMemo(
    (): TranscriptActions => ({
      ...givenActions,
      openSubagent,
      ...(openedId !== undefined ? { openedSubagent: openedId } : {}),
    }),
    [givenActions, openSubagent, openedId],
  );
  const rows = useMemo(
    () =>
      structure.some(
        (entry) =>
          (entry.kind === "tool" && (entry.subagent || entry.toolKind === "think")) ||
          ("parent" in entry && entry.parent),
      )
        ? rowsOf(entries, quarkTools)
        : [],
    [structure, entries, quarkTools],
  );
  const subagents = useMemo(() => subagentParts(rows), [rows]);
  const openParts = opened.flatMap(({ id }) => {
    const part = findCall(rows, id);
    return part ? [part] : [];
  });
  const openPart = openParts.at(-1);
  // Gone from the journal, as when it was started over: nothing to show.
  if (openParts.length !== opened.length) {
    restoring.current = opened.at(-1)?.from ?? null;
    setOpened(opened.filter(({ id }) => openParts.some((part) => part.key === id)));
  }
  const quote = useCallback(
    (text: string, from: string, source: string) =>
      box.current?.quote({
        kind: "text",
        title: `${from}: ${text.split("\n")[0]}`.slice(0, 200),
        text,
        source,
      }),
    [],
  );
  const compactOwner = compact?.owner;
  const compactUsed = compact?.used;
  const compactCacheExpiresAt = compact?.cacheExpiresAt;
  const backgroundCompacting = compact?.compacting === true;
  const lastCompactEntry = entries.findLast(
    (entry) => entry.kind === "turn" || entry.kind === "compaction",
  );
  const compactHistory = useMemo(
    () => (lastCompactEntry ? [lastCompactEntry] : []),
    [lastCompactEntry],
  );
  const compactEpoch = lastCompactEntry?.id ?? "";
  const keepFull = keepFullFor === compactEpoch;
  const isCommand = composer.draft.text.trimStart().startsWith("/");
  const canCompactOnReturn =
    idleCompaction !== "off" &&
    !!compactOwner &&
    !away &&
    composer.availability.kind === "ready" &&
    !answering &&
    !backgroundCompacting &&
    !isCommand &&
    suggestsCompact(
      compactUsed,
      compactHistory,
      composer.running === true,
      now,
      compactCacheExpiresAt,
    );
  const compactFirst = canCompactOnReturn && !keepFull;
  // Spread first, so what a message carries is left out, and last, so the
  // box's own words and Send win over the host's.
  const answered = useMemo(
    () => (answering ? answeringProps(composer, answering) : undefined),
    [composer, answering],
  );
  const composing = useMemo(
    () => (
      <ConversationComposer
        {...(answered ?? composer)}
        ref={box}
        rest={rest}
        {...(planOpen ? { placeholder: "Reply to change the plan" } : {})}
        // While it compacts, lock the draft in place until it sends (or unlocks on failure).
        {...(compactingOnSend && composer.availability.kind === "ready"
          ? { availability: { kind: "blocked" } }
          : {})}
        sendLabel={compactFirst ? "Compact and send" : undefined}
        sendWorking={compactingOnSend ? "Compacting" : undefined}
        onSend={async (text, context, gluons, how) => {
          if (compactFirst && compactOwner && !text.trimStart().startsWith("/")) {
            setCompactingOnSend(true);
            try {
              const result = await act(compactOwner, { op: "compact" });
              if (!result.ok) throw failureError(result.problem);
            } finally {
              setCompactingOnSend(false);
            }
          }
          setKeepFullFor(null);
          setSent((count) => count + 1);
          await composer.onSend(text, context, gluons, how);
        }}
        {...(schedules && !answering
          ? { onSchedule: () => setScheduling((count) => count + 1) }
          : {})}
        {...(answered ?? {})}
        bar={{
          ...composer.bar,
          end: (
            <>
              {schedules && (
                <SchedulesButton
                  owner={schedules}
                  start={scheduling}
                  onGone={() => box.current?.focus()}
                />
              )}
              {allowedActions && <AllowedKey onGone={() => box.current?.focus()} />}
              {composer.bar?.end}
              {canCompactOnReturn && !compactingOnSend && (
                <button
                  type="button"
                  className="conversation-compact-bypass"
                  aria-pressed={keepFull}
                  onClick={() => setKeepFullFor(keepFull ? null : compactEpoch)}
                >
                  {keepFull ? "Compact first" : "Keep full history"}
                </button>
              )}
            </>
          ),
        }}
      />
    ),
    [
      composer,
      rest,
      planOpen,
      compactingOnSend,
      compactFirst,
      compactOwner,
      canCompactOnReturn,
      keepFull,
      compactEpoch,
      act,
      schedules,
      scheduling,
      allowedActions,
      answering,
      answered,
    ],
  );
  const view = (
    <section
      ref={setSection}
      className="matter-conversation conversation"
      aria-label={label}
      aria-hidden={openPart ? true : undefined}
      inert={openPart ? true : undefined}
      data-covered={openPart ? "" : undefined}
      onDragOver={(event) => {
        if (dropping(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!dropping(event)) return;
        event.preventDefault();
        dropFiles?.(event.dataTransfer.files);
      }}
    >
      <ConversationTranscript
        key={life ? JSON.stringify(life) : "opening"}
        {...transcript}
        requests={givenRequests ?? NO_REQUESTS}
        actions={actions}
        {...(scheduled.status === "ready" ? { schedules: scheduled.schedules } : {})}
        // A message put back is the box's to send again or delete.
        {...(transcript.onPutBack
          ? {
              onPutBack: async (message) => {
                const problem = await transcript.onPutBack?.(message);
                if (!problem) box.current?.focus();
                return problem;
              },
            }
          : {})}
        sent={sent}
        boxRests={rest !== undefined && !rest.open}
        onQuote={quote}
        onFollowing={setFollowing}
      />
      <div className="conversation-dock">
        <AnswerOwner.Provider value={transcript.owner}>
          <TranscriptActionsContext.Provider value={actions}>
            <WorkStrip
              parts={subagents}
              commands={backgroundCommands}
              list={list}
              said={
                entryFacts(entries).messages.findLast(
                  (entry) =>
                    entry.kind === "message" && entry.from.kind === "person" && !entry.schedule,
                )?.at
              }
              {...(starter
                ? {
                    // A live box's picker already says what it runs on.
                    starter:
                      boxless === undefined && composer.bar !== undefined
                        ? { ...starter, runs: undefined }
                        : starter,
                  }
                : {})}
            />
          </TranscriptActionsContext.Provider>
        </AnswerOwner.Provider>
        {notices}
        {notBack && (
          <p className="conversation-not-back" role="status">
            {notBack}
          </p>
        )}
        {backgroundCompacting && (
          <p className="conversation-line" data-tone="divider" role="status">
            Compacting the context <Working label="Compacting the context" />
          </p>
        )}
        {/* Covered by a subagent's view, it shows there instead. */}
        {!openPart && (
          <PendingPanel
            asks={asks}
            calls={steps}
            folder={folder}
            answeredByAgents={entryFacts(entries).answeredByAgents}
            box={answerBox}
            onOpenLink={transcript.onOpenLink}
          />
        )}
        {boxless === undefined ? (
          composing
        ) : boxless === null ? null : (
          <p className="conversation-boxless" role="status">
            {boxless}
          </p>
        )}
      </div>
    </section>
  );
  // Both occupy the same column. The parent keeps its dimensions, scroll,
  // folds and composer while covered; it is absent from focus and accessibility.
  return (
    <TreeAsks.Provider value={inHelper && tree ? tree : asks}>
      <AskedNow.Provider value={inFront?.request}>
        <QuestionJournal.Provider value={entries}>
          <SubagentsWaiting.Provider value={waiting}>
            <div className="conversation-beside-frame">
              <div
                className="conversation-beside"
                data-beside={beside ? "" : undefined}
                style={
                  beside ? ({ "--conversation-side-share": sideShare } as CSSProperties) : undefined
                }
              >
                <div className="conversation-stack">
                  {view}
                  {openParts.map((part, index) => {
                    const parent = openParts[index - 1];
                    const starterRole = parent
                      ? stepOf(parent.call, quarkTools).label
                      : inHelper
                        ? transcript.name
                        : "Lead";
                    const covered = index < openParts.length - 1;
                    // A helper, on any engine, is a conversation of its own.
                    const helper = helperHere(part.call.subagent?.helper);
                    const owner = transcript.owner;
                    // A helper's own helpers are its tree's, beside it.
                    const tree = owner?.kind === "helper" ? owner.parent : owner;
                    // One on another computer opens there, in that computer's scope.
                    const far = part.call.subagent?.helper;
                    if (typeof far === "object")
                      return (
                        <FarHelperView
                          key={part.key}
                          part={part}
                          far={far}
                          starterRole={starterRole}
                          covered={covered}
                          onOpenLink={transcript.onOpenLink}
                          onBack={closeSubagent}
                        />
                      );
                    // On another computer, its tree is that computer's, in its scope.
                    if (helper && tree && tree.kind !== "side")
                      return (
                        <HelperView
                          key={part.key}
                          part={part}
                          shows={{ address: { kind: "helper", parent: tree, helper } }}
                          starterRole={starterRole}
                          covered={covered}
                          onOpenLink={transcript.onOpenLink}
                          onBack={closeSubagent}
                        />
                      );
                    return (
                      <TranscriptActionsContext.Provider key={part.key} value={actions}>
                        <EarlierContext.Provider value={earlierOf(part.key, earlier)}>
                          <SubagentView
                            part={part}
                            folder={folder}
                            starterRole={starterRole}
                            covered={covered}
                            transcript={transcript}
                            asks={asks}
                            steps={steps}
                            onBack={closeSubagent}
                          />
                        </EarlierContext.Provider>
                      </TranscriptActionsContext.Provider>
                    );
                  })}
                </div>
                {beside && (
                  <SubagentStarterContext.Provider value={undefined}>
                    <div className="conversation-beside-slot">{beside}</div>
                  </SubagentStarterContext.Provider>
                )}
                {beside && <SideDivider share={sideShare} onShare={setSideShare} />}
              </div>
            </div>
          </SubagentsWaiting.Provider>
        </QuestionJournal.Provider>
      </AskedNow.Provider>
    </TreeAsks.Provider>
  );
}

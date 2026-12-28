import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { AgentControlResult, AgentWindowRequest } from "../../sdk/agent-controls.ts";
import type { AgentAuthor, AgentEntry } from "../../sdk/agent-entries.ts";
import { type AgentKey, agentEngineName } from "../../sdk/agents.ts";
import type { AttachResult } from "../../sdk/attachments.ts";

import type { ConversationTarget } from "../../sdk/conversations.ts";
import { failureError, problemLine, problemOf } from "../../sdk/errors.ts";
import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";
import { focusBack } from "../focus-back.ts";
import { type Beside, BesideContext } from "../gluons/beside.ts";
import { GluonLarge } from "../gluons/GluonLarge.tsx";
import { type Large, LargeContext } from "../gluons/large.ts";
import { useHand } from "../hand.ts";
import { WindowRouteContext } from "../location.tsx";
import { Button } from "../primitives.tsx";
import { QuarkScopeContext } from "../scope.tsx";
import { useCompact } from "../use-compact.ts";
import { WaitingWords } from "../waiting.tsx";
import { AgentConversationView } from "./AgentConversationView.tsx";
import { AgentNotices } from "./AgentNotices.tsx";
import type { AgentPickerHandle } from "./AgentPicker.tsx";
import { agentBar, boxAvailability } from "./agent-bar.tsx";
import { useAttachments } from "./attaching.ts";
import { useComputerAway } from "./away.ts";
import type { ConversationComposerProps } from "./Composer.tsx";
import { useAskedConfirmations, useControls } from "./controls.ts";
import { useConversation } from "./conversation-store.ts";
import { placeKey } from "./draft-place.ts";
import { EarlierContext } from "./earlier.ts";
import { entryFacts } from "./entry-facts.ts";
import { HeldBeside } from "./HeldBeside.tsx";
import {
  AgentMark,
  ConversationHostContext,
  ConversationStarted,
  OpensFile,
  useConversationComputer,
} from "./host.ts";
import type { FilePlace } from "./markdown/file-paths.ts";
import { messageId } from "./message-draft.ts";
import {
  conversationTranscript,
  goesByItself,
  lifeGone,
  type Outgoing,
  useOutbox,
  wentOn,
} from "./outbox.ts";
import { conversationPlace } from "./place.ts";
import { SideQuestion } from "./SideQuestion.tsx";
import { stagedAttachmentStore } from "./staged-attachments.ts";
import { EntryDetailsContext } from "./transcript-context.tsx";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "./unknown-outcome.ts";
import { useConversationActions } from "./use-conversation-actions.ts";
import { usePageInFront, type WaitingFor, WaitingMessages } from "./WaitingMessages.tsx";

/** One of this quark's agents, its journal the conversation: the person's
 * messages go straight to it. */

/** An act on the turn shown before the conversation is read again. */
const NOT_READ_AGAIN = {
  code: "AGENT_NOT_OPEN",
  message: "This conversation is being read again.",
  guidance: "Try again once it shows.",
};
/** No entries: a conversation not read yet, the same each render. */
const NO_ENTRIES: readonly AgentEntry[] = [];
export type AgentConversationProps = {
  agent: {
    /** How Matter reads it. */
    key: AgentKey;
    name: string;
    /** Its colour in the transcript; the accent without one. */
    color?: string;
    /** Its own sign, which the quark draws: by its answers in place of the quark's icon. */
    mark?: ReactNode;
  };
  /** Why the person writes nothing here, as the input says: an agent another
   * agent talks to, the person watching it. Stop stays while it works. */
  closed?: string;
  onOpenLink(url: string): void | Promise<void>;
  /** Opens a file its agent's answers name, at the line and column they name:
   * a click on a path goes here and nowhere else. Without it, Matter opens
   * the file in the person's own app for it. */
  onOpenFile?(file: FilePlace): void | Promise<void>;
  /** What shows before anything is said. */
  empty?: ReactNode;
  /** The quark's own lines over the input: a pause, a message that didn't reach an agent. */
  notices?: ReactNode;
  placeholder?: string;
  /** The person has read the conversation to its end: it is in view, scrolled
   * to the latest, and `at` is the time of the latest entry shown. Heard once
   * for each later entry, as when the quark marks what was read. */
  onCaughtUp?(at: number): void;
  /** Where Beside opens, for a window with a place of its own beside the
   * conversation: every held item's Beside opens there, and the conversation
   * opens no pane of its own. Without it, the conversation keeps its own tabs
   * beside it, and a compact page has none. */
  beside?: Beside;
};

/**
 * A conversation the person has with one of this quark's agents in its window,
 * as Matter draws its own: what was said, the person's messages with what they
 * attach and share, what the agent asks answered through Matter, and its setup,
 * problems and switches. The quark's backend opens the agent; this draws it.
 * Draws inside a quark's window.
 */
const noChanges = () => () => {};

const none = () => undefined;

export function AgentConversation({ agent, onOpenFile, ...rest }: AgentConversationProps) {
  const scope = useContext(QuarkScopeContext);
  const { key, name, color, mark } = agent;
  // The same while its key and name are, so its transcript isn't made again with each draw.
  const author = useMemo(() => ({ id: key, name }), [key, name]);
  // Its window hears it draws this conversation, wherever the window is now.
  const drawn = useContext(WindowRouteContext)?.drawn;
  const installation = scope?.installation;
  useEffect(
    () => (installation ? drawn?.({ kind: "quark", installation, key }) : undefined),
    [drawn, installation, key],
  );
  // The same function while the quark gives one, so its answers aren't drawn anew with each.
  const opening = useRef(onOpenFile);
  useLayoutEffect(() => {
    opening.current = onOpenFile;
  });
  const quarkOpens = onOpenFile !== undefined;
  const opensFile = useMemo(
    () => (quarkOpens ? (file: FilePlace) => opening.current?.(file) : undefined),
    [quarkOpens],
  );
  if (!scope) throw new Error("AgentConversation draws inside a quark's window.");
  return (
    <OpensFile.Provider value={opensFile}>
      <ConversationAt
        key={key}
        at={{ kind: "quark", installation: scope.installation, key }}
        forks={scope.forks === true}
        // A side question needs nothing of the quark: its engine keeps it.
        sides
        name={name}
        author={author}
        label={`Conversation with ${name}`}
        boxLabel={`Message ${name}`}
        {...(color ? { color } : {})}
        {...(mark ? { mark } : {})}
        {...rest}
      />
    </OpensFile.Provider>
  );
}

/** Which conversation to draw, and how it is named where it is drawn. */
type ConversationAtProps = Omit<AgentConversationProps, "agent" | "onOpenFile"> & {
  at: ConversationTarget;
  /** It offers New chat from here (a fork): a quark's agent whose quark
   * declares a fork hook. None without it. */
  forks?: boolean;
  /** It offers side questions: Matter's agent's own and every quark's
   * agent's; never a side question's. None without it. */
  sides?: boolean;
  name: string;
  /** Who answers, whatever engine it runs on: without one, as in Matter's
   * agent's, each answer reads under the engine that gave it. */
  author?: AgentAuthor;
  color?: string;
  mark?: ReactNode;
  label: string;
  boxLabel: string;
  /** Each time it changes, the input takes the focus: the conversation was just opened. */
  focus?: number;
  /** It is a side question: each answer's Quote in chat takes its words here. */
  quoteInChat?(text: string): void;
  /** It ended and takes nothing written here: no box, `line` in its place;
   * read as gone, `gone` alone says so. Working again, it is read afresh. */
  ended?: { readonly line: string; readonly gone: string };
};

/**
 * One conversation, whichever: its journal, its draft and what is on its way,
 * read by the one store and sent by the one path, Matter's agent's and a quark
 * agent's alike.
 */
export function ConversationAt({
  at,
  forks = false,
  sides = false,
  name,
  author,
  color,
  mark,
  label,
  boxLabel,
  focus,
  closed,
  placeholder,
  notices,
  onOpenLink,
  empty,
  onCaughtUp,
  quoteInChat,
  ended,
  beside: windowBeside,
}: ConversationAtProps) {
  const host = useContext(ConversationHostContext);
  const computer = useConversationComputer();
  const { view, request, requestAt, read, afresh, loadEarlier, loadEntries } = useConversation(at);
  // It ended, then works again: a new life there, read from nothing.
  const isEnded = ended !== undefined;
  const wasEnded = useRef(isEnded);
  useEffect(() => {
    if (wasEnded.current && !isEnded) afresh();
    wasEnded.current = isEnded;
  }, [isEnded, afresh]);
  const live = view.status === "ready" ? view : undefined;
  const state = live?.journal.state;
  const part = live?.earlier;
  const earlier = useMemo(() => part && { ...part, load: loadEarlier }, [part, loadEarlier]);
  const detailPart = live?.entryDetails;
  const entryDetails = useMemo(
    () => detailPart && { ...detailPart, load: loadEntries },
    [detailPart, loadEntries],
  );
  // Where the person left it, once its address says which life of it this
  // is; before, where they left the life the device kept, which is the same
  // place once the read answers with that life, so nothing they read moves.
  const keptCopy = view.status === "loading" ? view.kept : undefined;
  const reading = live?.owner ?? keptCopy?.owner;
  const where = reading && conversationPlace(computer, reading);
  // The device keeps what this connection read of Matter's agent's or a
  // quark agent's conversation, the ones a window opens on.
  const keeps = host?.kept;
  useEffect(() => {
    if (keeps && live && read && (at.kind === "matter" || at.kind === "quark"))
      keeps.keep(
        at,
        live.owner,
        // What came before the part it holds would read as part of it.
        { ...live.journal, entries: live.journal.entries.slice(live.earlier?.older.size) },
        name,
      );
  }, [keeps, live, read, at, name]);
  const confirmations = useAskedConfirmations(live?.owner);
  const attaching = useAttachments(at);
  const { outbox, held } = useOutbox(at);
  const { entries, active, kept, latest } = useMemo(
    () => conversationTranscript(author, view, held.outgoing),
    [author, view, held.outgoing],
  );
  // The person's messages the journal holds now leave the outbox.
  useEffect(() => void outbox.kept(kept, read), [outbox, kept, read, held.outgoing]);
  // What Stop gave back of the person's goes back into the box once, live or
  // as the window opens.
  const { takeBack, copyBack, findInFolder, openAttachment, act: personAct } = useControls();
  useEffect(() => {
    if (view.status !== "ready") return;
    outbox.returning(
      view.journal.entries,
      async (id) => {
        const taken = await takeBack(view.owner, id);
        return taken.ok ? taken.message : undefined;
      },
      attaching.giveBack,
    );
  }, [outbox, view, takeBack, attaching.giveBack]);
  /** What acts on the turn shown (Stop, Send now, Try again, Reconnect): held
   * until the conversation is read over the connection its window has now.
   * After its computer was away the view shown is the one before, and its
   * turn may have ended there, another device's running in its place. */
  const turnRequest = useCallback(
    (asked: AgentWindowRequest): Promise<AgentControlResult> =>
      read ? request(asked) : Promise.resolve({ ok: false, problem: NOT_READ_AGAIN }),
    [read, request],
  );
  /** Send now of what a usage limit holds, the same while the turn's requests are. */
  const sendHeld = useCallback(
    (messages: string[]) => turnRequest({ op: "send-now", messages }),
    [turnRequest],
  );
  /** Sends the person's message, as every message goes: into the running
   * turn when the engine takes it, else for a turn of its own; always under
   * its own ID, which the conversation never takes twice. Any files staged on
   * this device while its computer was away are uploaded via the attach route
   * first and deleted here once accepted. */
  const hand = useHand();
  const agent = host?.connection.agent;
  /** Sends a message the outbox holds; one a finger's press sent answers in
   * the hand once it is taken, never one refused. */
  const away = useComputerAway();
  const deliver = useCallback(
    (id: string, finger = false, auto = false) =>
      void outbox.deliver(
        id,
        // To the life it was written in, and no other; one written before
        // the window had read any, to the one it reads.
        async (going) => {
          let message = going.message;
          const staged = going.stagedAttachments;
          if (staged?.length) {
            if (!agent) {
              return {
                ok: false,
                problem: {
                  code: "ATTACHMENT_UNAVAILABLE",
                  message: "Files can't be sent here.",
                },
              };
            }
            const uploaded = [...(message.attachments ?? [])];
            let remaining = [...staged];
            const updateGoing = (
              nextMessage: Outgoing["message"],
              nextRemaining: typeof remaining,
            ) =>
              outbox.set(id, (each) => {
                const { stagedAttachments: _drop, ...rest } = each;
                return {
                  ...rest,
                  message: nextMessage,
                  ...(nextRemaining.length ? { stagedAttachments: nextRemaining } : {}),
                };
              });
            for (const ref of staged) {
              const record = await stagedAttachmentStore().get(ref.id);
              if (!record) {
                remaining = remaining.filter((each) => each.id !== ref.id);
                updateGoing(
                  { ...message, ...(uploaded.length ? { attachments: [...uploaded] } : {}) },
                  remaining,
                );
                return {
                  ok: false,
                  problem: {
                    code: "STAGED_ATTACHMENT_MISSING",
                    message: `${ref.name} is no longer on this device. Attach it again.`,
                  },
                };
              }
              let attached: AttachResult;
              try {
                attached = await agent.attach({ name: record.name, bytes: record.bytes });
              } catch (error) {
                const code = problemOf(error).code;
                if (code === COMPUTER_AWAY || code === COMPUTER_DIDNT_ANSWER) {
                  return { ok: "wait" as const };
                }
                return {
                  ok: false,
                  problem: {
                    code: "ATTACHMENT_FAILED",
                    message: `${ref.name} couldn't be attached.`,
                  },
                };
              }
              remaining = remaining.filter((each) => each.id !== ref.id);
              void stagedAttachmentStore()
                .remove(ref.id)
                .catch(() => {});
              if (!attached.ok) {
                updateGoing(
                  { ...message, ...(uploaded.length ? { attachments: [...uploaded] } : {}) },
                  remaining,
                );
                return {
                  ok: false,
                  problem: {
                    code: "ATTACHMENT_REFUSED",
                    message: attached.message,
                  },
                };
              }
              uploaded.push(attached.attachment);
              message = { ...message, attachments: [...uploaded] };
              updateGoing(message, remaining);
            }
          }
          let result: AgentControlResult;
          try {
            result = await (going.owner
              ? requestAt(going.owner, { op: "send", ...message })
              : request({ op: "send", ...message }));
          } catch (error) {
            if (auto && problemOf(error).code === COMPUTER_AWAY) {
              return { ok: "wait" as const };
            }
            throw error;
          }
          if (result.ok && finger) hand.touched("done");
          return result;
        },
        attaching.giveBack,
      ),
    [agent, outbox, request, requestAt, attaching.giveBack, hand],
  );
  const connection = state?.connection;
  const engine = state?.engine;
  const journalFailed = !!live?.journal.failure;
  const loading = view.status === "loading";
  // The page's list is live; outside Matter's page, the conversation's own.
  const engines = host?.engines() ?? state?.engines;
  // An agent the person added is named in that list, and nowhere in its ID.
  const runsOn =
    engine && (engines?.find((each) => each.id === engine)?.name ?? agentEngineName(engine));
  // What its engine needs, as the host says: installing, Send waits and says
  // why; getting ready before its first use, Send is taken and what is sent
  // waits, said in a line of the conversation's own; the person's act, the
  // box asks it; resting till they send, it says so.
  const readiness =
    host && engine && connection && connection !== "ready"
      ? host.engineReadiness?.(engine, connection)
      : undefined;
  const waitsFor = readiness?.kind === "waiting" ? readiness.why : undefined;
  const gettingReady = readiness?.kind === "readying" ? readiness : undefined;
  // Said too under a message waiting to go, while the start waits on it.
  const readying = (connection === "connecting" ? waitsFor : undefined) ?? gettingReady?.why;
  const shownActive = active && readying ? { ...active, readying } : active;
  const asksFor = readiness?.kind === "blocked" ? readiness.placeholder : undefined;
  const noted = readiness?.kind === "note" ? readiness.placeholder : undefined;
  // What its engine last downloaded for any conversation failed: said here
  // too, with Try again; Send stays open, as a send tries again too.
  const readyFailed = readiness?.kind === "failed" ? readiness : undefined;
  // Its computer away: Send again on a message of unknown outcome waits for it,
  // as the box's Send does (`ConversationComposer`), and nothing is read
  // meanwhile, so nothing says it opens: the away line says why.
  const unread = loading
    ? away
      ? `${name} opens once its computer is back`
      : `Opening ${name}…`
    : `${name} isn't open`;
  const availability = useMemo<ConversationComposerProps["availability"]>(
    () =>
      boxAvailability({
        closed,
        runsOn,
        connection,
        needed: state?.needed,
        journalFailed,
        // Its two kinds that hold Send, by their words: a new answer each
        // draw draws no box again.
        readiness:
          waitsFor !== undefined
            ? { kind: "waiting", why: waitsFor }
            : asksFor !== undefined
              ? { kind: "blocked", placeholder: asksFor }
              : undefined,
        unread,
      }),
    [closed, runsOn, connection, state?.needed, journalFailed, unread, waitsFor, asksFor],
  );

  const asks = live?.asks;
  // Followed, so a conversation at rest says so as soon as its engine needs it.
  useSyncExternalStore(host?.setupChanges.subscribe ?? noChanges, host?.setupChanges.get ?? none);
  const engineSetup = host && state ? host.engineSetup(state.engine, state.connection) : null;
  // A failed download, in the look every failure of it has; a start of this
  // conversation's own that failed for it says so itself (`AgentNotices`).
  // Getting ready is said once: by the row of a message starting, else here.
  const setup =
    engineSetup ??
    (readyFailed && connection !== "failed" ? (
      <div className="conversation-problem" role="alert">
        <span>{problemLine(readyFailed.problem)}</span>
        {readyFailed.tryAgain && (
          <Button size="sm" onClick={readyFailed.tryAgain}>
            Try again
          </Button>
        )}
      </div>
    ) : gettingReady && !active?.starting ? (
      <section className="conversation-setup-line" aria-label="Getting ready">
        <div className="conversation-setup-row" data-first-use="">
          <span className="conversation-setup-words" role="status">
            <WaitingWords>{gettingReady.why}</WaitingWords>
          </span>
          {gettingReady.detail && (
            <span className="conversation-setup-detail">{gettingReady.detail}</span>
          )}
        </div>
      </section>
    ) : null);
  // What the person sent waits for its engine to get ready, while it does:
  // drawn as every waiting message is, with Edit and Remove.
  const queueWaits = gettingReady?.queued ?? readyFailed?.queued;
  const readyWaiting = useMemo(
    (): Outgoing[] =>
      queueWaits
        ? entries.flatMap((entry) =>
            entry.kind === "message" &&
            entry.from.kind === "person" &&
            entry.delivery.state === "queued"
              ? [
                  {
                    // Drawn by its words and its files' names, as written.
                    message: {
                      id: entry.id,
                      text: entry.text,
                      ...(entry.attachments ? { attachments: entry.attachments } : {}),
                    } as Outgoing["message"],
                    at: entry.at,
                    standing: { state: "waiting" as const },
                  },
                ]
              : [],
          )
        : [],
    [entries, queueWaits],
  );
  // At work, or holding the person's messages: what Stop can reach. A subagent
  // or a server's work with no turn running isn't, and a row's × stops that;
  // nor is what waits for its engine to get ready: Edit and Remove are its.
  const unsettled =
    state !== undefined &&
    (state.running ||
      (!queueWaits &&
        entries.some(
          (entry) =>
            entry.kind === "message" &&
            entry.from.kind === "person" &&
            entry.delivery.state === "queued",
        )));
  const choosing = host && state?.connection === "needsAccess" ? host.accessChoice() : null;
  const authorName = author?.name;
  // The items its work brought, as main keeps them.
  const owner = live?.owner;
  const {
    mode,
    engineChoice,
    options,
    needed,
    optionsProblem,
    usage,
    quota,
    running,
    commands,
    journalProblem,
  } = state ?? {};
  const picker = useRef<AgentPickerHandle>(null);
  const chooseModel = useCallback(() => picker.current?.open(), []);
  const bar = useMemo(
    () =>
      owner && engine && connection && options && running !== undefined
        ? agentBar(
            owner,
            {
              engine,
              engines,
              connection,
              options,
              running,
              mode,
              engineChoice,
              needed,
              optionsProblem,
              usage,
              quota,
            },
            request,
            personAct,
            picker,
          )
        : undefined,
    [
      personAct,
      owner,
      engine,
      connection,
      options,
      running,
      mode,
      engineChoice,
      engines,
      needed,
      optionsProblem,
      usage,
      quota,
      request,
    ],
  );
  const recall = entryFacts(entries).messages;
  const stopping = state?.stopping !== undefined;

  const { side, sideClosed, actions, ownCommands, sendNow } = useConversationActions(
    owner,
    state,
    engines,
    forks,
    sides,
    quoteInChat,
    chooseModel,
    sendHeld,
  );
  // The held items open beside it as tabs, in the side question's place while
  // open; a side question asked after it takes the place back, tabs and all.
  // Each tab keeps `seen` for the item IDs it showed since it opened, so a
  // `newer` loop (a to b to a) stops on the last new item.
  const [heldBeside, setHeldBeside] = useState<{
    readonly tabs: readonly { readonly gluon: GluonRef; readonly seen: readonly string[] }[];
    readonly front: number;
    readonly from: Element | null;
  }>();
  // The window's own place takes Beside: no pane of the conversation's stays.
  if (windowBeside && heldBeside) setHeldBeside(undefined);
  const [sideAsked, setSideAsked] = useState(side?.side);
  if (side?.side !== sideAsked) {
    setSideAsked(side?.side);
    if (side) setHeldBeside(undefined);
  }
  const compact = useCompact();
  const [wasCompact, setWasCompact] = useState(compact);
  if (compact !== wasCompact) {
    setWasCompact(compact);
    if (compact) setHeldBeside(undefined);
  }
  const frontTab = heldBeside?.tabs[heldBeside.front];
  const shownBeside = frontTab && gluonKey(frontTab.gluon);
  const besideGluons = useMemo(() => heldBeside?.tabs.map((tab) => tab.gluon), [heldBeside?.tabs]);
  // Each tab follows the newer item its owner says supersedes it in place,
  // never to one that tab showed already.
  const followNewer = useCallback(
    (tabKey: string, id: string) =>
      setHeldBeside((held) => {
        if (!held) return held;
        const at = held.tabs.findIndex((tab) => gluonKey(tab.gluon) === tabKey);
        const tab = at >= 0 ? held.tabs[at] : undefined;
        if (!tab || tab.seen.includes(id)) return held;
        const nextGluon = { ...tab.gluon, id };
        const nextKey = gluonKey(nextGluon);
        const existing = held.tabs.findIndex(
          (other, index) => index !== at && gluonKey(other.gluon) === nextKey,
        );
        if (existing >= 0) {
          const tabs = held.tabs.filter((_, index) => index !== at);
          const target = existing > at ? existing - 1 : existing;
          const front = held.front === at ? target : held.front > at ? held.front - 1 : held.front;
          return { ...held, tabs, front };
        }
        return {
          ...held,
          tabs: held.tabs.map((each, index) =>
            index === at ? { gluon: nextGluon, seen: [...tab.seen, id] } : each,
          ),
        };
      }),
    [],
  );
  const selectBeside = useCallback(
    (index: number) =>
      setHeldBeside((held) =>
        !held || index < 0 || index >= held.tabs.length || index === held.front
          ? held
          : { ...held, front: index },
      ),
    [],
  );
  const closeBesideFront = useCallback(() => {
    if (!heldBeside) return;
    if (heldBeside.tabs.length <= 1) {
      setHeldBeside(undefined);
      focusBack(heldBeside.from);
      return;
    }
    setHeldBeside((held) => {
      if (!held || held.tabs.length <= 1) return undefined;
      const tabs = held.tabs.filter((_, index) => index !== held.front);
      return { ...held, tabs, front: Math.min(held.front, tabs.length - 1) };
    });
  }, [heldBeside]);
  // The window's place, where it gives one. Otherwise a side question is
  // itself beside a conversation, and a compact page has no room for a pane
  // beside: neither offers Beside.
  const beside = useMemo<Beside | null>(
    () =>
      windowBeside ??
      (at.kind === "side" || compact
        ? null
        : {
            shown: shownBeside,
            open: (gluon) =>
              setHeldBeside((held) => {
                const key = gluonKey(gluon);
                if (!held) {
                  return {
                    tabs: [{ gluon, seen: [gluon.id] }],
                    front: 0,
                    from: document.activeElement,
                  };
                }
                const atIndex = held.tabs.findIndex((tab) => gluonKey(tab.gluon) === key);
                if (atIndex >= 0)
                  return atIndex === held.front ? held : { ...held, front: atIndex };
                return {
                  ...held,
                  tabs: [...held.tabs, { gluon, seen: [gluon.id] }],
                  front: held.tabs.length,
                };
              }),
          }),
    [windowBeside, at.kind, compact, shownBeside],
  );
  // The held item open large over the conversation, as a picture opens.
  const [heldLarge, setHeldLarge] = useState<GluonRef>();
  const shownLarge = heldLarge && gluonKey(heldLarge);
  const large = useMemo<Large>(
    () => ({
      shown: shownLarge,
      open: (gluon) => setHeldLarge(gluon),
    }),
    [shownLarge],
  );
  const requests = useMemo(
    () => [
      ...(owner && asks
        ? [
            ...asks.approvals.map((approval) => ({
              owner,
              ...(authorName ? { name: authorName } : {}),
              kind: "approval" as const,
              approval,
            })),
            ...asks.questions.map((question) => ({
              owner,
              ...(authorName ? { name: authorName } : {}),
              kind: "question" as const,
              question,
            })),
            // What its helpers ask, answered in each helper's own conversation.
            ...(asks.helpers ?? []).flatMap(({ owner, call, name, approvals, questions }) => [
              ...approvals.map((approval) => ({
                owner,
                helper: { call, name },
                kind: "approval" as const,
                approval,
              })),
              ...questions.map((question) => ({
                owner,
                helper: { call, name },
                kind: "question" as const,
                question,
              })),
            ]),
          ]
        : []),
      ...confirmations,
    ],
    [owner, asks, authorName, confirmations],
  );
  // The person's messages typed while its computer was away, never sent, and
  // those it didn't answer: each goes by itself, under its ID, as soon as its
  // computer is back and the conversation read again over that connection
  // (`goesByItself`); one never sent waits for the person if the conversation
  // went on meanwhile (`WaitingMessages`).
  const front = usePageInFront();
  const shownEntries = view.status === "ready" ? view.journal.entries : NO_ENTRIES;
  const waiting = useMemo(
    () =>
      held.outgoing.filter(
        (going) => going.standing.state === "waiting" || going.standing.state === "resending",
      ),
    [held.outgoing],
  );
  const shownOwner = view.status === "ready" ? view.owner : undefined;
  const waitingOn = (going: Outgoing): WaitingFor =>
    away || !read
      ? "computer"
      : lifeGone(going, shownOwner)
        ? "gone"
        : going.standing.state === "resending"
          ? "computer"
          : going.standing.state === "waiting" && wentOn(shownEntries, going.standing.after)
            ? "person"
            : front
              ? "computer"
              : "front";
  useEffect(() => {
    const now = { live: !away, read, front, entries: shownEntries, owner: shownOwner };
    for (const going of waiting)
      if (goesByItself(going, now)) deliver(going.message.id, false, true);
  }, [waiting, away, read, front, shownEntries, shownOwner, deliver]);
  /** The journal's last entry as the window reads it now: what a message
   * typed now waits after. */
  const lastSeen = view.status === "ready" ? view.journal.entries.at(-1)?.id : undefined;
  const composer = useMemo<ConversationComposerProps>(
    () => ({
      conversation: placeKey(computer, at),
      ...(owner ? { owner } : {}),
      draft: held.draft,
      onDraftChange: outbox.setDraft,
      onSend: async (text, context, gluons, { finger }) => {
        const ready = attaching.ready();
        const staged = attaching.staged();
        const outgoing: Outgoing = {
          message: {
            id: messageId(),
            text,
            ...(ready.length ? { attachments: ready.map((item) => item.attachment) } : {}),
            ...(context.length ? { context: [...context] } : {}),
            ...(gluons.length ? { gluons: [...gluons] } : {}),
          },
          ...(staged.length ? { stagedAttachments: staged.map((item) => item.staged) } : {}),
          at: Date.now(),
          // Its computer away: it waits, never sent, measured from the
          // journal's last entry as it reads now.
          // Sent at once while live, by the one way every message goes.
          standing: { state: "waiting", ...(lastSeen ? { after: lastSeen } : {}) },
          ...(owner ? { owner } : {}),
        };
        outbox.add(outgoing);
        attaching.sent({ ready, staged, gluons });
        if (!away) deliver(outgoing.message.id, finger);
      },
      // Send while its computer is away makes a waiting message (`Standing`).
      waitsWhileAway: true,
      attachments: attaching.composer,
      gluons: attaching.gluons,
      onStop: async () => {
        // At work or holding messages: a stop gives back what of the person's waits too.
        if (!unsettled) return;
        const stopped = await turnRequest({ op: "stop" });
        if (!stopped.ok) throw failureError(stopped.problem);
      },
      // While messages wait in the turn, Stop sends them as the next one.
      ...(sendNow
        ? {
            onSendNow: async () => {
              const sent = await turnRequest({ op: "send-now", messages: sendNow });
              if (!sent.ok) throw failureError(sent.problem);
            },
          }
        : {}),
      availability,
      // Stop only over what this connection read: until then the turn shown
      // may be one that ended, and another device's be running there.
      running: unsettled && read,
      stopping,
      entries: recall,
      ...(commands ? { commands: [...commands] } : {}),
      ownCommands,
      label: boxLabel,
      // Getting ready is the conversation's to say, once: the box keeps its
      // own words, for a next message that waits behind the first.
      ...(runsOn && connection === "connecting" && availability.kind !== "blocked" && !gettingReady
        ? { placeholder: readying ? `${readying}…` : `Connecting to ${runsOn}…` }
        : noted && availability.kind === "ready"
          ? { placeholder: noted }
          : placeholder
            ? { placeholder }
            : {}),
      ...(focus !== undefined ? { focus } : {}),
      ...(journalProblem ? { journalProblem: true } : {}),
      // An open conversation's box carries its agent's controls, and
      // offers the files under the folder it works in.
      ...(owner && bar
        ? {
            bar,
            find: (query: string) => findInFolder(owner, query),
          }
        : {}),
    }),
    [
      at,
      computer,
      owner,
      held.draft,
      outbox,
      attaching,
      deliver,
      unsettled,
      request,
      sendNow,
      availability,
      stopping,
      recall,
      commands,
      ownCommands,
      boxLabel,
      connection,
      runsOn,
      readying,
      gettingReady,
      noted,
      placeholder,
      focus,
      journalProblem,
      bar,
      findInFolder,
      away,
      lastSeen,
      read,
      turnRequest,
    ],
  );
  return (
    <AgentMark.Provider value={mark}>
      <BesideContext.Provider value={beside}>
        <LargeContext.Provider value={large}>
          <ConversationStarted.Provider value={entries.length > 0}>
            <EarlierContext.Provider value={earlier}>
              <EntryDetailsContext.Provider value={entryDetails}>
                <AgentConversationView
                  life={reading}
                  folder={state?.folder}
                  label={label}
                  // What of the person's couldn't come back: after Stop, or a restart.
                  {...(held.notBack || attaching.left
                    ? { notBack: [attaching.left, held.notBack].filter(Boolean).join(" ") }
                    : {})}
                  // Read once its journal is: what came before a slow read isn't the end.
                  {...(onCaughtUp && view.status !== "loading"
                    ? { caughtUp: { at: latest, onCaughtUp } }
                    : {})}
                  {...(live && state
                    ? {
                        // A side question has no schedules, and no tools of Matter's to
                        // allow; a helper's schedules are its parent's to set.
                        ...(live.owner.kind === "side"
                          ? { allowedActions: false }
                          : live.owner.kind === "helper"
                            ? {}
                            : { schedules: live.owner }),
                        compact: {
                          owner: live.owner,
                          used: state.usage?.used,
                          cacheExpiresAt: state.cacheExpiresAt,
                          compacting: state.compacting,
                        },
                        backgroundCommands: state.backgroundCommands,
                      }
                    : {})}
                  transcript={{
                    entries,
                    // What the device kept, until it is read: nothing in it acts.
                    ...(keptCopy ? { kept: true } : {}),
                    ...(where ? { where } : {}),
                    actions,
                    ...(shownActive ? { active: shownActive } : {}),
                    ...(queueWaits ? { queueWaits } : {}),
                    ...(live && state
                      ? {
                          owner: live.owner,
                          readOnly: state.readOnly === true,
                          onPutBack: (message) =>
                            outbox.putBack(
                              () => copyBack(live.owner, message.id),
                              attaching.giveBack,
                            ),
                        }
                      : {}),
                    requests,
                    name,
                    ...(color ? { color } : {}),
                    onOpenLink,
                    onOpenAttachment: openAttachment,
                    // Once its journal is read: what is being read may hold anything.
                    ...(empty && live ? { empty } : {}),
                    // None unless it says something: with none, what shows before anything is said does.
                    ...(setup || choosing
                      ? {
                          children: (
                            <>
                              {setup}
                              {choosing}
                            </>
                          ),
                        }
                      : {}),
                  }}
                  notices={
                    <>
                      {notices}
                      {state?.stopping && (
                        <div className="conversation-stop-notice" role="status">
                          Stopping…
                        </div>
                      )}
                      {/* While the conversation can't be written, its own alert says so
                once; these, with each message's Send again, follow when that is fixed. */}
                      {/* Why the message now back in the box was refused, once, over it;
                while the conversation can't be written, its own alert says so. */}
                      {held.refused && !state?.journalProblem && (
                        <div className="conversation-problem" role="alert">
                          <span>
                            {held.refused.message}
                            {held.refused.guidance && (
                              <span className="matter-problem-guidance">
                                {" "}
                                {held.refused.guidance}
                              </span>
                            )}
                          </span>
                        </div>
                      )}
                      {!state?.journalProblem &&
                        held.outgoing.flatMap((outgoing) => {
                          const { standing } = outgoing;
                          return standing.state === "unknown" ? (
                            <div
                              key={outgoing.message.id}
                              className="conversation-problem"
                              role="alert"
                            >
                              <span>
                                {standing.problem.message}
                                {standing.problem.guidance && (
                                  <span className="matter-problem-guidance">
                                    {" "}
                                    {standing.problem.guidance}
                                  </span>
                                )}
                              </span>
                              {/* Its computer away, or the conversation it went to gone:
                            nothing can try it again. */}
                              {standing.again && !away && !lifeGone(outgoing, shownOwner) && (
                                <Button size="sm" onClick={() => deliver(outgoing.message.id)}>
                                  Send again
                                </Button>
                              )}
                            </div>
                          ) : (
                            []
                          );
                        })}
                      {view.status === "ready" && runsOn && (
                        <WaitingMessages
                          waiting={readyWaiting}
                          name={runsOn}
                          waitsFor={() => "computer"}
                          unkept={undefined}
                          now={Date.now()}
                          send={() => {}}
                          edit={(going) =>
                            void outbox.putBack(
                              () => takeBack(view.owner, going.message.id),
                              attaching.giveBack,
                            )
                          }
                          remove={(going) => void takeBack(view.owner, going.message.id)}
                        />
                      )}
                      <WaitingMessages
                        waiting={waiting}
                        name={host?.connection.name ?? "its computer"}
                        waitsFor={waitingOn}
                        unkept={held.unkept}
                        now={Date.now()}
                        send={(going) => deliver(going.message.id)}
                        edit={(going) => outbox.editBack(going.message.id, attaching.giveBack)}
                        remove={(going) => outbox.remove(going.message.id, shownOwner)}
                      />
                      <AgentNotices
                        name={name}
                        view={view}
                        {...(ended ? { gone: ended.gone } : {})}
                        retry={() => turnRequest({ op: "retry" })}
                        reconnect={() => turnRequest({ op: "reconnect" })}
                        {...(engine && host?.tooOld?.(engine) ? { retryable: false } : {})}
                        {...(host?.signInAction && engine
                          ? (() => {
                              const signIn = host.signInAction(engine);
                              return signIn
                                ? { signIn, ...(runsOn ? { engineName: runsOn } : {}) }
                                : {};
                            })()
                          : {})}
                      />
                    </>
                  }
                  composer={composer}
                  {...(ended
                    ? {
                        boxless:
                          view.status === "failed" && view.problem.code === "CONVERSATION_GONE"
                            ? null
                            : ended.line,
                      }
                    : {})}
                  // Files dropped anywhere on the conversation go with the next message.
                  {...(availability.kind === "blocked"
                    ? {}
                    : { dropFiles: (files: FileList) => attaching.composer.addFiles([...files]) })}
                  {...(heldBeside && besideGluons
                    ? {
                        aside: () => (
                          <HeldBeside
                            tabs={besideGluons}
                            front={heldBeside.front}
                            onSelect={selectBeside}
                            onNewer={followNewer}
                            onClose={closeBesideFront}
                          />
                        ),
                      }
                    : side
                      ? {
                          aside: (back: (text: string) => void) => (
                            <SideQuestion
                              key={side.side}
                              side={side}
                              name={name}
                              quoteInChat={back}
                              onOpenLink={onOpenLink}
                              onClosed={sideClosed}
                            />
                          ),
                        }
                      : {})}
                />
                {heldLarge && (
                  <GluonLarge
                    key={shownLarge}
                    gluon={heldLarge}
                    onClose={() => setHeldLarge(undefined)}
                  />
                )}
              </EntryDetailsContext.Provider>
            </EarlierContext.Provider>
          </ConversationStarted.Provider>
        </LargeContext.Provider>
      </BesideContext.Provider>
    </AgentMark.Provider>
  );
}

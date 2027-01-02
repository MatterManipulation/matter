import { createContext, type ReactNode, useContext } from "react";
import type { AgentControlsBridge, ConversationNews } from "../../sdk/agent-controls.ts";
import type { AgentEntry, AgentJournal } from "../../sdk/agent-entries.ts";
import type { AgentEngineOptions, AgentState } from "../../sdk/agent-state.ts";
import type { AgentEngine, ToolCalls } from "../../sdk/agents.ts";
import type { OpenedWindow, ToolCard } from "../../sdk/cards.ts";
import type { SendKey } from "../../sdk/chat.ts";
import type { ComputerIcon } from "../../sdk/computer-icons.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "../../sdk/confirmations.ts";
import type {
  ConversationAddress,
  ConversationTarget,
  ParentConversation,
} from "../../sdk/conversations.ts";
import type { Problem } from "../../sdk/errors.ts";
import type { ToolImage } from "../../sdk/images.ts";
import type { PageTheme } from "../../sdk/pages.ts";
import type {
  Favourite,
  IdleCompactionMode,
  ResumeMode,
  TimeFormat,
} from "../../sdk/preferences.ts";
import type { FilePlace } from "./markdown/file-paths.ts";
import type { QuarkTools } from "./tool-steps.ts";
import type { ConversationTool } from "./types.ts";

/** An engine's catalogue as its reads left it: the choices last read, with
 * why a later read failed when it did; or only why, before any answered. */
export type EngineRead =
  | { state: "ready"; options: AgentEngineOptions; problem?: Problem }
  | { state: "failed"; problem: Problem };

/** One way agents work, by its value and as the person reads it. */
export interface Access {
  value: "own" | "decides" | "asks";
  name: string;
}

/** One full entry of a conversation's journal, fetched on demand when expanded. */
type ConversationEntriesRead =
  | { ok: true; entries: readonly AgentEntry[] }
  | { ok: false; problem: Problem };

/** Host-side agent bridge, adding on-demand entry hydration outside the kit. */
export type HostAgentBridge = AgentControlsBridge & {
  conversation: AgentControlsBridge["conversation"] & {
    entries?(of: ConversationAddress, ids: readonly string[]): Promise<ConversationEntriesRead>;
  };
};

/** A change of a conversation as Matter tells its pages, with what the kit
 * leaves out: the entries told with only the rest of their text, and where in
 * it that goes (`AgentJournalKeeper.joined`). */
export type HostConversationChange = Extract<ConversationNews, { type: "change" }> & {
  change: { grown?: Readonly<Record<string, number>> };
};

/** The computer a conversation is on, as Matter's page reaches it: every
 * read, act, card and attachment of the conversation goes there, and never
 * to another computer's Matter. Its agent is absent while Matter's agents
 * there aren't reachable yet. */
export interface ConversationConnection {
  /** Its computer's ID: what the page keeps for a conversation (its draft,
   * its outbox, its reading place, its store) is that computer's, so two
   * computers' Matter conversations are two. */
  readonly computer: string;
  /** Its computer's name, as the person knows it, where the page knows it. */
  readonly name?: string | undefined;
  readonly agent: HostAgentBridge | undefined;
  /** The path its computer's own addresses (`/attachments/…`) are served
   * under on this page: none for the page's own computer. */
  readonly base: string;
  /** The requests waiting for the person there, and their answers. */
  readonly confirmations:
    | {
        snapshot(): Promise<ConfirmationRequest[]>;
        subscribe(listener: (requests: ConfirmationRequest[]) => void): () => void;
        resolve(resolution: ConfirmationResolution): Promise<{ ok: boolean; problem?: Problem }>;
      }
    | undefined;
}

/** A conversation as the device kept it when it was last read live: the
 * life it was read as, who answers in it, when it was kept, and the newest
 * part of what was said. What its agent waited on and its cards aren't kept. */
export interface KeptJournal {
  readonly owner: ParentConversation;
  readonly name: string;
  readonly at: number;
  readonly entries: readonly AgentEntry[];
}

/** What the device keeps of a computer's conversations, to draw before that
 * computer answers: Matter's phone app alone keeps any. */
export interface KeptConversations {
  /** What is kept of `conversation`, as last read, within its bounds. */
  read(conversation: ConversationTarget): KeptJournal | undefined;
  /** Keeps `journal`, the life `owner` of `conversation` as just read live,
   * answered by `name`. */
  keep(
    conversation: ConversationTarget,
    owner: ConversationAddress,
    journal: AgentJournal,
    name: string,
  ): void;
  /** Heard as what is kept changes: read as the page opens, or dropped. */
  subscribe(listener: () => void): () => void;
}

/**
 * What Matter's page gives every conversation it draws, its own agent's and
 * each quark agent's alike, so a quark's agent offers the person what
 * Matter's does. None outside Matter's page, as in a quark's own tests. It
 * sits in `@matter/ui` because that is the module the shell and every quark
 * renderer share.
 */
export interface ConversationHost {
  /** A part for computer `computer` (`name`), drawn in that computer's own
   * scope through the connection this page holds to it, given what goes
   * above its content (that computer's away line, while it is away); or why
   * it can't be (no connection to it from this page, or another Matter
   * there). Absent where the page draws for one computer alone. */
  onComputer?(
    computer: string,
    name: string,
    part: (above: ReactNode) => ReactNode,
  ): { readonly drawn: ReactNode } | { readonly cannot: string };
  /** The conversation's computer, through the connection its window is of. */
  connection: ConversationConnection;
  /** The icon of what a check reads: a quark by its ID, or a connector
   * (`claude/Gmail`), as this computer has them. */
  sourceIcon?(source: string): ReactNode;
  /** How the person reads clock times (Settings → General). */
  timeFormat: TimeFormat;
  /** Whether agents may act as the person anywhere now: any allowed action is on. */
  allowed: boolean;
  /** The allowed actions, each with its switch, which the key under every
   * conversation opens in place: drawn by Matter's page, as its Settings
   * page draws them, each switch acting at once. `close` closes the list,
   * before a press that leads to Settings. */
  allowedActions(close: () => void): ReactNode;
  /** Opens the allowed actions in Settings, where the key's list leads. */
  openAllowed(): void;
  /** Opens Settings → Providers, where the person adds an agent and sets each
   * one up: the picker under every conversation leads there. */
  openAgents(engine?: AgentEngine): void;
  /** Opens Settings → Providers scrolled to a compaction setting. */
  openCompactionSettings?(setting: "idleCompaction" | "autoCompactTargets"): void;
  /** Opens Settings → Providers scrolled to Continue interrupted work. */
  openResumeSettings?(): void;
  /** How Matter handles agents interrupted by a restart, update, or crash. */
  resumeMode?: ResumeMode;
  /** How Matter handles long idle conversations (Settings → Providers). */
  idleCompaction?: IdleCompactionMode;
  /** Optional per-engine auto-compact token target, read and saved in place. */
  autoCompactTarget?: {
    get(engine: AgentEngine): number | undefined;
    set(engine: AgentEngine, tokens: number | undefined): void;
  };
  /** The person's last model and effort per engine, shared by every picker. */
  agentChoices?: {
    get(engine: AgentEngine): Readonly<Record<string, string>> | undefined;
    remember(engine: AgentEngine, id: string, value: string): void;
  };
  /** The models the person starred, in every conversation's picker alike,
   * kept in Matter's preferences: `toggle` stars one, or unstars one
   * starred. Without it, the picker has no stars. */
  favourites?: { list: readonly Favourite[]; toggle(favourite: Favourite): void };
  /** The engines the person has, as Matter's agent says now, the same array
   * until one changes; none before it has said. A conversation's own
   * `AgentState.engines` is as of its last news, so an agent added since
   * shows in its picker only through this. Heard with `setupChanges`. */
  engines(): AgentState["engines"];
  /** The engine Matter's own agent runs on now; none until one is chosen and reported.
   * Heard with `setupChanges`. A new conversation follows it until the
   * person picks, unless its quark supplies an engine. */
  engine(): AgentEngine | undefined;
  /** The choices `engine` offers (its models, effort and the rest), as its
   * catalogue reads them now, for a conversation not started yet; rejects
   * with the coded failure when they can't be read. `chosen`: the person
   * uses this engine for the conversation, a new conversation's box open on
   * it, rather than looking at it in a list. Matter then readies what the engine needs before its first use, as
   * a download, and answers once it can; a read without it never does, and
   * may answer that the choices appear once a conversation on it starts. */
  engineOptions(
    engine: AgentEngine,
    read?: { readonly chosen?: boolean },
  ): Promise<AgentEngineOptions>;
  /** How `engine`'s catalogue stands after the latest of this run's reads,
   * whichever conversation asked: its choices as last read, and why the
   * latest read failed while that is the newest thing known; none before a
   * read answered. Heard with `subscribe`. A picker draws it at once while
   * `engineOptions` reads again. */
  engineReads: {
    get(engine: AgentEngine): EngineRead | undefined;
    subscribe(engine: AgentEngine, listener: () => void): () => void;
  };
  /** What `engine` needs of the person, where a conversation on it in
   * `connection` is: its download or its sign-in, and how those go; null when
   * it needs nothing, as it stands when asked. With no engine, the step that
   * leads to choosing one in Matter. */
  engineSetup(engine: AgentEngine | undefined, connection: AgentState["connection"]): ReactNode;
  /** Starts signing in to `engine` on its computer, where that engine signs in
   * from Matter and isn't already signing in or too old; offered beside Try
   * again when a conversation failed to start. */
  signInAction?(engine: AgentEngine): (() => void) | undefined;
  /** Whether the conversation on `engine` failed to start as its program is
   * too old (`ENGINE_TOO_OLD`): Try again would start the same one, refused
   * the same way, so only its update guidance shows. */
  tooOld?(engine: AgentEngine): boolean;
  /** Whether a conversation on `engine` in `connection` waits on the person:
   * `waiting` while its engine readies itself with nothing asked of them (a
   * download), its Send held with `why` on it; `blocked` while they must
   * act, with `placeholder` naming the act; `note` while it rests until
   * their send readies it, Send open and `placeholder` saying so;
   * `readying` while it downloads what it needs before its first use: Send
   * open, what is sent waits saying `queued`, and the conversation says
   * `why` (with `detail`) in a line of its own; `failed` while what it last
   * downloaded for any conversation failed, said with `tryAgain`, Send open,
   * as a send tries again too, and what waits saying `queued`. None when it
   * needs nothing. Heard with `setupChanges`. Without it, a conversation
   * that needs setting up is blocked. */
  engineReadiness?(
    engine: AgentEngine,
    connection: AgentState["connection"],
  ):
    | { kind: "waiting"; why: string }
    | { kind: "blocked"; placeholder: string }
    | { kind: "note"; placeholder: string }
    | { kind: "failed"; problem: Problem; tryAgain?: () => void; queued?: string }
    | { kind: "readying"; why: string; detail?: string; queued?: string }
    | undefined;
  /** Heard when what `engine`, `engines` or `engineSetup` answers may have
   * changed, and a value that changes with it, so a conversation draws again. */
  setupChanges: { subscribe(listener: () => void): () => void; get(): unknown };
  /** Dictation into the message box: whether it is on and listens now, heard
   * as those change, and the mic's press, which listens hands-free in the
   * focused field or writes what was heard. Without it, or off, the box has no mic. */
  dictation?: {
    subscribe(listener: () => void): () => void;
    state(): { on: boolean; listening: boolean; writing: boolean };
    toggle(): Promise<void>;
    /** Heard as the person types into the box while dictation is on, so Matter can say, once,
     * that they could hold the key and talk instead. */
    typing?(): void;
  };
  /** When Enter sends a message, as the person chose in Settings, and
   * whether the command key (⌘ on a Mac, Ctrl elsewhere) is held. Without
   * it, Enter sends. */
  send?: {
    key: SendKey;
    command(event: { metaKey: boolean; ctrlKey: boolean }): boolean;
  };
  /** Choosing how agents work, where a conversation waits for it. */
  accessChoice(): ReactNode;
  /** How agents work as Settings → Providers says now, named, which a read-only
   * agent's Implement leaves read-only for once the person confirms it;
   * none before they choose. */
  access?(): Access | undefined;
  /** A local image an answer shows (a `file:` address, or an absolute or
   * relative path), read from the disk by main and handed over whole, or
   * nothing when it isn't one to show. The page never loads a path itself;
   * without this, the image shows as its words and address. */
  image?(src: string, owner: ConversationAddress | undefined): Promise<Blob | undefined>;
  /** A picture a call made or returned (`images` on its record), read by
   * main from the copy Matter keeps with the conversation `owner`, or
   * nothing when it is gone; without this, a call draws none. */
  toolImage?(image: ToolImage, owner: ConversationAddress): Promise<Blob | undefined>;
  /** The quark's card a call shows (`card` on its record), drawn by the
   * quark's UI in Matter's page, or why it can't be; without this, none. */
  card?(card: ToolCard): ReactNode;
  /** The way from a call's card, or from the window the call opened, to
   * its quark's window, drawn at the end of the call's step row; nothing
   * when it has none to offer. */
  cardOpener?(card: ToolCard | undefined, opened?: OpenedWindow): ReactNode;
  /** Set where Matter's page isn't Matter's window on the computer, as in a
   * browser on another device: a page an agent shows says `pages` in its
   * place where there is no `pages` to draw it, and a file an answer names
   * opens nowhere, as it can't open in an app of the computer from there. */
  away?: { pages: string };
  /** Pages agents show (`matter_html_render`), which main serves in a session
   * of their own for a frame to load: `show` answers the URL it serves the
   * page under, with the theme, until `drop`; `heights` hears each served
   * page's height as it lays out. Without it, a page shows as its name. */
  pages?: {
    /** Served for a sandboxed `<iframe>`, as on a paired device, which has no
     * `<webview>`: its computer serves it, so it waits while that is away. */
    framed?: true;
    show(html: string, theme: PageTheme): Promise<string>;
    drop(url: string): void;
    heights(listener: (url: string, height: number) => void): () => void;
    wheels(listener: (url: string) => void): () => void;
    /** Escape pressed in a served page, which the page hears too. */
    escapes(listener: (url: string) => void): () => void;
    /** The person's type and corners as main serves pages in them: a page is
     * served anew when they change, as when its theme does. */
    look: string;
  };
  /** The app an MCP server declares for a call (`app` on its record), in a
   * sandboxed frame, reaching its own server through the conversation `owner`'s engine. */
  app?(
    call: ConversationTool & { app: NonNullable<ConversationTool["app"]> },
    owner: ConversationAddress,
  ): ReactNode;
  /** The installed quarks as a conversation shows them: a quark's icon by its
   * installation, for its agents' answers, and by its ID, for what it told the
   * agent; and its tools by the names Matter serves them under, for their
   * calls. Without it, a quark's calls read by their tool's name, and its
   * agents' answers by a dot. */
  quarks?: {
    icon(installation: string): string | undefined;
    senderIcon(id: string): string | undefined;
    /** The colour a quark's icon has in the hand, by its installation (`quarkHue`). */
    hue?(installation: string): string | undefined;
    tool: QuarkTools;
  };
  /** The kind of a computer this page reaches, by its ID, as the person
   * picked it or its system gives it: the glyph of a helper's row on another
   * computer. None for one it doesn't reach, or without it: drawn as a desktop. */
  computerIcon?(computer: string): ComputerIcon | undefined;
  /** How much of agents' work conversations show, as the person chose;
   * every step without it. */
  toolCalls?: ToolCalls;
  /** Whether a code block starts with its long lines wrapped, as Settings →
   * Chat says; each block's own Wrap changes that block. */
  wrapCode?: boolean;
  /** Runs a shell code block the person pressed Run on, in the folder of the
   * conversation `owner`, through the one running quark that serves Matter's
   * `Shell` hook; rejects with the coded failure when it didn't run. Present
   * only while exactly one running quark serves the hook: without it no block
   * offers Run. */
  runShell?(code: string, owner: ConversationAddress): Promise<void>;
  /** What the device keeps of this computer's conversations: on a phone,
   * each shows what was kept of it until its first live read answers. None
   * anywhere else, which keeps nothing. */
  kept?: KeptConversations;
  /** Matter's clock, which what moves in a conversation steps on: `listener`
   * hears each tick, while the window shows, until the returned function is
   * called. Without it, nothing moves. */
  tick?(listener: (tick: number) => void): () => void;
}

/** The conversation an answer is in: its relative image paths are read from
 * that conversation's folder, its plan's Implement goes to it, and a shell
 * block's Run runs in its folder. A message has none. */
export const AnswerOwner = createContext<ConversationAddress | undefined>(undefined);

/** The conversation's agent's own mark: each answer's sign draws it in place
 * of its quark's icon. */
export const AgentMark = createContext<ReactNode>(undefined);

export const ConversationHostContext = createContext<ConversationHost | null>(null);

/** Whether what is drawn is a copy the device kept: nothing in it reaches
 * its computer, a quark or anything live. */
export const KeptCopy = createContext(false);

/** `host` for a copy the device kept: what draws words stays (how times and
 * tool steps read, quarks' icons and tools' names), and everything that
 * reaches anything live goes: its computer's agents and requests, a quark's
 * card and its way there, a server's app, a code block's Run, an agent's
 * page. */
export function keptHost(host: ConversationHost): ConversationHost {
  const {
    card: _card,
    cardOpener: _cardOpener,
    app: _app,
    runShell: _runShell,
    pages: _pages,
    dictation: _dictation,
    kept: _kept,
    ...words
  } = host;
  return {
    ...words,
    connection: { ...host.connection, agent: undefined, confirmations: undefined },
  };
}

/** The computer of a conversation drawn with no host (a quark's own test):
 * no computer's, and the same for every such conversation. */
export const NO_COMPUTER = "";

/** The computer whose conversation a part draws, by its host (`NO_COMPUTER` with none). */
export const useConversationComputer = (): string =>
  useContext(ConversationHostContext)?.connection.computer ?? NO_COMPUTER;

/** Where the quark drawing a conversation opens a file its answers name, at
 * its line and column (`AgentConversation`'s `onOpenFile`): only there.
 * Without it, Matter opens it in the person's own app. */
export const OpensFile = createContext<((file: FilePlace) => void | Promise<void>) | undefined>(
  undefined,
);

/** Whether the conversation has started: before its first message, a choice
 * waiting for the next connection says nothing of "next time". */
export const ConversationStarted = createContext(true);

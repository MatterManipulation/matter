import { isQueued, keepEntry } from "../contract/queued-entries.ts";
import type {
  Entry,
  MessageEntry,
  QueuedEntry,
  SendingEntry,
  ToolEntry,
} from "../home/transcript.ts";
import type { ApprovalDecision } from "../sdk/agent-entries.ts";
import type { QuestionField } from "../sdk/agent-questions.ts";
import type { AgentChoice } from "../sdk/agent-state.ts";
import type { Problem } from "../sdk/errors.ts";
import type { Command } from "./commands.ts";
import type { AgentAccess, EngineId, UpdateManager } from "./engines.ts";
import type { QuotaReading } from "./quota.ts";

export type { Entry };

/** Its program here: none yet; its own installer running, by its last line;
 * there; or what failed. */
type InstallView =
  | { state: "absent" }
  | { state: "installing"; line?: string }
  | { state: "installed"; version: string }
  | { state: "failed"; problem: Problem };

/** The identity the engine reports. `unknown` until it reports one, which
 * is never shown as signed out. */
type AuthView =
  | { state: "unknown" }
  | { state: "signedOut" }
  /** `label` is who, when the engine named an account: one that runs with
   * nobody signed in (OpenCode's free models) names none. */
  | { state: "signedIn"; label?: string; detail?: string };

type SignInView =
  | { state: "idle" }
  | { state: "running"; url?: string; acceptsCode: boolean }
  | { state: "failed"; problem: Problem };

type ConnectionView =
  | { state: "stopped" }
  /** Its engine isn't installed: it connects once the person sets the engine up. */
  | { state: "needsSetup" }
  | { state: "connecting" }
  | { state: "needsSignIn" }
  /** It has no mode of its own and the person hasn't chosen how agents work:
   * nothing runs until they do, and it connects then. */
  | { state: "needsAccess" }
  /** A saved choice the session no longer offers; nothing runs until another is chosen. */
  | { state: "needsChoice"; option: string; saved: string }
  | { state: "ready" }
  | { state: "failed"; problem: Problem };

/** A switcher as the engine last advertised it, retained while at rest. */
export interface OptionView {
  id: string;
  name: string;
  current: string;
  values: { value: string; name: string; description?: string }[];
  /** The engine's own, as it says (`EngineOption.default`). */
  default?: string;
  choice?: AgentChoice;
}

/** The permission mode switch: the engine's own modes, and the one it is in. */
interface ModeView {
  current: string;
  values: { value: string; name: string; description?: string }[];
  choice?: AgentChoice;
}

/** What the agent asks to do, waiting for the person's answer. */
export interface ApprovalView {
  id: string;
  /** When the engine asked, in milliseconds: the queue of what waits for the
   * person orders by it. */
  askedAt: number;
  /** The record of the call it is for, when the engine said: the card waits
   * under that step. */
  call?: string;
  /** That call's app asks it, about a call of its own: the app stays drawn. */
  app?: true;
  title: string;
  toolKind?: ToolEntry["toolKind"];
  mcp?: ToolEntry["mcp"];
  input?: string;
  diffs?: ToolEntry["diffs"];
  /** The folder it reaches outside of (`ApprovalRequest`). */
  outside?: string;
  /** What the call would do, in one line, as its quark's tool describes it
   * (`describe`): arrives after the approval shows, when it comes at all. */
  described?: string;
  /** The engine's own options, answered with one of them exactly. */
  options: { id: string; name: string; kind: ApprovalDecision }[];
  /** The engine asks that no single stray key allow it (`ApprovalRequest`). */
  defaultToNo?: true;
}

/** A question the agent asks the person: its words, and the fields to answer,
 * whose answer `answerSchema` (`questions.ts`) checks. */
export interface QuestionView {
  id: string;
  /** Why it asks, as its producer said: only `agent`, the engine's own
   * question, may be answered by an agent. */
  kind: import("./drivers/engine.ts").QuestionRequest["kind"];
  /** When the engine asked, in milliseconds, as for an approval. */
  askedAt: number;
  /** An MCP server's own words for its form; the agent's own questions have none. */
  message?: string;
  fields: QuestionField[];
}

/** What one helper asks the person, as its parent shows it: answered in
 * the helper's own conversation, whichever box the person answers from. */
export interface HelperAsksView {
  /** The helper's own ID, which its address names. */
  helper: string;
  /** The helper's conversation, which takes the answers. */
  address: import("../sdk/conversations.ts").HelperConversation;
  /** The record of its row in this conversation. */
  call: string;
  /** Its row's words, which name it over the box. */
  name: string;
  approvals: ApprovalView[];
  questions: QuestionView[];
}

/** How full the session's context is, as the engine last reported. */
interface UsageView {
  /** Tokens in context, and the context's size. */
  used: number;
  size: number;
  /** Native auto-compact threshold reported by the engine, when known. */
  autoCompactThreshold?: number;
}

/** The program an engine runs on, as Settings → Providers says it: the
 * person's own, by its version and where it is (the home folder as ~); or
 * none. `passed` is a program of the person's that didn't start, with what
 * it last said. */
export type ProgramView =
  /** `older`: it is older than this Matter was tried with (or below the oldest
   * version Matter runs when `tooOld` is set). The manager is present
   * only where this installation can be updated (`ownUpdate`). */
  | {
      by: "person";
      version: string;
      path: string;
      manager?: UpdateManager;
      older?: { line: string; tooOld?: true };
    }
  /** `unread`: Matter couldn't read the terminal's PATH, so it may be where Matter didn't look. */
  | { by: "none"; passed?: PassedView; unread?: true };

type PassedView = { path: string; line: string };

/** How a person without an engine's program gets it here: its own installer,
 * run by Install, with `command` to run by hand if it fails; `command` alone,
 * run in a terminal (Pi); or no way on this platform yet. */
export type GetView =
  | { by: "installer"; command: string }
  | { by: "hand"; command: string }
  | { by: "none" };

/** What the release check found for this installation. Only a newer
 * release is offered. Without a verified manager the person updates it. */
export type EngineRelease =
  | { latest: string; by?: UpdateManager; problem?: never }
  | { problem: string; latest?: never; by?: never };

/** Matter running the program's update command, with the last line it
 * printed, or what it said as it failed or left the program older. */
export type UpdateView = { state: "running"; line?: string } | { state: "failed"; line?: string };

/** What an engine needs before a conversation runs on it: its program and
 * its sign-in. Settings shows them for each engine, chosen or not. */
export interface EngineView {
  /** The program it runs on, as last looked at. */
  program: ProgramView;
  /** What the engine needs before its first use (Claude's SDK), where it
   * isn't at hand: `needed`, so the person's next use downloads it;
   * `downloading`, which `doing` says in their words; or `failed`, its last
   * download's own problem, until their Try again or next use. The one state
   * a conversation, the box, Settings and the first open read. */
  firstUse?: FirstUseView;
  /** Its update, while it runs or since it failed (`engine-update.ts`). */
  update?: UpdateView;
  release?: EngineRelease;
  /** Who the engine says is signed in, once it is installed and has said. */
  identity?: { signedIn: boolean; label?: string };
  install: InstallView;
  /** How a person without its program gets it. */
  get: GetView;
  signIn: SignInView;
  /** The command that opens the person's program, by its full path, in this
   * platform's shell: Pi signs in there, and Antigravity's plugins change there. */
  openCommand?: import("./sign-in-command.ts").ShellCommand;
  /** How reading its choices stands: what the catalogue said alone. */
  optionsDiscovery?: { state: "loading" } | { state: "failed"; problem: Problem };
}

/** How what an engine needs before its first use stands (`EngineView.firstUse`). */
export type FirstUseView =
  | { state: "needed" }
  | { state: "downloading"; doing: string }
  | { state: "failed"; problem: Problem };

/** What the menu shows of a conversation: how it stands (`agentStandingOf`),
 * or `failed` for a turn that failed, and since when: each time comes from
 * the event that started the work, asked the person, or ended its turn. */
export interface ConversationActivity {
  state: import("../sdk/agent-state.ts").AgentStanding;
  since: number;
}

/** A command the agent left running in the background. */
interface BackgroundCommandView {
  /** The record of the call that started it. */
  call: string;
  command: string;
  since: number;
}

/** The conversation, on the engine chosen: its connection and what it runs. */
export interface SessionView {
  engine: EngineId;
  /** The folder this conversation's engine works in. */
  folder?: string;
  engines?: readonly import("../sdk/agents.ts").AgentEngineChoice[];
  auth: AuthView;
  connection: ConnectionView;
  options: OptionView[];
  /** Why its engine's catalogue couldn't be read while it has never connected:
   * its picker says so where the choices would be. */
  optionsProblem?: Problem | undefined;
  running: boolean;
  /** Work or something needing the person; absent at rest. Never stored. */
  activity?: ConversationActivity;
  /** Stop was asked of the running turn, which hasn't ended yet. */
  stopping?: true;
  /** The engine tries the turn's request again, as it reported: it couldn't
   * reach its service (`unreachable`), or it answered with an error. Until
   * the turn's next step or its end. */
  retrying?: "unreachable" | "problem" | undefined;
  /** Its message waits for the copy it works in to be ready (`SessionDeps.copy`). Never stored. */
  preparing?: true | undefined;
  /** A turn's ID whose cut-off holds queued messages until the person presses Continue. */
  cutOffHeld?: string;
  /** The engine runs work in the background, or Matter runs a task this
   * agent started, outside any turn, that it will answer: the conversation
   * isn't settled, and an idle quark agent doesn't rest, until it ends. */
  background?: true;
  /** The commands its agent left running in the background that still run,
   * as its engine says them: each by its call's record, with the command it
   * runs, since its call began. Only while its connection lives. */
  backgroundCommands?: readonly BackgroundCommandView[];
  /** One of its helpers works, as its row says (`Helpers`, `helperRow`). */
  helpersWorking?: true;
  /** Its running turn is in Matter's wait for its helpers (`Helpers.wait`). */
  helperWait?: true;
  /** It waits on work it started: its turn only waits, or has ended while
   * its engine's own subagents still run. Never stored. */
  blocked?: true;
  /** Its latest plan waits for the person to implement or change. Never stored. */
  planReady?: true;
  /** Messages waiting to start a turn, sent in order once the engine is
   * ready and idle: the conversation's queued records, which outlive a quit,
   * a crash and a switch of engine. */
  queued: QueuedEntry[];
  /** The transcript couldn't be written; nothing is sent until it can. */
  transcriptProblem?: Problem;
  /** Its engine says Matter's tools don't reach it, and Matter couldn't
   * connect it again: the person's line, with Reconnect, until a connection
   * says they do. Never stored. */
  toolsLost?: true;
  /** With `toolsLost`: a new connection is being made, and hasn't said yet. */
  toolsReconnecting?: true;
  /** A quark made it to change nothing: leaving its read-only mode asks the person first. */
  readOnly?: true;
  /** The live session's context, once the engine has reported it. */
  usage?: UsageView;
  /** Background idle or target compaction is running (not yet persisted). */
  compacting?: true;
  /** Exact instant when the engine's prompt cache expires (ms), when reported. */
  cacheExpiresAt?: number;
  /** The plan's limits, as the engine last reported them. */
  quota?: QuotaReading;
  /** The live session's permission mode, once connected. */
  mode?: ModeView;
  /** What the agent asks to do, waiting for the person, in the order asked. */
  approvals: ApprovalView[];
  /** What the agent asks the person, waiting for their answer, in the order asked. */
  questions: QuestionView[];
  /** What its helpers ask the person, each also shown over this
   * conversation's box: none while none asks. */
  helpers?: HelperAsksView[];
  /** The commands the live session offers, as the engine advertised them. */
  commands: Command[];
  /** The person's messages steered into the running turn that its agent
   * hasn't gone on from, in order, or, with no turn running, those a usage
   * limit holds in the queue: what Send now sends. */
  sendNow?: readonly string[];
  /** Until when a fork reads it from its engine's cache: its last turn's end
   * and `ENGINE_CACHE_MS`. */
  forkCachedUntil?: number;
}

export interface AgentView {
  engineChoice?: AgentChoice;
  /** How agents work, as the person chose; absent until they choose. */
  access?: AgentAccess;
  engines: Record<EngineId, EngineView>;
  /** The conversation; null until an engine is chosen. */
  session: SessionView | null;
  /** The helpers other computers' agents started here that work or wait on
   * the person now (`LinkedTrees`): rows of this computer's mark menu, and
   * what they ask among its waiting items. */
  linked?: readonly import("./linked-trees.ts").LinkedView[];
}

/** The conversation as the window shows it: while a switch closes the engine
 * before, the one chosen shows connecting at once, so the choice is never a
 * moment where nothing seems to happen. */
export function sessionShown(
  live: SessionView | null,
  choosing: EngineId | undefined,
): SessionView | null {
  if (!choosing || live?.engine === choosing) return live;
  return {
    engine: choosing,
    auth: { state: "unknown" },
    connection: { state: "connecting" },
    options: [],
    running: false,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
  };
}

export { isQueued, keepEntry };

/** A message on its way to the engine, which hasn't said what became of it. */
export const isSending = (entry: Entry): entry is SendingEntry =>
  (entry.kind === "user" || entry.kind === "matter") && entry.delivery.state === "sending";

/** The person's own message, sent from a box: what Stop takes back goes
 * back into it (`returning`). One that came for them has no box to go back
 * to, a schedule's run included. */
export const fromPerson = (message: MessageEntry): boolean =>
  message.kind === "user" && !message.schedule && !message.remote;

/** Each record's place in a journal's order, read from the whole journal as it
 * is now: numbers that grow along it, a record keeping its own until it moves
 * to the end (`keepEntry`). A window that holds only part of the journal knows
 * by them where a record it doesn't hold is. They last while the agent
 * process does, as its news' numbers do. */
export function makePlaces() {
  const places = new Map<string, number>();
  let next = 0;
  return (entries: Iterable<Entry>): ReadonlyMap<string, number> => {
    let before = -1;
    for (const { id } of entries) {
      const place = places.get(id);
      before = place === undefined || place < before ? next++ : place;
      places.set(id, before);
    }
    return places;
  };
}

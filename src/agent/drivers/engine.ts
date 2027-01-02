import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import type * as Stream from "effect/Stream";
import type { ConnectorAction, ConnectorList, ConnectorTool } from "../../contract/integrations.ts";
import type { ReportedImage } from "../../home/tool-images.ts";
import type { ToolEntry } from "../../home/transcript.ts";
import type { Command } from "../../sdk/agent-commands.ts";
import type { AgentFailureCause, ApprovalDecision, TurnUsage } from "../../sdk/agent-entries.ts";
import type { QuestionAnswer, QuestionField } from "../../sdk/agent-questions.ts";
import type { AgentEngine } from "../../sdk/agents.ts";
import type { JsonValue } from "../../sdk/json.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import type { ServerIdentity } from "../../sdk/mcp-apps.ts";
import type { CallShows, UnderCall } from "../protocol.ts";
import type { QuotaReading } from "../quota.ts";

export { DEFAULT_CHOICE, MODEL_OPTION } from "../../sdk/agent-state.ts";

/**
 * The one shape every engine takes in Matter. A driver speaks its engine's own
 * protocol (the Claude Agent SDK, Codex's app server, OpenCode's server, Pi's
 * RPC) and nothing of it passes this file: the runtime sees only what is
 * declared here, so an engine's change stays inside its driver, and tests
 * drive a fake one (`tests/fake-engine.ts`).
 *
 * Each driver keeps one correlation table per session: the engine's turns,
 * tool calls, subagents and messages by the engine's own IDs. Every event it
 * reports refers to an entry that table holds. An engine's update for a call
 * it never started, or a subagent with no parent, is the engine's mistake:
 * logged and dropped by the driver, never reported.
 */

declare const madeByMcpApp: unique symbol;
/** Whose words a message is: an engine with a field for it is told (Claude's
 * `origin`); on one without (Codex's), the message's own wording says. */
export type Speaker = "person" | "other";

/** An MCP server's app for one of its tools: the server, as the engine names
 * it among the person's MCP servers, the digest of its identity as the
 * engine listed it, and the `ui://` resource it declares. Only `mcpApp`
 * makes one. */
export interface McpApp {
  readonly server: string;
  readonly digest: string;
  readonly resource: string;
  readonly [madeByMcpApp]: true;
}
/** `server`'s app at `resource`; none for Matter's own server, whose tools'
 * cards draw natively, never framed, whatever its tools declare. */
export function mcpApp(server: string, digest: string, resource: string): McpApp | undefined {
  return server === MATTER_SERVER ? undefined : ({ server, digest, resource } as McpApp);
}

/** One of a server's tools an app calls, as a reading made for the call
 * lists it: read-only when its server marks it so (MCP's `readOnlyHint`). */
export interface AppTool {
  name: string;
  /** What its server calls it for people, when the engine passes it on. */
  title?: string;
  readOnly: boolean;
}

/** An app's document as its server serves it, with the resource's `_meta`
 * (MCP Apps puts its `ui.csp` there). */
export interface AppResource {
  uri: string;
  mimeType?: string;
  text: string;
  meta?: JsonValue;
}

/** What an engine is sent for one message: words and images, in order.
 * `holds`: the attached file the words name, as text, for an engine that
 * takes it inline (`Catalogue.files`); another sends the words alone. */
export type InputPart =
  | { kind: "text"; text: string; holds?: { path: string; text: string } }
  | { kind: "image"; mimeType: string; data: string };

/** An effort level as a word: "high" reads "High", and "xhigh" "Extra high". */
export const effortName = (level: string) =>
  level === "xhigh" ? "Extra high" : level.charAt(0).toUpperCase() + level.slice(1);

/** What a subagent runs on, by the names its engine gives: its model and
 * effort only as its engine reports them, never its parent's put in for one
 * it didn't. Each news of a subagent adds to what came before. */
export interface SubagentRuns {
  engine: AgentEngine;
  model?: string;
  effort?: string;
  /** For one Matter started on another engine: the access it started with,
   * in the person's words. */
  access?: string;
}

/** One option the person chooses, as the engine offers it now. */
export interface EngineOption {
  id: string;
  name: string;
  /** The value it runs with: `DEFAULT_CHOICE` while the person chose none. */
  current: string;
  /** What it can run with, and nothing else: no row stands for "the engine's own". */
  values: { value: string; name: string; description?: string }[];
  /** Which of `values` the engine runs when the person chose none, as the
   * engine itself says; none where it doesn't say. */
  default?: string;
}

/** One permission mode, Matter's name for it. */
export interface EngineMode {
  id: string;
  name: string;
  description?: string;
}

/** How a turn ended. `fast`: the engine served it in its Fast mode, which
 * its account pays extra for. A failed one carries the cause the engine
 * stated, when it is one Matter names, and what it said of the turn
 * (`report`), which only Matter's log reads: none when what ended it is
 * logged where it happened (the engine's own end, a compaction that failed). */
export type TurnEnd =
  | {
      outcome: "completed";
      limit?: "length" | "refusal";
      usage?: TurnUsage;
      fast?: true;
      /** Where the engine can cut its session after this turn: Claude's last
       * message of it, Codex's turn. A fork from this turn starts there,
       * used only with the session that reported it. */
      checkpoint?: string;
      /** The step Matter's Read only declined, as the person reads it, after
       * which the engine said nothing: it can't be told why (Antigravity). */
      declined?: string;
    }
  | { outcome: "cancelled"; usage?: TurnUsage; fast?: true }
  | {
      outcome: "failed";
      cause?: AgentFailureCause;
      /** With `signedOut`, the provider that needs sign-in when the engine
       * still offers models from other providers. */
      signInProvider?: string;
      /** With `usageLimit`: when the limit that refused this turn resets, in
       * milliseconds, where the engine said; absent when it didn't. */
      resetsAt?: number;
      report?: string;
      /** The model the engine called failed the turn, as the engine reported
       * it (an answer that failed, a connection to the model that couldn't
       * be made): the engine itself runs on, and another model is the way on. */
      model?: true;
      /** The engine's own words for the person on why, where it gave them
       * and they are words, never an API's raw answer. */
      said?: string;
      /** The engine's process or connection ended under the turn. */
      ended?: true;
      /** The account the engine runs as may not do this, as its API said
       * (an organisation's policy, a model it has no access to): it is still
       * signed in, and signing in again changes nothing. With `model`, what
       * it may not use is the model. */
      denied?: true;
      /** The model's provider says the account it bills has no credit left
       * (OpenCode's HTTP 402): no limit that resets, so nothing continues by
       * itself; credit added with that provider, or another model, goes on. */
      noCredit?: true;
      /** With `toolsRefused`: the tool the engine named, by Matter's name for
       * it where it is one of Matter's endpoint's (`ours`), by the engine's
       * otherwise. */
      tool?: { readonly name: string; readonly ours: boolean };
      /** The engine's saved session can no longer be sent to the model (e.g.
       * corrupted thinking signature): Matter resets to a fresh session with
       * catch-up context for the next turn. */
      sessionBroken?: true;
    };

/** What the engine did with a message sent while a turn ran. The driver says
 * so only once the engine has: writing the message out never means it joined.
 * - `joined`: the running turn took it.
 * - `later`: the engine runs it as a turn of its own once the running one
 *   ends, which `turn-started` names it in.
 * - `not-taken`: no turn could take it, and nothing was sent: it waits in Matter.
 * - `unknown`: the engine took it but never said what became of it, or
 *   ended before it did. */
export type SteerOutcome =
  | { kind: "joined" }
  | { kind: "later" }
  | { kind: "not-taken" }
  | { kind: "unknown" };

/** Where an event belongs: its turn (`null` for work outside any turn, as a
 * compaction the engine runs between turns), and the subagent whose work it is. */
interface Owned {
  turn: string | null;
  /** The tool call of the subagent that did this, when one did. */
  parent?: string;
}

export type { ReportedImage };

/** What a tool call is now. Each field present replaces the last; one absent
 * keeps it. */
export interface ToolReport {
  title?: string;
  status?: ToolEntry["status"];
  toolKind?: ToolEntry["toolKind"];
  /** This call waits on native subagents, as the engine's protocol says. */
  waitsForSubagents?: true;
  input?: string;
  output?: string;
  locations?: { path: string; line?: number }[];
  diffs?: { path: string; before: string | null; after: string }[];
  /** The MCP App the call's server declares for its tool (`_meta.ui.resourceUri`). */
  app?: McpApp;
  /** The MCP server and tool the call is, as the engine names them, read
   * where the engine says them: never from a title. */
  mcp?: ToolEntry["mcp"];
  /** An MCP call's result as the engine reports it (content, and structured
   * content where it gives it), for its app. */
  result?: JsonValue;
  /** The pictures it made or returned, in order. */
  images?: ReportedImage[];
}

export type EngineEvent =
  /** A turn starts, whoever started it: Matter's prompt (`turn` is the one
   * Matter gave it), a message steered in that the engine runs as a turn of
   * its own once the one it was sent into ended (`message`, Matter's ID for
   * it), or the engine itself, answering work that finished in the
   * background or a message typed in another client. Told before any event
   * of the turn, each of which carries `turn`; turns never overlap. */
  | { kind: "turn-started"; turn: string; message?: string }
  /** The turn ended, and how: told once for every turn that started. */
  | { kind: "turn-ended"; turn: string; end: TurnEnd }
  /** A piece of the agent's text. `message` groups the pieces of one message;
   * `final` marks the turn's answer, when the engine says which it is. */
  | (Owned & { kind: "text"; message: string; delta: string; final?: true })
  | (Owned & { kind: "thought"; message: string; delta: string })
  | (Owned & { kind: "tool"; call: string; report: ToolReport })
  /** More of a running command's output. */
  | (Owned & { kind: "tool-output"; call: string; chunk: string })
  /** What main shows under a call, joined to it by the driver: it goes on
   * the call's record whenever it comes, after its turn too. */
  /** `id` is main's for what it shows, the same each time it shows again. */
  | { kind: "under-call"; call: string; id: string; shows: CallShows }
  | (Owned & {
      kind: "plan";
      steps: { content: string; status: "pending" | "in_progress" | "completed" }[];
    })
  /** In plan mode: the plan the engine proposes, as Markdown. */
  | (Owned & { kind: "proposal"; id: string; text: string })
  /** A subagent's life, which is its own, not its tool call's: a background
   * one runs on after its call returns and after the turn ends. */
  | {
      kind: "subagent";
      call: string;
      state: "running" | "done" | "failed" | "stopped";
      /** A new native run, rather than progress from the current run. */
      started?: true;
      description?: string;
      /** What it runs on, as far as its engine said (`SubagentRuns`). */
      runs?: SubagentRuns;
      summary?: string;
      /** The report it handed back as it ended: its call's result. */
      report?: string;
    }
  /** Each reading present only when the engine gave it. */
  | {
      kind: "compaction";
      turn: string | null;
      state: "running" | "done" | "failed";
      trigger?: "auto" | "manual" | "idle";
      before?: number;
      after?: number;
    }
  | {
      kind: "usage";
      used: number;
      size: number;
      /** Native auto-compact threshold reported by the engine, when known. */
      autoCompactThreshold?: number;
      /** Exact instant when the engine's prompt cache expires (ms), when reported. */
      cacheExpiresAt?: number;
    }
  | { kind: "quota"; reading: QuotaReading }
  /** An advisory of the engine's own: Fast mode off, a model fallback. */
  | { kind: "notice"; text: string; severity: "info" | "warning" }
  /** The engine tries its request again, as it reports: `unreachable` when
   * it couldn't reach its service at all (no response), not that it answered
   * with an error. The turn's state until its next step or its end. */
  | { kind: "retrying"; unreachable: boolean }
  /** Who the engine runs as; `none` is signed out. */
  | { kind: "identity"; signedIn: boolean; label?: string }
  /** The person's words, typed in another client of the same session. */
  | { kind: "remote-message"; message: string; delta: string }
  /** Whether the engine runs work in the background, outside any turn, as
   * Claude's background commands and subagents: it answers once that ends,
   * so the session isn't done meanwhile. */
  | { kind: "background"; running: boolean }
  /** The commands the agent left running in the background that still run,
   * all of them each time the engine says they changed: each by the call
   * that started it, with the command it runs. */
  | { kind: "commands"; commands: readonly { call: string; command: string }[] }
  | { kind: "mode"; mode: string }
  /** The engine began another session of its own on this connection, as
   * Claude's `/clear` does, from its own structured signal (Claude's init
   * naming another `session_id`), never a command's text: Matter saves it to
   * take up again, and tells it Matter's instructions again before its next
   * prompt, since it has none of what the last one was told. */
  | { kind: "session"; id: string }
  /** The engine has news of its connection to Matter's endpoint, from a
   * structured signal of its own: the session reads it again
   * (`DriverSession.matterTools`). It carries no state, so no news can
   * overtake a newer reading. */
  | { kind: "matter-tools" }
  | { kind: "catalogue" };

/** The engine's connection to Matter's endpoint, which carries all of
 * Matter's tools: up, still being made, or down (failed, refused, or absent
 * from the engine's own list of its servers). */
export type MatterTools = "connected" | "connecting" | "lost";

/** What the agent asks to do. The options are the engine's own, offered only
 * when the driver can carry each back exactly. */
export interface ApprovalRequest {
  id: string;
  /** The step it gates, as the engine names its call: the card sits under it. */
  call?: string;
  title: string;
  /** The MCP server whose tool it is, when it is one's: a read-only agent's
   * plan runs only Matter's own. Absent means unknown, and unknown is never
   * Matter's own: read-only policy refuses it. */
  server?: string;
  toolKind?: ToolEntry["toolKind"];
  /** The MCP tool it is for, as its call's report names it. */
  mcp?: ToolEntry["mcp"];
  input?: string;
  diffs?: ToolEntry["diffs"];
  /** The conversation's folder, when what it asks is to reach outside it
   * (`input` names where), as the engine's own kind of request says. */
  outside?: string;
  options: {
    id: string;
    name: string;
    kind: ApprovalDecision;
    /** Choosing it is the person choosing this mode of the engine's for the
     * conversation, as Claude's "Allow edits for this conversation" is: Matter
     * records it as theirs before the engine hears the answer. */
    mode?: string;
  }[];
  /** The engine asks that no single stray key allow it: declining is the
   * card's first choice, and no key allows it alone. */
  defaultToNo?: true;
}

export type ApprovalAnswer =
  /** `unasked`: Matter answered for the person, from the session's mode.
   * `note`: the person's reason, with a decline only, for a driver whose
   * catalogue says it carries one (`declineNotes`). */
  | { option: string; unasked?: true; note?: string }
  /** Withdrawn, or the turn ended first. */
  | { cancelled: true };

/** The producer names why it asks. An agent question is the only kind a
 * run's caller or its owning quark may answer; a missing server never grants that capability. */
export type QuestionRequest = {
  id: string;
  /** The call that asks, by its ID as Matter reported it, under which the
   * person's reply is kept. */
  call?: string;
  /** An MCP server's own words for its form. The agent's own questions have
   * none: each field carries its question (`questionWords`). */
  message?: string;
  fields: QuestionField[];
} & (
  | { kind: "agent"; server?: never }
  /** A read-only agent's plan hears only Matter's own server. */
  | { kind: "form"; server: string }
  /** A decision Matter or a driver asks only the person to make. */
  | { kind: "confirmation"; server?: never }
);

/** One of the agent's own questions as its field reads: its short header
 * over the question itself, or the question alone. */
export const questionWords = (
  header: string | undefined,
  question: string,
): Pick<QuestionField, "title" | "description"> =>
  header?.trim() ? { title: header, description: question } : { title: question };

export type QuestionReply =
  /** `note`: Matter's line saying who answered when it wasn't the person,
   * for a driver whose catalogue says its reply carries one (`questionNotes`). */
  | { action: "accept"; content: QuestionAnswer; note?: string }
  | { action: "decline" }
  | { action: "cancel" };

/** What an agent reads for a question the person declined: every engine is
 * told in words, since none has a decline of its own that its model reads. */
export const DECLINED_TO_ANSWER = "The person declined to answer.";

/** What a session that runs turns needs. Reading the catalogue alone is
 * `EngineDriver.catalogue`, and a fork is `EngineDriver.fork`. */
export interface SessionStart {
  /** The conversation's folder: the engine's working directory. */
  readonly folder: string;
  /** Matter's MCP endpoint, which the engine connects to with the token;
   * absent for a side question, which reaches no tools of Matter's. */
  readonly endpoint?: { readonly url: string; readonly token: string };
  /** A plan the engine proposes is declined at once, with these words, and
   * still shown: nothing implements it (a side question's, a helper's, whose
   * plan is its answer). An engine whose plan ends its turn on its own needs
   * nothing for it. */
  readonly declinePlans?: string;
  /** In its read-only mode nothing it does may change anything, even where the
   * engine's plan mode lets a change through (Claude's, by a command): a
   * helper's, a side question's, and a quark's read-only agent's. There, one
   * with Matter's endpoint does its task and answers with the result, where
   * the engine's plan mode would propose a plan (Claude's and Codex's:
   * OpenCode's answers in words, and Pi has none). */
  readonly strictReadOnly?: true;
  /** The permission mode to start in: one of the driver's `modes`. */
  readonly mode: string;
  /** The engine starts without the setup `folder` and its parents supply:
   * their hooks, MCP servers, plugins, extensions, commands and settings that
   * name a program, while the person's own setup outside them loads. Set for
   * an agent a quark opened with access "read", whatever its mode later, its
   * forks, helpers and side questions, and nothing else; a driver whose engine
   * can't start so says `untrustedFolders: false`, and is never opened with it. */
  readonly untrustedFolder?: true;
  /** The person's saved choices, option ID to value. */
  readonly choices: Readonly<Record<string, string>>;
  /** The engine's session to take up again, as `DriverSession.id` named it;
   * a new one without. An engine that no longer has it, or can't take one up
   * again at all, fails with `ENGINE_SESSION_GONE`: the caller starts a new
   * one and says why. */
  readonly resume?: string;
  /** The quarks' skills, beside the person's own: each quark's skills folder
   * in its installed package, holding `skills/<name>/SKILL.md`, as main chose
   * them (`sessionSkills`). The package's root is a plugin of them, which
   * names them `matter-<quark>:<skill>` (`QUARK_PACKAGE.claudePlugin`). None
   * for a side question. */
  readonly skills?: readonly string[];
  /** Conversation instructions to attach natively when the engine supports
   * appending to its system prompt on session open (e.g. Antigravity). */
  readonly instructions?: string;
  /** Optional per-engine auto-compact token cap (e.g. Claude's native `autoCompactWindow`). */
  readonly autoCompactTarget?: number;
}

/** A new session holding another's turns up to and including its checkpoint
 * `at` (`TurnEnd.checkpoint`), the other untouched, open or not: `from.folder`
 * is where the other ran, `folder` where this one runs. `ephemeral`: kept by
 * nothing but this session, and gone with it. */
export type ForkStart = Omit<SessionStart, "resume"> & {
  from: { session: string; at: string; folder: string };
  ephemeral?: true;
};

export interface Prompt {
  readonly input: readonly InputPart[];
  readonly turn: string;
  readonly speaker: Speaker;
}

export interface Steer {
  readonly input: readonly InputPart[];
  readonly message: string;
  readonly speaker: Speaker;
  /** Run once the engine holds the message for its next step, before it says
   * what became of it; never run by an engine that takes or refuses at once. */
  readonly held?: Effect.Effect<void>;
}

/** The native option payload available to driver implementations. @public */
export interface NativeOption {
  readonly id: string;
  readonly value: string;
}

// A failure's tag is its code. `message` is for the person; `detail` holds
// what the engine said (`report`) for Matter's log; `cause` is an expected
// native failure kept whole, never the source of `message`. A defect stays a
// defect: no driver turns one into any of these.
const failureFields = {
  message: Schema.String,
  guidance: Schema.optionalKey(Schema.String),
  agentGuidance: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  cause: Schema.optionalKey(Schema.Defect()),
};

/** A carrier: which of its engine's requests a driver made, in the driver's
 * own word, and what it failed with. */
export class RequestFailed extends Data.TaggedError("RequestFailed")<{
  readonly request: string;
  readonly cause: unknown;
}> {}

/** Nobody is signed in to the engine: the person signs in, and the caller opens again. */
export class EngineSignedOut extends Schema.TaggedError<EngineSignedOut>()(
  "ENGINE_SIGNED_OUT",
  failureFields,
) {}
/** The engine has no such session to resume or fork, or can't do that at all. */
export class EngineSessionGone extends Schema.TaggedError<EngineSessionGone>()(
  "ENGINE_SESSION_GONE",
  failureFields,
) {}
/** The engine's process couldn't be started. */
export class EngineStartFailed extends Schema.TaggedError<EngineStartFailed>()(
  "ENGINE_START_FAILED",
  failureFields,
) {}
/** The person's own engine program is older than the oldest version Matter runs. */
export class EngineTooOld extends Schema.TaggedError<EngineTooOld>()(
  "ENGINE_TOO_OLD",
  failureFields,
) {}
/** What the engine needs before its first use isn't here, so it can't read
 * or run anything yet: it is readied by the person's use (`EngineFirstUse`). */
export class EngineUntilUsed extends Schema.TaggedError<EngineUntilUsed>()(
  "ENGINE_UNTIL_USED",
  failureFields,
) {}

declare const used: unique symbol;
/** What the person did that uses the engine now, which alone lets it ready
 * what it needs before its first use, as a download (`EngineFirstUse`). */
export interface Use {
  readonly [used]: UseReason;
}
/** The person's acts that use an engine: sending or answering in a
 * conversation on it (a schedule's run and a quark's send are sends),
 * choosing it for a conversation or opening a new conversation's box on it,
 * forking one, a helper's start on it, a quick answer on it, and Try again
 * on a failed readying. */
export type UseReason = "send" | "choose" | "fork" | "helper" | "quick-answer" | "try-again";
/** The person's `reason` to use an engine now. Only their acts make one:
 * a listing, a restore, a warm-up, a refresh, a Check again, an install or a
 * sign-in finishing has none, so it can't reach a download. */
export const usedFor = (reason: UseReason): Use => Object.freeze({ reason }) as unknown as Use;

/** What an engine needs before its first use, where it needs anything: only
 * Claude's SDK, downloaded from npm. */
export interface EngineFirstUse {
  /** Whether it is here, verified: never downloads. */
  readonly ready: Effect.Effect<boolean>;
  /** Readies it for `use`: asks who is signed in, and downloads only then,
   * where it isn't here, for the use `still` says the work carries once
   * that answer is back (the use itself when omitted): none, it downloads
   * nothing and answers false. The agent's view says what it does meanwhile
   * (`EngineView.firstUse`). */
  readonly prepare: (
    use: Use,
    still?: Effect.Effect<Use | undefined>,
  ) => Effect.Effect<boolean, StartFailure | EngineTooOld>;
}
/** The engine said no, and nothing changed. */
export class EngineRefused extends Schema.TaggedError<EngineRefused>()(
  "ENGINE_REFUSED",
  failureFields,
) {}
/** The engine ended before it said how this went. */
export class EngineEnded extends Schema.TaggedError<EngineEnded>()("ENGINE_ENDED", failureFields) {}
/** The engine answered what the driver can't read. */
export class EngineUnreadable extends Schema.TaggedError<EngineUnreadable>()(
  "ENGINE_UNREADABLE",
  failureFields,
) {}
/** The engine can't do this while it does something else, and didn't start. */
export class EngineBusy extends Schema.TaggedError<EngineBusy>()("ENGINE_BUSY", failureFields) {}
export class ModeRefused extends Schema.TaggedError<ModeRefused>()("MODE_REFUSED", failureFields) {}
export class OptionRefused extends Schema.TaggedError<OptionRefused>()(
  "OPTION_REFUSED",
  failureFields,
) {}
export class CompactFailed extends Schema.TaggedError<CompactFailed>()(
  "COMPACT_FAILED",
  failureFields,
) {}
export class SubagentNotStoppable extends Schema.TaggedError<SubagentNotStoppable>()(
  "SUBAGENT_NOT_STOPPABLE",
  failureFields,
) {}
export class AppUnavailable extends Schema.TaggedError<AppUnavailable>()(
  "APP_UNAVAILABLE",
  failureFields,
) {}
export class AppServerUnknown extends Schema.TaggedError<AppServerUnknown>()(
  "APP_SERVER_UNKNOWN",
  failureFields,
) {}
export class AppServerChanged extends Schema.TaggedError<AppServerChanged>()(
  "APP_SERVER_CHANGED",
  failureFields,
) {}
export class AppServerStarting extends Schema.TaggedError<AppServerStarting>()(
  "APP_SERVER_STARTING",
  failureFields,
) {}
export class AppServerStopped extends Schema.TaggedError<AppServerStopped>()(
  "APP_SERVER_STOPPED",
  failureFields,
) {}
export class AppToolUnknown extends Schema.TaggedError<AppToolUnknown>()(
  "APP_TOOL_UNKNOWN",
  failureFields,
) {}
export class AppToolRefused extends Schema.TaggedError<AppToolRefused>()(
  "APP_TOOL_REFUSED",
  failureFields,
) {}
export class AppToolChanged extends Schema.TaggedError<AppToolChanged>()(
  "APP_TOOL_CHANGED",
  failureFields,
) {}
export class AppDocumentTooLarge extends Schema.TaggedError<AppDocumentTooLarge>()(
  "APP_DOCUMENT_TOO_LARGE",
  failureFields,
) {}

/** How anything asked of an engine can fail: it said no, or it never said,
 * and then what became of the call is unknown. */
export type CallFailure = EngineRefused | EngineEnded | EngineUnreadable;
/** How starting an engine fails, for a session, a fork or a catalogue. @public */
export type StartFailure =
  | EngineSignedOut
  | EngineStartFailed
  | EngineTooOld
  | ModeRefused
  | CallFailure;
export type OpenFailure = StartFailure | EngineSessionGone;
/** The account's connectors in a session no one prompts: only tools they mark
 * read-only are listed, and only a listed one is called. */
export interface ConnectorCalls {
  readonly list: Effect.Effect<readonly ConnectorTool[], CallFailure>;
  readonly call: (
    connector: string,
    tool: string,
    input: Record<string, JsonValue>,
  ) => Effect.Effect<JsonValue, CallFailure | AppUnavailable>;
}
/** How reaching one of the engine's MCP servers for an app fails. */
type AppServerFailure =
  | AppUnavailable
  | AppServerUnknown
  | AppServerStarting
  | AppServerStopped
  | CallFailure;
type AppToolFailure =
  | AppServerFailure
  | AppServerChanged
  | AppToolUnknown
  | AppToolRefused
  | AppToolChanged;

/** Every expected failure of a driver, as it crosses a process or is stored. */
export const EngineFailure = Schema.Union([
  EngineSignedOut,
  EngineSessionGone,
  EngineStartFailed,
  EngineTooOld,
  EngineRefused,
  EngineEnded,
  EngineUnreadable,
  EngineBusy,
  ModeRefused,
  OptionRefused,
  CompactFailed,
  SubagentNotStoppable,
  AppUnavailable,
  AppServerUnknown,
  AppServerChanged,
  AppServerStarting,
  AppServerStopped,
  AppToolUnknown,
  AppToolRefused,
  AppToolChanged,
  AppDocumentTooLarge,
]);
export type EngineFailure = typeof EngineFailure.Type;

/** Everything an engine reaches in Matter. A driver only carries a request
 * and its answer, and decides none itself.
 *
 * A request stands until it is answered or the driver interrupts it, and only
 * the driver withdraws one: when the engine does, and when the request's turn
 * ends with it unanswered. The host lets its card go in the interrupted
 * effect's finalizer, never from the events it has read.
 *
 * Requests and `events` are two channels: a request can reach the host before
 * the events emitted ahead of it are read. A request that names a call is
 * made only after that call's `tool` event is emitted, so a host that needs
 * the call waits for it, and it comes. */
export interface DriverHost {
  /** The person's answer, or Matter's from the session's mode. */
  readonly approve: (request: ApprovalRequest) => Effect.Effect<ApprovalAnswer>;
  readonly ask: (question: QuestionRequest) => Effect.Effect<QuestionReply>;
  /** A question the engine asked without waiting for its answer (Codex's
   * asynchronous one): it has no request to answer or withdraw. Its card
   * outlives its turn, and the answer goes to the engine as the
   * conversation's next message; returns once the card shows. */
  readonly askAsync: (question: QuestionRequest) => Effect.Effect<void>;
}

/** The host of a connection nobody watches: every request is cancelled. */
export const noHost: DriverHost = {
  approve: () => Effect.succeed({ cancelled: true }),
  ask: () => Effect.succeed({ action: "cancel" }),
  askAsync: () => Effect.void,
};

/** `start` in a child scope of its caller's. A failed or interrupted start
 * ends its child scope before returning, even when its caller keeps the
 * conversation scope open. */
export const inOwnScope = <A, E, R>(start: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* start.pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });

export interface EngineDriver {
  readonly engine: AgentEngine;
  /** The permission modes its sessions take: one opens only in one of them. */
  readonly modes: readonly string[];
  /** Whether a decline carries the person's reason to the engine with it
   * (`ApprovalAnswer.note`); otherwise Matter tells the agent itself, right after. */
  readonly declineNotes: boolean;
  /** Whether a question's reply carries Matter's line beside its answers
   * (`QuestionReply.note`); otherwise Matter tells the agent itself, right after. */
  readonly questionNotes: boolean;
  /** Whether `open` and `fork` can start the engine as
   * `SessionStart.untrustedFolder` says, by the engine's own supported way;
   * Matter refuses such a start on an engine that can't
   * (`READ_ONLY_FOLDER_UNSUPPORTED`), before any session of it starts there. */
  readonly untrustedFolders: boolean;
  /** What it needs before its first use, readied before any deadline that
   * waits for its catalogue or a conversation's start begins. */
  readonly firstUse?: EngineFirstUse;
  /** The person's connectors, without opening a conversation. */
  readonly integrations?: (
    folder: string,
    directory?: boolean,
    plugins?: boolean,
  ) => Effect.Effect<ConnectorList, EngineUnreadable, Scope.Scope>;
  /** The account's connectors, held open for Matter to call with no turn. */
  readonly connectors?: (
    folder: string,
  ) => Effect.Effect<ConnectorCalls, StartFailure | EngineSessionGone, Scope.Scope>;
  /** Fresh logo links for these connectors, by ID. */
  readonly integrationLogos?: (
    folder: string,
    ids: readonly string[],
  ) => Effect.Effect<Readonly<Record<string, string>>, EngineUnreadable, Scope.Scope>;
  /** Codex writes its own app and plugin switches through the app server. */
  readonly setIntegration?: (
    folder: string,
    action: ConnectorAction,
  ) => Effect.Effect<void, EngineRefused | EngineUnreadable, Scope.Scope>;
  /** Who is signed in, read without taking any session up. */
  readonly identity: Effect.Effect<
    { signedIn: boolean; label?: string },
    EngineTooOld | EngineStartFailed | CallFailure
  >;
  /** What the engine offers in `folder`, read without a session that could
   * run a turn; whatever it starts for the reading ends with it. Commands
   * may be empty until a session says. It never readies what the engine
   * needs first: without it, `ENGINE_UNTIL_USED`. */
  readonly catalogue: (start: {
    readonly folder: string;
    readonly mode: string;
  }) => Effect.Effect<Catalogue, StartFailure | EngineUntilUsed>;
  /** Starts or resumes a session that lives as long as the scope. One that
   * fails or is interrupted on its way leaves nothing of the engine running
   * by the time `open` returns; the scope's end withdraws every request and
   * ends every process the session started. The driver starts processes
   * through Matter's launcher, which records them, and has it look for what
   * they started as tools start and turns end. */
  readonly open: (
    start: SessionStart,
    host: DriverHost,
  ) => Effect.Effect<DriverSession, OpenFailure, Scope.Scope>;
  /** `open`, for a fork: the saved session cut at an exact checkpoint,
   * without it being open. A fork it can't
   * make as asked fails, and is never made from the session's latest turn,
   * by replaying its words, in the source's folder instead, or kept when
   * asked ephemeral: `ENGINE_SESSION_GONE` when it has no such session or
   * checkpoint, `ENGINE_REFUSED` for a folder or an `ephemeral` it can't do. */
  readonly fork: (
    start: ForkStart,
    host: DriverHost,
  ) => Effect.Effect<DriverSession, OpenFailure, Scope.Scope>;
  /** One answer to `prompt`, from a process of the engine's own that has no
   * tools, no Matter endpoint, no skills and no session anyone keeps, working
   * in `folder` (an empty one Matter made and removes). `schema` is the answer's JSON Schema: an engine
   * with structured output is held to it (`json`); one without is asked for
   * JSON only and answers its text (`text`); Matter decodes either, so a
   * driver never repairs or guesses an answer. Interruption ends the process. */
  readonly generate: (run: GenerateRun) => Effect.Effect<GeneratedAnswer, StartFailure>;
}

export interface GenerateRun {
  readonly prompt: string;
  readonly schema: Readonly<Record<string, unknown>>;
  /** One of the engine's model values, as its catalogue lists them; absent,
   * the engine's own default model, which the driver runs at its lowest effort. */
  readonly model?: string;
  readonly folder: string;
}

export type GeneratedAnswer =
  | { readonly kind: "json"; readonly value: unknown }
  | { readonly kind: "text"; readonly text: string }
  /** The plan's usage limit stopped it, with when it resets where the engine said. */
  | { readonly kind: "limit"; readonly resetsAt?: number };

/** What the session offers now. `images` is here, not a member, because it
 * follows the model chosen. What the session can do is the members it has. */
export interface Catalogue {
  readonly options: EngineOption[];
  readonly modes: EngineMode[];
  /** The mode the session is in now: the one asked for, or the one the
   * engine landed in instead, which Matter then reconciles with the person. */
  readonly mode: string;
  /** The engine's commands, typed after `/`. */
  readonly commands: Command[];
  /** Whether the session takes images inline. */
  readonly images: boolean;
  /** It takes a text file inline: what one names outside the conversation's
   * folder it would otherwise ask to read. */
  readonly files?: boolean;
}

/** An MCP App's reach into its server, through the engine's own connection
 * to it: all three or none, since an app that can call needs the identity
 * that guards the call and the document that makes it. */
export interface McpApps {
  readonly readResource: (
    server: string,
    uri: string,
  ) => Effect.Effect<AppResource, AppServerFailure | AppDocumentTooLarge>;
  /** Which server `server` is, beyond its name. */
  readonly serverIdentity: (server: string) => Effect.Effect<ServerIdentity, AppServerFailure>;
  /** One of `server`'s tools, called for its app, never the model: only one
   * the server lets its apps call, and only while `server` is still the one
   * `digest` names. `allow` decides on the tool as listed, and its failure is
   * the call's, unchanged; what runs is then that very tool, listed again
   * (`APP_TOOL_CHANGED`). Answers the server's own result. */
  readonly callTool: <E, R>(
    server: string,
    digest: string,
    name: string,
    args: Record<string, unknown>,
    allow: (tool: AppTool) => Effect.Effect<void, E, R>,
  ) => Effect.Effect<JsonValue, AppToolFailure | E, R>;
}

export interface DriverSession {
  /** The engine's own session ID, which Matter saves to resume. */
  readonly id: string;
  /** Started with none of an earlier session's turns: not a resume, and not
   * a fork, which holds its source's up to the checkpoint. */
  readonly fresh: boolean;
  /** Exact instructions attached natively to this session's system prompt on
   * open, so the first turn need not repeat them unless they change. */
  readonly carriesInstructions?: string;
  /** Everything the session reports, in order, from its first moment: what
   * `open` produced on its way is first. One consumer; a slow one holds the
   * engine's reader back, and nothing is dropped. The ordering and
   * correlation rules are `EngineEvent`'s. The engine ending
   * without Matter ending it fails the stream, `detail.report` saying how,
   * after a `turn-ended` for any turn it cut short; it never just ends. */
  readonly events: Stream.Stream<EngineEvent, EngineEnded>;
  readonly catalogue: Effect.Effect<Catalogue>;
  /** Hands the engine Matter's message to run as the turn `turn`, after any
   * turn the engine runs of its own. Succeeds once `turn-started` names
   * `turn`; `ENGINE_REFUSED` when it never will (the engine refused it, or
   * `interrupt` took it back first), its message the person's words. */
  readonly prompt: (input: Prompt) => Effect.Effect<void, CallFailure>;
  /** Asks the running turn to stop, whoever started it, and takes back a
   * prompt that hasn't started: `turn-ended`, or the prompt's refusal, says
   * how it went. Succeeding means only that the engine was asked. */
  readonly interrupt: Effect.Effect<void, CallFailure>;
  /** The driver succeeding is the engine's confirmation. */
  readonly setMode: (mode: string) => Effect.Effect<void, ModeRefused | CallFailure>;
  readonly setOption: (option: NativeOption) => Effect.Effect<void, OptionRefused | CallFailure>;
  /** What main shows under one of this session's calls: the driver joins it
   * to its call by the engine's own ID for it, once both are known, and
   * reports it (`under-call`). Present only when the engine gives Matter's
   * endpoint its call identity; otherwise the conversation draws what it
   * shows as a row of its own (`Turns.showAsRow`). */
  readonly underCall?: (shown: UnderCall) => Effect.Effect<void>;
  /** A message into the running turn: the outcome is what the engine said
   * became of it, never a guess from having written it, and `unknown` when
   * it ended first. */
  readonly steer: (input: Steer) => Effect.Effect<SteerOutcome>;
  /** Compacts the session's context; the compaction events report it. */
  readonly compact: Effect.Effect<void, EngineBusy | CompactFailed | CallFailure>;
  /** Updates the live session's native auto-compact window without restarting,
   * when the engine supports it (Claude's `applyFlagSettings`). */
  readonly setAutoCompactTarget?: (tokens: number | undefined) => Effect.Effect<void>;
  /** Asks a subagent this engine runs, by the call that started it, to stop:
   * its `subagent` event says when it has. `told`: the engine tells its agent
   * so itself. */
  readonly stopSubagent?: (
    call: string,
  ) => Effect.Effect<{ told: boolean }, SubagentNotStoppable | CallFailure>;
  /** Asks a background command this engine runs, by the call that started
   * it, to stop: its `commands` event says when it has. `stopped`: it ran and
   * was asked; one that ended meanwhile is nothing to stop. Its engine tells
   * its agent nothing of a stop. */
  readonly stopCommand?: (call: string) => Effect.Effect<{ stopped: boolean }, CallFailure>;
  /** The person's Implement on the plan proposed as `proposal`, leaving plan
   * mode for `mode`. When the engine still holds that very plan's request it
   * is answered, so its turn carries on into the work; otherwise only the
   * mode changes. A plan the engine replaced since is never answered. An
   * engine whose plans hold no request has no `implement`: the caller sets
   * the mode and asks for the plan. */
  readonly implement?: (
    proposal: string,
    mode: string,
  ) => Effect.Effect<{ carriesOn: boolean }, ModeRefused | CallFailure>;
  readonly mcpApps?: McpApps;
  /** Lists Matter's tools again, for an engine that keeps the tools its
   * session listed whatever MCP's `tools/list_changed` says: run between
   * turns, once they moved. False when it can't yet, to be tried again
   * before the next prompt. Absent where the engine follows the
   * notification itself. */
  readonly relist?: Effect.Effect<boolean, CallFailure>;
  /** The engine's own connection to Matter's endpoint, where it can be read,
   * and made again in place without a new session where the engine offers
   * that: present only on a session that has the endpoint. */
  readonly matterTools?: {
    /** As the engine says now; nothing while it hasn't said. */
    readonly read: Effect.Effect<MatterTools | undefined, CallFailure>;
    /** Asks the engine to connect to the endpoint again, where it can;
     * `read` says how it went. */
    readonly reconnect?: Effect.Effect<void, CallFailure>;
  };
}

/** One program to start, exactly as given: nothing reads a shell. */
export interface Launch {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Its whole environment; the launcher removes ELECTRON_RUN_AS_NODE.
   * Matter’s own Node may opt in with "1"; a preload clears it before code runs. */
  readonly env: Readonly<Record<string, string>>;
}

/** How a program ended: its exit code, or the signal that ended it. */
export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
}

/** How it ended, in words for Matter's log. */
export const endedReport = ({ code, signal }: Ended) =>
  signal === null ? `it exited with code ${code}` : `it was ended by ${signal}`;

/** A program Matter started, for as long as the scope it was launched in. */
export interface Launched {
  /** Writes to its stdin; what a closed pipe refuses is dropped, and its
   * end is heard through `exited`. */
  readonly write: (text: string | Uint8Array) => Effect.Effect<void>;
  /** Its stdout as bytes, until it closes. Stderr is drained, never read:
   * it can carry credentials. */
  readonly output: Stream.Stream<Uint8Array>;
  /** How it ended, once it has. */
  readonly exited: Effect.Effect<Ended>;
  /** Records processes started since the last look, as tools start and turns
   * end. Looks never overlap; one requested meanwhile runs after the current one. */
  readonly track: Effect.Effect<void>;
}

/** How a driver starts its engine: through Matter's process ownership
 * (`src/owned-process.ts`), which records each process and ends its whole
 * group, escapees included, when the scope ends. The runtime provides it. */
export class EngineLauncher extends Context.Service<
  EngineLauncher,
  {
    readonly launch: (spec: Launch) => Effect.Effect<Launched, EngineStartFailed, Scope.Scope>;
  }
>()("@matter/EngineLauncher") {}

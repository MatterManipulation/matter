// What main gives the quark host, each as a service the host requires: the
// host imports nothing of main's, and a host without main (a quark's tests,
// Matter's own) runs on `HostPorts.layerNone`, which answers each as the host
// did when main gave it nothing.
import * as Context from "effect/Context";
import type * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { ComputerToolCall, SubagentCall, UnderCall } from "../agent/protocol.ts";
import type { SubagentResult } from "../agent/subagents.ts";
import type { ComputerToolAnswer } from "../contract/computer-agents.ts";
import type { ConnectorTool, IntegrationRequest } from "../contract/integrations.ts";
import type { ComputerChange } from "../home/computer.ts";
import type { PageDraft } from "../home/transcript.ts";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";
import type { AgentEngineOptions } from "../sdk/agent-state.ts";
import type { AgentAccess, AgentEngine } from "../sdk/agents.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  PermissionCard,
  RequestCaller,
} from "../sdk/confirmations.ts";
import type { ConversationAddress, HelperConversation } from "../sdk/conversations.ts";
import type { KitStatus, QuarkInstallFailure } from "../sdk/desktop.ts";
import { failureOf, type Problem, type WireFailure } from "../sdk/errors.ts";
import { GenerateUnavailable } from "../sdk/failures.ts";
import type { JsonValue } from "../sdk/json.ts";
import { KIT } from "../sdk/kit-version.ts";
import type { MarketplaceReply, MarketplaceRequest } from "../sdk/marketplace-requests.ts";
import type { NotificationOutcome, QuarkNotification } from "../sdk/notifications.ts";
import type { DrawnPage } from "../sdk/pages.ts";
import type { PaletteEntry, PaletteSearch } from "../sdk/palette.ts";
import type {
  QuarkInstallReply,
  QuarkInstallRequest,
  QuarkRemoveReply,
  QuarkRemoveRequest,
  QuarkRestartReply,
  QuarkRestartRequest,
  QuarkSwitchReply,
  QuarkSwitchRequest,
} from "../sdk/quark-installs.ts";
import type { QuickAnswerRequest } from "../sdk/quick-answer.ts";
import type { ConnectorEngine } from "../sdk/schedules.ts";
import type { SecretAskReply } from "../sdk/secret-requests.ts";
import type { WebEvent, WebRequest } from "../sdk/web.ts";
import type { WindowReply, WindowRequest } from "../sdk/windows.ts";
import { isThrown, type Thrown } from "../unmoved.ts";
import type { Reachable } from "./agent-address.ts";
import type { StampedAgentsRequest } from "./agents-broker.ts";
import type { AgentDescription, AgentGone, Caller, QuarkAgentCaller } from "./callers.ts";
import type { StopFollows } from "./failures.ts";
import type { QuarkIdentity } from "./identity.ts";
import type { LookChange, LookReply } from "./matter-tools/appearance.ts";
import type { ScheduleAsk, ScheduleAskReply, SecretAsk } from "./matter-tools/asks.ts";
import type {
  ComputerAddReply,
  ComputerRemoveReply,
  ComputerRenameReply,
  ComputersReply,
  ComputerUpdateReply,
} from "./matter-tools/computers.ts";
import type { QuarkOffer } from "./matter-tools/quarks.ts";
import type {
  PairAskReply,
  RemoteAccessRead,
  RemoteAccessReply,
} from "./matter-tools/remote-access.ts";
import type { PersonTurns } from "./person-turns.ts";
import type { NativeSecretRequest } from "./secret-broker.ts";
import { secretFailure } from "./secret-broker.ts";

/** How a port's work failed: its owner's coded failure, or what an owner
 * that is still promise code threw (`unmoved`). */
export type PortFailure = CodedFailure | Thrown;

/** What a port's failure is, as the quark or the host's caller reads it. */
export const unthrown = (error: PortFailure): unknown => (isThrown(error) ? error.error : error);
/** A port's failure as it crosses to the quark. */
export const wireOf = (error: PortFailure): WireFailure => failureOf(unthrown(error));

/** The host's own card asking to turn an undecided allowed action on, for
 * an agent's direct call (`Router.into`). No quark payload can supply it:
 * only main's trusted answer writes the switch, `true` at a yes and `false`
 * at Keep off, and only while the card still stands. */
export interface ActionOffer {
  readonly permission: string;
  /** What the card shows of the switch and the call, from the host alone. */
  readonly card: PermissionCard;
  /** Begins the person's answer, just before it is written: `stands` while
   * the quark is the one the card was raised for and the switch is still
   * undecided, `ended` otherwise. A yes from an agent that is no longer the
   * one that asked, as it worked then, fails (`AGENT_CHANGED`); a no is
   * always taken. Once it stands, the card waits for `answered`. */
  readonly begin: (
    decision: "confirmed" | "cancelled",
  ) => Effect.Effect<"stands" | "ended", CodedFailure>;
  /** The answer begun is over: written to the switch, or not. */
  readonly answered: (written: boolean) => Effect.Effect<void>;
}

/** A card put to the person: whether it waits for them now (one refused at
 * once, busy or with no window to answer in, doesn't), and their answer. */
export interface Asking {
  readonly waiting: boolean;
  readonly outcome: Effect.Effect<ConfirmationOutcome>;
}

/** Puts a quark's cards to the person. Only asking: who answers is main's
 * IPC alone (`ConfirmationAnswers`), which no host layer can require. */
export class Confirmations extends Context.Service<
  Confirmations,
  {
    /** Puts `input` to the person for the quark `identity`, for whoever is
     * behind the call it was asked during (`caller`), for the scope it is
     * asked in: the scope's end takes it off the queue, answered or not. */
    readonly ask: (
      identity: QuarkIdentity,
      input: ConfirmationInput,
      caller: RequestCaller | undefined,
      offer?: ActionOffer,
    ) => Effect.Effect<Asking, never, Scope.Scope>;
  }
>()("@matter/QuarkConfirmations") {}

/** Main's store of a quark's secrets, as its process asks: only under the
 * identity its channel names. */
export class SecretRequests extends Context.Service<
  SecretRequests,
  {
    readonly request: (
      identity: QuarkIdentity,
      request: NativeSecretRequest,
    ) => Effect.Effect<string | null | undefined, PortFailure>;
    /** Hears, for the scope it is asked in, each key of the quark
     * `identity`'s the person sets through Matter: never its value. */
    readonly hear: (
      identity: QuarkIdentity,
      heard: (key: string) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@matter/SecretRequests") {}

/** Why a quark process ended, so Matter knows whether interrupted agent turns
 * should carry on when the quark runs again. */
export type AgentsReleaseReason =
  | { readonly kind: "crash" }
  | { readonly kind: "stopped"; readonly follows: StopFollows };

/** Matter's agents, as quarks reach them. */
export class OwnAgents extends Context.Service<
  OwnAgents,
  {
    /** A quick answer, for the quark `identity`. */
    readonly generate: (
      identity: QuarkIdentity,
      request: QuickAnswerRequest,
    ) => Effect.Effect<unknown, PortFailure>;
    /** A request of the quark's own agents: the installation is its channel's. */
    readonly request: (
      identity: QuarkIdentity,
      request: StampedAgentsRequest,
    ) => Effect.Effect<unknown, PortFailure>;
    /** Its process ended: its agents' tokens open nothing, and they close with
     * whatever their engines run, before it may start again. Fails when what
     * they ran couldn't be verified gone. */
    readonly release: (
      identity: QuarkIdentity,
      reason?: AgentsReleaseReason,
    ) => Effect.Effect<void, PortFailure>;
    /** The quark became ready: reopen any recorded agents with cut-off work
     * ready to carry on under the person's preference. */
    readonly ready?: (identity: QuarkIdentity, title: string) => Effect.Effect<void>;
    /** What a quark tells an agent, Matter's or one whose address a call
     * brought it. */
    readonly tell: (
      from: { id: string; title: string },
      to: Reachable,
      text: string,
    ) => Effect.Effect<void, PortFailure>;
    /** The read-only tools of the connectors `engine`'s account brings, and a
     * call of one, through that engine and with no turn of it. */
    readonly connectorTools: (
      engine: ConnectorEngine,
    ) => Effect.Effect<readonly ConnectorTool[], PortFailure>;
    readonly callConnector: (
      call: Omit<Extract<IntegrationRequest, { kind: "call" }>, "kind">,
    ) => Effect.Effect<JsonValue, PortFailure>;
    /** Another quark's agent, as a quark it calls hears of it. */
    readonly describe: (agent: QuarkAgentCaller) => Effect.Effect<AgentDescription, PortFailure>;
    /** How the person lets `agent` work now. */
    readonly access: (agent: Caller) => Effect.Effect<AgentAccess, PortFailure>;
    /** The mode an agent works in now, as exactly as Matter knows it (its
     * engine's own mode, where `access` reads Plan and Asks alike): what the
     * card turning an action on is bound to. */
    readonly modeOf: (agent: Caller) => Effect.Effect<string, PortFailure>;
    /** The engine an agent of Matter's runs on now, as its conversation
     * records it (a helper's, its parent's); none for one Matter doesn't
     * run here, or whose engine it can't read. */
    readonly engineOf: (agent: Caller) => Effect.Effect<AgentEngine | undefined>;
    /** The engine `agent` itself runs on now, a helper's its own: whose
     * account's connectors it may read. None where Matter can't tell. */
    readonly runsOn: (agent: Caller) => Effect.Effect<AgentEngine | undefined>;
    /** The known access of a linked helper running here (`undefined` when
     * read-only, plan, unknown or not yet seen). */
    readonly helperAccess: (
      helper: HelperConversation,
    ) => Effect.Effect<AgentAccess | undefined, PortFailure>;
    /** Hears, for the scope it is asked in, the news of the quark
     * `identity`'s own agents: main names the installation, any revision's. */
    readonly hear: (
      identity: QuarkIdentity,
      heard: (event: OwnAgentEvent) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Hears, for the scope it is asked in, that how the person lets some
     * agent work may have changed. `immediate` skips settling bursts (e.g. a
     * linked helper's effective access changed). */
    readonly changed: (
      heard: (immediate?: boolean) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** Hears, for the scope it is asked in, each of a quark's agents deleted
     * for good: the quarks it called hear it is gone. */
    readonly deleted: (
      heard: (agent: { readonly installation: string; readonly key: string }) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@matter/OwnAgents") {}

/** One quark process's web surfaces, as it holds them. */
export interface ProcessPages {
  /** Everything the quark asks of its surfaces. A create or a dispatch, once
   * it begins, goes to its end. `person`: it was made in a call the person
   * made from the quark's own window, with nobody else behind it, as the
   * host stamped it (the inspector opens for no one else). */
  readonly request: (request: WebRequest, person: boolean) => Effect.Effect<unknown, PortFailure>;
}

/** A quark's web surfaces, in Matter's window. */
export class WebPages extends Context.Service<
  WebPages,
  {
    /** The surfaces of the process `identity` runs, which tell it their
     * events through `heard`, for the scope it is asked in: its end closes
     * them, and nothing of them reaches the process again. */
    readonly open: (
      identity: QuarkIdentity,
      heard: (event: WebEvent) => void,
    ) => Effect.Effect<ProcessPages, never, Scope.Scope>;
  }
>()("@matter/QuarkWebPages") {}

/** The person's notifications. */
export class Notices extends Context.Service<
  Notices,
  {
    readonly notify: (
      identity: QuarkIdentity,
      notification: QuarkNotification,
    ) => Effect.Effect<NotificationOutcome, PortFailure>;
  }
>()("@matter/Notices") {}

/** Matter's windows, which a quark's `open` asks for its own. */
export class Windows extends Context.Service<
  Windows,
  { readonly request: (request: WindowRequest) => Effect.Effect<WindowReply, PortFailure> }
>()("@matter/QuarkWindows") {}

/** Where each quark's palette index goes, once its places and operations
 * are the running package's. */
export class PaletteSink extends Context.Service<
  PaletteSink,
  {
    /** The index `identity`'s process published in `run`, which alone runs what it names. */
    readonly published: (
      identity: QuarkIdentity,
      run: number,
      entries: readonly PaletteEntry[],
      search: PaletteSearch | undefined,
    ) => Effect.Effect<void>;
  }
>()("@matter/PaletteSink") {}

/** The ports of this computer's loopback running quarks offer to their
 * windows on the person's other computers. */
export class LoopbackOffers extends Context.Service<
  LoopbackOffers,
  {
    /** `identity`'s run offers `port`, for the scope this runs in. */
    readonly offer: (
      identity: QuarkIdentity,
      port: number,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** The end of the offer of `port` that installation's run makes now, done
     * as it goes; none when it makes none. */
    readonly offered: (
      installation: string,
      port: number,
    ) => Effect.Effect<Deferred.Deferred<void> | undefined>;
  }
>()("@matter/LoopbackOffers") {}

/** The call an ask of main comes in: what the caller's turn hears of the
 * person deciding, and who is behind the call. */
export interface AskContext {
  readonly turns?: PersonTurns;
  /** Who is behind the call, as the person's card names it: read only when
   * the ask puts a card to the person. */
  readonly asker?: Effect.Effect<RequestCaller, PortFailure | AgentGone>;
}

const HERE = "Call it on the endpoint of a Matter that runs.";
class InstallsUnavailable extends matterFailure<InstallsUnavailable>()("INSTALLS_UNAVAILABLE", {
  message: "Matter can't install quarks here",
  guidance: HERE,
}) {}
class RemovalsUnavailable extends matterFailure<RemovalsUnavailable>()("REMOVALS_UNAVAILABLE", {
  message: "Matter can't remove quarks here",
  guidance: HERE,
}) {}
class QuarkChangesUnavailable extends matterFailure<QuarkChangesUnavailable>()(
  "QUARK_CHANGES_UNAVAILABLE",
  { message: "Matter can't turn quarks on, off or start them again here", guidance: HERE },
) {}
class MarketplacesUnavailable extends matterFailure<MarketplacesUnavailable>()(
  "MARKETPLACES_UNAVAILABLE",
  { message: "Matter has no marketplaces here", guidance: HERE },
) {}
class SecretAsksUnavailable extends matterFailure<SecretAsksUnavailable>()(
  "SECRET_ASKS_UNAVAILABLE",
  { message: "Matter can't ask for secrets here", guidance: HERE },
) {}
class SchedulesUnavailable extends matterFailure<SchedulesUnavailable>()("SCHEDULES_UNAVAILABLE", {
  message: "Matter has no schedules here",
  guidance: HERE,
}) {}
class RemoteAccessUnavailable extends matterFailure<RemoteAccessUnavailable>()(
  "REMOTE_ACCESS_UNAVAILABLE",
  { message: "Matter can't open itself to devices here", guidance: HERE },
) {}
class ComputersUnavailable extends matterFailure<ComputersUnavailable>()("COMPUTERS_UNAVAILABLE", {
  message: "Matter reaches no other computers here",
  guidance: HERE,
}) {}
class LookUnavailable extends matterFailure<LookUnavailable>()("LOOK_UNAVAILABLE", {
  message: "Matter has no look to change here",
  guidance: HERE,
}) {}
class SourcesUnavailable extends matterFailure<SourcesUnavailable>()("SOURCES_UNAVAILABLE", {
  message: "Matter can't write quarks' sources here",
  guidance: HERE,
}) {}
class PagesUnavailable extends matterFailure<PagesUnavailable>()("PAGES_UNAVAILABLE", {
  message: "Pages are drawn only in Matter's app.",
  guidance: HERE,
}) {}

/** Matter's kit as it stands, and why its workshop isn't ready while it isn't. */
export interface KitNow {
  readonly kit: KitStatus;
  readonly workshopProblem?: Problem;
}

/** What Matter's own tools ask of main: its installs, removals and
 * marketplaces, quarks' secrets and conversations' schedules from the person,
 * whether devices reach Matter and, at the person's yes, opening it to them,
 * the computers this one reaches, its name, and removing one at their yes,
 * its look,
 * its pages, quarks' sources and what its update check found, and what the
 * endpoint tells: a call's card to the conversation that made it, and who the
 * person is to an outside agent. A request's bound is the endpoint's; a reply
 * that refuses is data. */
export class MainRequests extends Context.Service<
  MainRequests,
  {
    readonly install: (
      request: QuarkInstallRequest,
      context: AskContext,
    ) => Effect.Effect<QuarkInstallReply, PortFailure>;
    readonly remove: (
      request: QuarkRemoveRequest,
      context: AskContext,
    ) => Effect.Effect<QuarkRemoveReply, PortFailure>;
    /** Turns a quark on or off on the person's card. */
    readonly switchQuark: (
      request: QuarkSwitchRequest,
      context: AskContext,
    ) => Effect.Effect<QuarkSwitchReply, PortFailure>;
    /** Starts a quark that failed again, as the person's Start again does. */
    readonly restartQuark: (
      request: QuarkRestartRequest,
    ) => Effect.Effect<QuarkRestartReply, PortFailure>;
    readonly marketplace: (
      request: MarketplaceRequest,
      context: AskContext,
    ) => Effect.Effect<MarketplaceReply, PortFailure>;
    readonly secret: (
      request: SecretAsk,
      context: AskContext,
    ) => Effect.Effect<SecretAskReply, PortFailure>;
    readonly schedule: (
      request: ScheduleAsk,
      context: AskContext,
    ) => Effect.Effect<ScheduleAskReply, PortFailure>;
    /** Whether the person's devices can reach Matter, read from Tailscale
     * now, and the devices paired. */
    readonly remoteAccess: Effect.Effect<RemoteAccessRead, PortFailure>;
    /** Turns Serve's forward of Matter on or off on the person's card. */
    readonly remoteAccessSet: (
      on: boolean,
      context: AskContext,
    ) => Effect.Effect<RemoteAccessReply, PortFailure>;
    /** Shows the person a link to pair a device with, in Matter's window,
     * and answers what became of it: nothing of the link. */
    readonly remoteAccessPair: (context: AskContext) => Effect.Effect<PairAskReply, PortFailure>;
    /** The computers this one reaches, each asked now whether it answers,
     * and where this computer's update stands. */
    readonly computers: Effect.Effect<ComputersReply, PortFailure>;
    /** Shows the person Add a computer in Matter's window, and answers what
     * became of it: nothing of its link. */
    readonly computerAdd: (context: AskContext) => Effect.Effect<ComputerAddReply, PortFailure>;
    /** Renames this computer or gives it an icon, as the person's Rename does. */
    readonly computerRename: (
      change: ComputerChange,
    ) => Effect.Effect<ComputerRenameReply, PortFailure>;
    /** Removes the computer of that name on the person's card. */
    readonly computerRemove: (
      name: string,
      context: AskContext,
    ) => Effect.Effect<ComputerRemoveReply, PortFailure>;
    /** Updates Matter on the computer of that name on the person's card. */
    readonly computerUpdate: (
      name: string,
      context: AskContext,
    ) => Effect.Effect<ComputerUpdateReply, PortFailure>;
    /** The computer an agent's `on` names, exactly as chosen: none for this
     * one; refused coded when it names none, two, or one off here. */
    readonly computerOn: (
      on: string,
    ) => Effect.Effect<
      { readonly id: string; readonly name: string; readonly device: string } | undefined,
      PortFailure
    >;
    /** One call of one of its tools on that computer, as its agents' own
     * would answer it, within `withinMs`. */
    readonly computerTool: (
      computer: string,
      call: ComputerToolCall,
      withinMs: number,
    ) => Effect.Effect<ComputerToolAnswer, PortFailure>;
    /** This computer's look, with what Settings → Appearance offers. */
    readonly appearance: Effect.Effect<LookReply, PortFailure>;
    /** Changes this computer's look at once, as Settings → Appearance
     * does, while the person allows it, and offers Undo in their window. */
    readonly appearanceSet: (change: LookChange) => Effect.Effect<LookReply, PortFailure>;
    /** The installs and updates that failed, by whoever started them, until
     * their quark builds again. */
    readonly installFailures: Effect.Effect<readonly QuarkInstallFailure[]>;
    /** Matter's kit and its workshop, as the Quarks page shows them. */
    readonly kit: Effect.Effect<KitNow>;
    /** An installed quark's source, written into the workshop. */
    readonly source: (quarkId: string) => Effect.Effect<{ folder: string }, PortFailure>;
    /** A changed quark's original at both commits, with what each side changed. */
    readonly upstream: (quarkId: string) => Effect.Effect<unknown, PortFailure>;
    /** What the last check found for a quark. */
    readonly updateOf: (quarkId: string) => Effect.Effect<QuarkOffer | undefined>;
    /** The page drawn in a hidden window as a conversation draws it; `seen`
     * adds a PNG of its top. */
    readonly drawPage: (html: string, seen: boolean) => Effect.Effect<DrawnPage, PortFailure>;
    /** Writes the page in that conversation, once it is there; refused
     * (`AGENT_GONE`) once that life of the agent has ended. */
    readonly showPage: (
      conversation: ConversationAddress,
      page: PageDraft,
    ) => Effect.Effect<void, PortFailure>;
    /** A call of Matter's subagent tools, for its caller's own conversation,
     * a helper's included, whose helpers answer it. */
    readonly subagent: (
      conversation: ConversationAddress,
      call: SubagentCall,
    ) => Effect.Effect<SubagentResult, PortFailure>;
    /** A call of Matter's subagent tools from another computer's agent,
     * through the door's tool route: a start under its origin, or a tree
     * tool in the tree its helper roots (`LinkedTrees`). */
    readonly linked: (
      caller: import("./callers.ts").ComputerCaller,
      call: SubagentCall,
    ) => Effect.Effect<SubagentResult, PortFailure>;
    /** What a quark tool's call shows, for the conversation that called:
     * which of its turns runs as the call starts (`null` when none, or when
     * it can't say), and each showing under the call. None where no
     * conversation shows it. */
    readonly underCall:
      | {
          readonly turnNow: (to: ConversationAddress) => Effect.Effect<string | null>;
          readonly show: (to: ConversationAddress, shown: UnderCall) => Effect.Effect<void>;
        }
      | undefined;
    /** What outside agents are told after Matter's instructions, such as who
     * the person is: Matter's own agents hear it in their sessions instead. */
    readonly outsideTold: Effect.Effect<string | undefined>;
    /** The version of Matter running, as its endpoint names itself. */
    readonly version: string;
    /** The engines the person has, as Matter's agents last said: nothing
     * starts for them. */
    readonly engines: Effect.Effect<readonly KnownEngine[], PortFailure>;
    /** An engine's choices. `held`: the catalogue Matter holds, or none, which
     * starts nothing; otherwise read, which starts the engine once when
     * Matter holds none. */
    readonly engineOptions: (
      engine: AgentEngine,
      held: boolean,
    ) => Effect.Effect<AgentEngineOptions | undefined, PortFailure>;
  }
>()("@matter/MainRequests") {
  /** An endpoint main gives nothing, as `@matter/testing`'s: each request is
   * refused, coded, and what main tells is nothing. */
  static readonly layerNone: Layer.Layer<MainRequests> = Layer.succeed(MainRequests, {
    install: () => Effect.fail(new InstallsUnavailable()),
    remove: () => Effect.fail(new RemovalsUnavailable()),
    switchQuark: () => Effect.fail(new QuarkChangesUnavailable()),
    restartQuark: () => Effect.fail(new QuarkChangesUnavailable()),
    marketplace: () => Effect.fail(new MarketplacesUnavailable()),
    secret: () => Effect.fail(new SecretAsksUnavailable()),
    schedule: () => Effect.fail(new SchedulesUnavailable()),
    remoteAccess: Effect.suspend(() => Effect.fail(new RemoteAccessUnavailable())),
    remoteAccessSet: () => Effect.fail(new RemoteAccessUnavailable()),
    remoteAccessPair: () => Effect.fail(new RemoteAccessUnavailable()),
    computers: Effect.suspend(() => Effect.fail(new ComputersUnavailable())),
    computerAdd: () => Effect.fail(new ComputersUnavailable()),
    computerRename: () => Effect.fail(new ComputersUnavailable()),
    computerRemove: () => Effect.fail(new ComputersUnavailable()),
    computerUpdate: () => Effect.fail(new ComputersUnavailable()),
    computerOn: () => Effect.fail(new ComputersUnavailable()),
    computerTool: () => Effect.fail(new ComputersUnavailable()),
    appearance: Effect.suspend(() => Effect.fail(new LookUnavailable())),
    appearanceSet: () => Effect.fail(new LookUnavailable()),
    installFailures: Effect.succeed([]),
    // A host with no Matter about it builds with the kit it was given.
    kit: Effect.succeed<KitNow>({ kit: { status: "ready" } }),
    source: () => Effect.fail(new SourcesUnavailable()),
    upstream: () => Effect.fail(new SourcesUnavailable()),
    updateOf: () => Effect.succeed(undefined),
    drawPage: () => Effect.fail(new PagesUnavailable()),
    showPage: () => Effect.fail(new PagesUnavailable()),
    subagent: () => Effect.fail(new EnginesUnavailable()),
    linked: () => Effect.fail(new EnginesUnavailable()),
    underCall: undefined,
    outsideTold: Effect.succeed(undefined),
    // A host with no Matter about it, as a quark's tests run it: the kit's.
    version: KIT,
    engines: Effect.suspend(() => Effect.fail(new EnginesUnavailable())),
    engineOptions: () => Effect.fail(new EnginesUnavailable()),
  });
}

/** An engine the person has, as Matter's agents last said: `ready` is
 * installed and not known to be signed out. */
export interface KnownEngine {
  readonly id: AgentEngine;
  readonly name: string;
  readonly state: "not installed" | "signed out" | "ready";
}

/** Every port the host requires. */
export type HostPorts =
  | Confirmations
  | SecretRequests
  | OwnAgents
  | WebPages
  | Notices
  | Windows
  | PaletteSink
  | LoopbackOffers;

// What a host that main gives nothing refuses with.
/** No agents of Matter's say what engines the person has. */
class EnginesUnavailable extends matterFailure<EnginesUnavailable>()("AGENT_UNAVAILABLE", {
  message: "Matter's agents aren't running here.",
  guidance: "Try again in a moment.",
}) {}
/** A quark that can't reach its agents: while it stops, or with no main to ask. */
export class AgentsUnreachable extends matterFailure<AgentsUnreachable>()("AGENTS_UNAVAILABLE", {
  message: "This quark can't reach its agents now.",
  guidance: "Try again once the quark is running.",
}) {}
class AgentsNotThere extends matterFailure<AgentsNotThere>()("AGENT_UNAVAILABLE", {
  message: "Matter's agents aren't there to take a note.",
  guidance: "Show the person what waits, so they can hand it over themselves.",
}) {}
class CallerUnknown extends matterFailure<CallerUnknown>()("AGENT_UNKNOWN", {
  message: "Matter doesn't know the agent that called.",
  guidance: "Call again once Matter's agents run.",
}) {}
class WebUnavailable extends matterFailure<WebUnavailable>()("WEB_UNAVAILABLE", {
  message: "Matter can't show web pages here.",
  guidance: "Open the quark in Matter.",
  agentGuidance: `Web surfaces need Matter's app; @matter/testing has none.`,
}) {}
class NotificationsUnavailable extends matterFailure<NotificationsUnavailable>()(
  "NOTIFICATIONS_UNAVAILABLE",
  {
    message: "Matter cannot receive notifications.",
    guidance: "Try again when Matter is available.",
  },
) {}
class NoWindowToOpen extends matterFailure<NoWindowToOpen>()("NO_WINDOW", {
  message: "There is no window to open here.",
  guidance: "Open it only in Matter's app, from a quark with a window.",
}) {}

export const HostPorts = {
  /** A host that main gives nothing: each port refuses, or does nothing, as
   * the host did when main's callback was absent. */
  layerNone: Layer.mergeAll(
    Layer.succeed(Confirmations, {
      // Every card times out: nobody is there to answer it.
      ask: () =>
        Effect.succeed({
          waiting: false,
          outcome: Effect.succeed({ decision: "timeout" as const }),
        }),
    }),
    Layer.succeed(SecretRequests, {
      request: () => Effect.fail(secretFailure("SECRET_STORE_UNAVAILABLE")),
      hear: () => Effect.void,
    }),
    Layer.succeed(OwnAgents, {
      // A host with no agent has none to ask, as a Matter where none is set up.
      generate: () => Effect.fail(new GenerateUnavailable({ reason: "signed-out" })),
      request: () => Effect.fail(new AgentsUnreachable()),
      release: () => Effect.void,
      tell: () => Effect.fail(new AgentsNotThere()),
      connectorTools: () => Effect.succeed([]),
      callConnector: () => Effect.fail(new EnginesUnavailable()),
      describe: () => Effect.fail(new CallerUnknown()),
      // Without Matter's agents to say, it asks before each change.
      access: () => Effect.succeed("asks" as const),
      engineOf: () => Effect.succeed(undefined),
      runsOn: () => Effect.succeed(undefined),
      modeOf: () => Effect.succeed("asks"),
      helperAccess: () => Effect.succeed(undefined),
      hear: () => Effect.void,
      changed: () => Effect.void,
      deleted: () => Effect.void,
    }),
    Layer.succeed(WebPages, {
      open: () =>
        Effect.succeed({
          request: () => Effect.fail(new WebUnavailable()),
        }),
    }),
    Layer.succeed(Notices, {
      notify: () => Effect.fail(new NotificationsUnavailable()),
    }),
    Layer.succeed(Windows, {
      request: () => Effect.fail(new NoWindowToOpen()),
    }),
    Layer.succeed(PaletteSink, { published: () => Effect.void }),
    Layer.succeed(LoopbackOffers, {
      offer: () => Effect.void,
      offered: () => Effect.succeed(undefined),
    }),
  ),
};

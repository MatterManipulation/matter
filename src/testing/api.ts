// `@matter/testing`: a quark's tests run it as Matter does and call it as its
// window and as an agent. Both runners answer `QuarkUnderTest`, so a test
// moves between them by its first line.

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { AgentEntry, AgentJournal } from "../sdk/agent-entries.ts";
import type { AgentEngineOptions, AgentState } from "../sdk/agent-state.ts";
import type { AgentDescriptor, AgentEngine, AgentEngineChoice } from "../sdk/agents.ts";
import type { QuarkDefinition, QuarkSpec } from "../sdk/backend/quark.ts";
import type { Notification } from "../sdk/backend/services.ts";
import type { CodedFailure, MatterFailure } from "../sdk/coded-error.ts";
import type { ConfirmationInput, ConfirmationResolution } from "../sdk/confirmations.ts";
import type { Problem } from "../sdk/errors.ts";
import type { GluonAnswer } from "../sdk/gluons-schema.ts";
import type { JsonValue } from "../sdk/json.ts";
import type { PermissionKey } from "../sdk/keys.ts";
import type { ReadonlyValue } from "../sdk/readonly-value.ts";
import type { FollowRef, MethodRef, ServiceDeclaration, StateRef } from "../sdk/service.ts";

/** An agent the quark opened under a runner; a fork names where it came from.
 * Declared here, the package's types, so they need nothing of Matter's own. */
export type ScriptedAgent = {
  key: string;
  origin?: { from: string; turn: string };
} & AgentDescriptor;

/** How the person answers one confirmation. */
export type PersonAnswer = "confirmed" | "cancelled" | Omit<ConfirmationResolution, "id">;

/** A confirmation the quark asked, and what the test answered: none while
 * the person is still deciding, or when the card closed unanswered. */
export interface Asked {
  readonly input: ConfirmationInput;
  readonly answer: PersonAnswer | undefined;
}

type Input<I> = I extends void ? [] : [input: I];

export interface AgentUnderTest<Service extends string = string> {
  /** The tools this agent sees on Matter's endpoint (omitting other quarks' `ownAgents` tools). */
  readonly tools: Effect.Effect<readonly import("@modelcontextprotocol/sdk/types.js").Tool[]>;
  /** The tool's line before a call, under this agent's identity, without running it. */
  readonly describe: <I, O, E>(
    ref: MethodRef<I, O, E, Service, string, true>,
    ...input: Input<I>
  ) => Effect.Effect<string | undefined>;
  /** Calls a declared tool as an agent; hosted runs use Matter's endpoint. */
  readonly call: <I, O, E>(
    ref: MethodRef<I, O, E, Service, string, true>,
    ...input: Input<I>
  ) => Effect.Effect<O, E | MatterFailure>;
  /** Calls a tool by its name, answering the MCP result as an agent reads it. */
  readonly mcp: (tool: string, input?: JsonValue) => Effect.Effect<CallToolResult>;
}

/** A quark running under a test, whose services are `Service`. */
export interface QuarkUnderTest<Service extends string = string> {
  readonly setup: readonly import("../sdk/setup.ts").SaidNeed[];
  /** Calls one of its methods as its window does: the person's call. */
  readonly call: <I, O, E>(
    ref: MethodRef<I, O, E, Service>,
    ...input: Input<I>
  ) => Effect.Effect<O, E | MatterFailure>;
  readonly agent: AgentUnderTest<Service>;
  /** Calls as one of this quark's own agents. Hosted runs require an opened key. */
  readonly ownAgent: (key: import("../sdk/agents.ts").AgentKey) => AgentUnderTest<Service>;
  /** A state member's value now, as a window reads it. */
  readonly read: <A>(ref: StateRef<A, Service>) => Effect.Effect<ReadonlyValue<A>>;
  /** Waits, following the member as a window does, until `holds` is true of
   * its value, and answers that value. */
  readonly until: <A>(
    ref: StateRef<A, Service>,
    holds: (value: ReadonlyValue<A>) => boolean,
  ) => Effect.Effect<ReadonlyValue<A>>;
  /** Reads a state with an input as a window does, until the scope ends,
   * which is the window leaving: its quark's work for that input runs
   * meanwhile, shared with any other reader of it. */
  readonly follow: <I, A, E>(
    ref: FollowRef<I, A, E, Service>,
    input: I,
  ) => Effect.Effect<Following<A, E>, never, Scope.Scope>;
  /** Stops the quark and starts it again on the same data, as Start again does. */
  readonly restart: Effect.Effect<void>;
  /** Stops the run, retaining Matter’s accepted index and derived needs. */
  readonly stop: Effect.Effect<void>;
  /** Turns an allowed action on or off, as the person does in Settings. */
  readonly permit: (permission: PermissionKey, on: boolean) => Effect.Effect<void, MatterFailure>;
  /** Its data folder, as its backend's `Quark.dataDir`. */
  readonly dataDir: string;
  /** What it asked the person, in order. */
  readonly asked: readonly Asked[];
  /** What it told the person, in order. */
  readonly notified: readonly Notification[];
  /** The views it opened, in order. */
  readonly opened: readonly { readonly view: string; readonly props?: JsonValue }[];
  readonly agents: ScriptedAgents;
}

/** A request the quark made of one of its agents, as a test's `refuseAgent`
 * and `agentWaits` read it: `get` reads its journal, `tell` is the quark's
 * own words and `send` the person's, with the message's `id`; `engine` is
 * what an open or a switch asks for. */
export interface AgentRequest {
  readonly op:
    | "open"
    | "get"
    | "tell"
    | "send"
    | "stop"
    | "delete"
    | "fork"
    | "answer-question"
    | "set-option"
    | "switch-engine";
  readonly key: string;
  readonly engine?: AgentEngine;
  readonly id?: string;
}

/** The quark's own agents as Matter keeps them under a runner, where no
 * engine runs: what the quark did with them, and what the test has them do.
 * Each journal is the test's to write, and reaches the quark as Matter's
 * news does. A message the quark gives an agent goes into its running turn,
 * or starts one, which runs until the test ends it. */
export interface ScriptedAgents {
  /** Each agent the quark opened, with the descriptor Matter keeps. */
  readonly opened: readonly ScriptedAgent[];
  /** What reached its agents, and Matter's, in order. */
  readonly messages: readonly ScriptedAgentMessage[];
  /** The keys it deleted, in order. */
  readonly deleted: readonly string[];
  /** The keys it stopped, in order. */
  readonly stopped: readonly string[];
  /** Waits until `holds` is true of those four. */
  readonly until: (
    holds: (agents: Pick<ScriptedAgents, "opened" | "messages" | "deleted" | "stopped">) => boolean,
  ) => Effect.Effect<void>;
  /** An agent's journal now. */
  readonly journal: (key: string) => AgentJournal;
  /** The agent's journal takes these, by their IDs: what it said or did. */
  readonly news: (
    key: string,
    change: { readonly state?: AgentState; readonly entries?: readonly AgentEntry[] },
  ) => Effect.Effect<void>;
  /** The agent is working: a turn starts. Answers its ID. */
  readonly working: (key: string) => Effect.Effect<string>;
  /** Its running turn ends, `completed` unless said, with `reply` as its final words. */
  readonly finish: (
    key: string,
    outcome?: Extract<AgentEntry, { kind: "turn" }>["outcome"],
    reply?: string,
  ) => Effect.Effect<void>;
  /** The person writes to the agent in its conversation: into its turn, or starting one. */
  readonly personWrites: (key: string, text: string) => Effect.Effect<void>;
  /** Matter read the agent's journal again whole, as after its agents
   * restarted, or, with `problem`, couldn't open it again. */
  readonly reopened: (key: string, problem?: Problem) => Effect.Effect<void>;
}

/** A state with an input as a test reads it (`follow`). */
export interface Following<A, E> {
  /** Waits until `holds` is true of its value, and answers that value; it
   * fails as the read does, with the state's declared failure or Matter's. */
  readonly until: (
    holds: (value: ReadonlyValue<A>) => boolean,
  ) => Effect.Effect<ReadonlyValue<A>, E | MatterFailure>;
}

/** What an agent was told, and which: Matter's, or the quark's own by its
 * key, with `person` when the quark sent it as the person's (`send`). */
export type ScriptedAgentMessage = { readonly text: string } & (
  | { readonly kind: "quark"; readonly key: string; readonly person?: true }
  | { readonly kind: "matter" }
);

/** Main's recorded side of a hosted quark's agents and web surfaces. */
export interface HostedQuarkUnderTest extends QuarkUnderTest {
  /** Its palette index as the person's search has it, and an entry or action
   * run as picking it does (runQuark only: the index is Matter's). */
  readonly palette: {
    readonly entries: readonly import("../sdk/palette.ts").PaletteEntry[];
    readonly run: (entry: string, action?: string) => Effect.Effect<void, MatterFailure>;
  };
  /** Turns an allowed action of a provider beside it on or off, as Settings does. */
  readonly permitProvider: (
    provider: string,
    permission: string,
    on: boolean,
  ) => Effect.Effect<void, MatterFailure>;
  /** Searches through Matter's shared gluon hub (runQuark only). */
  readonly searchGluons: (
    quark: string,
    search?: import("../sdk/gluons.ts").GluonSearch,
  ) => Effect.Effect<import("../sdk/gluons.ts").GluonPage, MatterFailure>;
  /** Follows an item until the test scope ends (runQuark only). */
  readonly watchGluon: (
    gluon: import("../sdk/gluons.ts").GluonAddress,
    hear: (state: import("../sdk/gluons.ts").GluonState | null) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;

  /** Cancels a task returned by a raw agent.mcp call. */
  readonly cancelTask: (task: string) => Effect.Effect<CallToolResult, MatterFailure>;
  readonly web: {
    readonly requests: readonly import("../sdk/web.ts").WebRequest[];
    /** Surfaces closed explicitly or released when their owner stops. */
    readonly closed: readonly string[];
    readonly emit: (event: import("../sdk/web.ts").WebEvent) => Effect.Effect<void>;
  };
  /** Lists tools as the outside agent's endpoint lists them. */
  readonly tools: Effect.Effect<readonly import("@modelcontextprotocol/sdk/types.js").Tool[]>;
}

/** What `startQuark` takes: the person, and what stands in for Matter's
 * other quarks. */
export interface StartQuarkOptions extends PersonOptions {
  /** Stands in for the quark's own layer and for the contract versions it uses. */
  readonly provide?: Layer.Any;
  /** The providers it uses whose items it holds (`Gluons.ref`), by ID: what
   * Matter would know of each. A provider it uses that isn't here reads as
   * not running. */
  readonly gluons?: Readonly<Record<string, ProviderItems>>;
}

/** A provider's items as a test stands in for them: its title, and for each
 * kind it offers what its `describe` answers of an item now. */
export interface ProviderItems {
  readonly title: string;
  readonly kinds: Readonly<Record<string, (id: string) => GluonAnswer>>;
}

/** The person a test stands in for. */
export interface PersonOptions {
  /** Answers each message an agent is told, in the agent's place (no model
   * runs): what it does next, as `quark.ownAgent(key).call`. Every message
   * is in `agents.messages` with or without it. */
  readonly onAgentMessage?: (message: ScriptedAgentMessage) => Effect.Effect<void>;

  /** `false`: Matter's agent isn't there, as while Matter starts, and telling
   * it fails `AGENT_UNAVAILABLE`. `"no-engine"`: no agent is chosen in Matter
   * yet, and telling it fails `AGENT_NO_ENGINE`. Otherwise it takes what it is told. */
  readonly matterAgent?: false | "no-engine";
  /** Refuses that request of one of the quark's agents as Matter would,
   * with this code and these words: for what a quark does when an agent
   * can't be opened, read, told, sent to, stopped, deleted, forked or
   * moved. */
  readonly refuseAgent?: (
    request: AgentRequest,
  ) => { readonly code: string; readonly message: string } | undefined;
  /** What Matter waits for before it answers that request: an open, a
   * message or a delete a test holds mid-way. */
  readonly agentWaits?: (request: AgentRequest) => Effect.Effect<void> | undefined;
  /** The engines the person has, as Matter lists them; Matter's four otherwise. */
  readonly engines?: readonly AgentEngineChoice[];
  /** What each engine offers, as `Agents.options` answers; nothing otherwise. */
  readonly engineOptions?: Readonly<Record<string, AgentEngineOptions>>;
  /** Scripted JSON answer; no engine is started. */
  readonly generate?: (
    request: import("../sdk/quick-answer.ts").QuickAnswerRequest,
  ) => Effect.Effect<unknown, import("../sdk/failures.ts").GenerateFailure>;
  /** The allowed actions turned on as it starts; all are off otherwise, as for a person. */
  readonly permissions?: Partial<Record<PermissionKey, boolean>>;
  /** How each confirmation is answered: at once, or when the effect ends, a
   * person who takes their time. Without it the card closes unanswered as
   * its call ends. */
  readonly answer?: (asked: ConfirmationInput) => PersonAnswer | Effect.Effect<PersonAnswer>;
}

export interface RunQuarkOptions extends PersonOptions {
  /** Answers dispatched web commands; surface creation and release are recorded automatically. */
  readonly web?: (
    request: import("../sdk/web.ts").WebRequest,
    signal: AbortSignal,
  ) => Effect.Effect<unknown>;

  /** Secret values available before the backend starts. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** The quark's folder: the one `matter-quark test` runs in, by default. */
  readonly folder?: string;
  /** Files in its data folder as it starts, by name. */
  readonly data?: Readonly<Record<string, string | Uint8Array>>;
  /** The allowed actions of the providers beside it turned on as they start,
   * by provider ID; all are off otherwise. */
  readonly providerPermissions?: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  /** Quarks whose contracts it uses, run beside it: each a folder, or a
   * folder with files in its data folder as it starts. It resolves once each
   * is connected. */
  readonly providers?: readonly (
    | string
    | { readonly folder: string; readonly data?: Readonly<Record<string, string | Uint8Array>> }
  )[];
}

/**
 * Runs the quark's real processes in a temporary Matter home, on the live clock.
 *
 * Builds the project's quark and starts it as Matter does until the test's
 * scope ends, which stops it and removes the home. Use `startQuark` to run
 * in-process on the test's clock instead.
 */
export type RunQuark = (
  options?: RunQuarkOptions,
) => Effect.Effect<HostedQuarkUnderTest, never, Scope.Scope>;
// Built from its folder, its services aren't known to the types, and its
// providers' methods are called through it too: any service's ref is taken.

/**
 * Runs the quark's real processes in a temporary Matter home, on the live clock.
 *
 * Builds the project's quark and starts it as Matter does until the test's
 * scope ends, which stops it and removes the home. Use `startQuark` to run
 * in-process on the test's clock instead.
 */
export declare const runQuark: RunQuark;

/** Matter's own `Poller` on the test's clock, as if a window of the quark's
 * were on screen: for a test of one layer below the quark, which
 * `startQuark` isn't given. */
export declare const testPoller: Layer.Layer<import("../sdk/backend/services.ts").Poller>;
/** Matter's own programs for a test of one layer below the quark, as
 * `startQuark`'s run has them: real programs, each ended with its scope. */
export declare const testProcesses: Layer.Layer<import("../sdk/backend/services.ts").Processes>;
/** A typed `QuarkClient` fixture for window tests, overriding any methods the
 * test cares about (`openExternal`, `openSettings`, `pickFile`, etc.). */
export declare const testClient: typeof import("./test-client.ts").testClient;
export type {
  PortCall,
  TestProblem,
  TestQuarkScope,
  TestWindow,
  TestWindowOptions,
  TestWindowPort,
  TestWindowRequest,
} from "./window-port.ts";
/** Wraps a `TestProblem` as a `MatterFailure` (`Error`) to throw inside a
 * `testWindowPort().on(...)` handler. */
export declare const testFailure: typeof import("./window-port.ts").testFailure;
/** A backend port fixture for window tests: states, follows, settings and
 * methods are stubbed and inspected through their typed refs (`set`, `lose`,
 * `on`, `fail`, `hold`, `calls`, `callsOf`, `follows`, `following`), keyed by
 * service and member. Call `.window(children, options)` to create one or more
 * independent windows sharing this backend state. */
export declare const testWindowPort: typeof import("./window-port.ts").testWindowPort;
export type { Dismissed, TestFrameActions } from "./test-frame.ts";
/** A window frame decorator for a view under test (`{ compact?, inSight?, endPanel? }`):
 * `wrap(children)` decorates a window with this frame; `actions()` reads
 * `WindowActions` / `WindowDock`; `setCompact`, `setInSight` and `setEndPanel`
 * update frame state; `runCommand(ref)` runs a `useCommand` handler; `back()`
 * triggers Back dismissal within the frame's own DOM boundary. */
export declare const testFrame: typeof import("./test-frame.ts").testFrame;
export type { TestComputer, TestPeerRequest } from "./test-peers.ts";
/** Several computers that run the quark, for a window under test: the first is
 * the window's own; `window(children, { at?, quark? })` creates an independent
 * window bound to these computers with its own route, `location`,
 * `navigationRequests`, `titleChanges` and `navigate(at)`; `away(name)` holds
 * a computer away until released; `said` records toasts. */
export declare const testPeers: typeof import("./test-peers.ts").testPeers;
export type {
  TestGluonFound,
  TestGluonQuark,
  TestGluonShowing,
  TestGluonsOptions,
} from "./test-gluons.ts";
/** Stand-in for Matter's gluon host in a window test (`GluonBox`, `GluonList`):
 * `wrap(children)` decorates the window, `opened` records opened gluons;
 * unspecified watches report `{ state: "removed" }`, unspecified searches
 * settle with no quarks, and unconfigured `turnOn`/`retry` reject. */
export declare const testGluons: typeof import("./test-gluons.ts").testGluons;
export type { TestWebPagesOptions, TestWebPlaceKind } from "./test-web-pages.ts";
/** Stand-in for Matter's web pages host in a window test (`<WebSurface>`):
 * `wrap(children)` decorates the window, `places(handle)` and `handles()`
 * report active surfaces, `over(handle)` reads overlay text, `focusRequests`
 * records accepted focus requests (ignoring inert/hidden/covered slots),
 * `end(handle)` ends a guest page, and `unavailable` simulates a device that
 * cannot draw web pages. */
export declare const testWebPages: typeof import("./test-web-pages.ts").testWebPages;
export type { TestLoopbackForward, TestLoopbackOptions } from "./test-loopback.ts";
/** Stand-in for Matter's loopback carrier in a window test (`<LoopbackView>`,
 * `useLoopbackPort`): `wrap(children)` decorates the window; `show`, `check`
 * and `forward` reject unless explicitly configured; omit the wrapper for a
 * device that carries no loopback. */
export declare const testLoopback: typeof import("./test-loopback.ts").testLoopback;

/**
 * Runs the quark in the test's own process, on the test's clock (`TestClock`).
 *
 * Starts `definition` with Matter's services over a stand-in for Matter that
 * records what reaches the person: `provide` stands in for the quark's own
 * layer and for the contract versions it uses, `gluons` for the items of their
 * providers it holds. Use `runQuark` to run the quark's real processes
 * (commands, web pages, full host checks).
 */
export declare function startQuark<D extends QuarkSpec>(
  definition: QuarkDefinition<D>,
  options?: StartQuarkOptions,
): Effect.Effect<QuarkUnderTest<NamesOf<D["services"]>>, CodedFailure, Scope.Scope>;

type NamesOf<S extends readonly ServiceDeclaration[]> = S[number] extends infer Each
  ? Each extends ServiceDeclaration<infer Name extends string>
    ? Name
    : never
  : never;

// Matter's parts, as services a quark's backend yields. Each is a key the
// host provides for the run (or, for `Call`, for one call); the static
// helpers are those keys' uses, so a requirement says what a piece of code
// needs, and `defineQuark` refuses what nothing provides.

import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import type * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { AgentEntry, AgentJournal, AgentNews } from "../agent-entries.ts";
import type { AgentEngineOptions, AgentStatus } from "../agent-state.ts";
import type {
  AgentDescriptor,
  AgentEngine,
  AgentEngineChoice,
  AgentKey,
  AgentMessage,
  PersonMessage,
} from "../agents.ts";
import type { CallAgent, CallAgentChange } from "../call-agent.ts";
import type { CallPart } from "../call-parts.ts";
import {
  type AnyCodedErrorClass,
  CodedError,
  type CodedFailure,
  type MatterFailure,
} from "../coded-error.ts";
import {
  copyAskFields,
  copyOpenedSchema,
  copyOpenFields,
  copyPlanSchema,
} from "../copies-schema.ts";
import { DISK_PATH } from "../disk.ts";
import type {
  ActionUnconfirmed,
  AgentForkRefused,
  AgentUnavailable,
  ConfirmationBusy,
  Declined,
  DependencyUnavailable,
  GenerateFailure,
  GluonGone,
  GluonKindUnknown,
  InvalidInput,
  NotListed,
  PermissionOff,
  ProcessFailed,
  StateMigrationFailed,
  StateUnreadable,
  StateWriteFailed,
  WebFailed,
} from "../failures.ts";
import { GenerateUnreadable } from "../failures.ts";
import { GLUON_LIMITS, type GluonRef } from "../gluons.ts";
import { gluonFields } from "../gluons-schema.ts";
import type { JsonValue } from "../json.ts";
import type { PermissionKey, SecretKey } from "../keys.ts";
import { Named, type NameRequest, nameOf, namePrompt } from "../naming.ts";
import type { PaletteEntry, PaletteSearch, PaletteTarget } from "../palette.ts";
import {
  type AnyContractVersion,
  type ContractIdOf,
  contractOf,
  routeOf,
  type Uses,
} from "../public-interface.ts";
import type { Mutable, ReadonlyValue } from "../readonly-value.ts";
import {
  type AnyLiveRef,
  type FollowRef,
  type MethodRef,
  matterService,
  type StateRef,
  type Wire,
  wireOf,
} from "../service.ts";
import type { SettingRef } from "../settings.ts";
import type { SetupNeed } from "../setup.ts";
import { SHELL_CODE_MAX, SHELL_HOOK } from "../shell-hook.ts";
import type { ViewDefinition } from "../views.ts";
import type {
  WebAnswer,
  WebDirectives,
  WebDispatch,
  WebEvent,
  WebHandle,
  WebProfile,
  WebRecording,
  WebSurfaceState,
} from "../web.ts";

/** The type error a call-bound service (`Windows.open`, `Person.confirm`)
 * reads as where no call is: `start`, a poll check or forked work. */
export interface OnlyInACall<Where extends string> {
  readonly "~matter/only-in-a-call": Where;
}
type NoCall<R, Where extends string> = [Extract<R, Call>] extends [never]
  ? unknown
  : OnlyInACall<Where>;

/** The type error for work whose failure isn't a `CodedError`, where only a
 * coded failure can say what went wrong. */
interface NotCoded<Where extends string> {
  readonly "~matter/fail-with-a-coded-error": Where;
}
type CodedOnly<E, Where extends string> = [Exclude<E, CodedFailure>] extends [never]
  ? unknown
  : NotCoded<Where>;

/** What a fork or a poll check runs with: what its caller had, without the
 * caller's call or scope, so work that outlives a call never acts as its
 * caller nor holds on to what ends with it. */
const runOnly = <R>(context: Context.Context<R>): Context.Context<R> =>
  Context.omit(Call, Scope.Scope)(context) as Context.Context<R>;

/** `effect` with `context` in place of the fiber's own, where
 * `provideContext` would merge into it and keep the caller's call, and with
 * the scope of whoever runs it: the run's for a fork, each check's own for a
 * poll. */
const runAs = <A, E, R>(effect: Effect.Effect<A, E, R>, context: Context.Context<R>) =>
  Effect.updateContext(effect, (owner: Context.Context<Scope.Scope>) =>
    Context.merge(context, Context.pick(Scope.Scope)(owner)),
  ) as Effect.Effect<A, E, Scope.Scope>;

/** Who called: Matter, the quark's own window, an agent, or another quark. */
export type Caller =
  | { readonly kind: "matter" }
  | { readonly kind: "window" }
  | { readonly kind: "agent" }
  | { readonly kind: "quark"; readonly quark: string; readonly title: string };

/** The call a handler serves. Only a handler has one, so what needs it
 * (`Windows.open`, `Person.confirm`) compiles only there. */
export class Call extends Context.Service<
  Call,
  {
    readonly attach: (...parts: readonly CallPart[]) => Effect.Effect<void>;
    readonly id: string;
    readonly caller: Caller;
    /** The agent behind the call where it began, through every quark it
     * reached; none for the person's or a quark's own. */
    readonly agent: CallAgent | undefined;
    /** The key of the agent behind the call when it is one of this quark's
     * own, as Matter stamped it; `caller` says whether it called directly or
     * through another quark. */
    readonly ownAgent: AgentKey | undefined;
    /** For an agent's tool call: Matter's ID for it, which the card that
     * draws its answer has too (`CardProps`), so what the handler keeps for
     * it (its progress, say) the card can find. */
    readonly toolCall?: string;
  }
>()("@matter/Call") {
  static readonly attach = (...parts: readonly CallPart[]) =>
    Call.use((call) => call.attach(...parts));
}

type ValueOf<Ref> =
  Ref extends StateRef<infer A>
    ? A
    : Ref extends Pick<FollowRef<unknown, infer A, unknown>, "kind" | "schema">
      ? A
      : never;
/** What of a state's value has an inside to change. */
type Changeable<A> = Extract<A, object>;

/** A state member's value, owned by the backend for the run: windows and
 * agents read it as it changes. */
export interface QuarkState<Ref extends AnyLiveRef, WriteFailure = never> {
  readonly ref: Ref;
  readonly get: Effect.Effect<ReadonlyValue<ValueOf<Ref>>>;
  /** Replaces it whole. A value its schema refuses is a bug: the write dies. */
  readonly set: (value: ValueOf<Ref>) => Effect.Effect<void, WriteFailure>;
  /** Changes it in place, as a draft; what changed is all that travels. The
   * draft is the object or array it is now: a state that is a number, a
   * string or a boolean has none and is `set`, and changing one that is null
   * now is a bug. */
  readonly change: [Changeable<ValueOf<Ref>>] extends [never]
    ? never
    : (
        change: (draft: Mutable<Changeable<ValueOf<Ref>>>) => void,
      ) => Effect.Effect<void, WriteFailure>;
  /** Its value now, then each new one. */
  readonly changes: Stream.Stream<ReadonlyValue<ValueOf<Ref>>>;
}

/** A copy's name (`<file>.v<n>.bak`, `<file>.v<n>.<m>.bak`), which no stored
 * file may take. */
type CopyName = `${string}.v${number}.bak`;

/** Where a stored state keeps its value, and how a file from an older
 * version becomes this one's. `File` and `Version` are what the call names,
 * so the types refuse a copy's name and a `migrate` that could never run or
 * is missing. */
export type StoredOptions<A, File extends string = string, Version extends number = 1> = {
  /** A name in the data folder, never a path or a copy's name. */
  readonly file: File & (File extends CopyName ? never : unknown);
  readonly initial: A;
  /** The shape's version, a whole number from 1: raise it when the shape
   * changes. */
  readonly version?: Version;
} & ([Version] extends [1]
  ? { readonly migrate?: undefined }
  : {
      /** A file's `data` from version `from`, as this version's value, which
       * its schema then checks. It runs once, as the state opens, and steps
       * through every version between. */
      readonly migrate: (data: unknown, from: number) => A;
    });

export class State extends Context.Service<
  State,
  {
    readonly stored: <Ref extends AnyLiveRef, File extends string, Version extends number = 1>(
      ref: Ref,
      options: StoredOptions<ValueOf<Ref>, File, Version>,
    ) => Effect.Effect<
      QuarkState<Ref, StateWriteFailed>,
      StateUnreadable | StateMigrationFailed | StateWriteFailed,
      Scope.Scope
    >;
    readonly memory: <Ref extends AnyLiveRef>(
      ref: Ref,
      initial: ValueOf<Ref>,
    ) => Effect.Effect<QuarkState<Ref>, never, Scope.Scope>;
  }
>()("@matter/State") {
  /** The member's value, kept in `file` in the quark's data folder as
   * `{ "version": n, "data": ... }`, `initial` until it has one. A file from
   * an older version is copied to `<file>.v<from>.bak` (or, where that name
   * holds other bytes, `<file>.v<from>.2.bak`, and on), then `migrate`d. It
   * fails `STATE_UNREADABLE` on a file that isn't the member's or is from a
   * newer version, `STATE_MIGRATION_FAILED` where an older one can't be
   * brought to this version, and `STATE_WRITE_FAILED` where `initial` can't
   * be saved. */
  static readonly stored = <
    Ref extends AnyLiveRef,
    File extends string,
    Version extends number = 1,
  >(
    ref: Ref,
    options: StoredOptions<ValueOf<Ref>, File, Version>,
  ) => State.use((state) => state.stored(ref, options));
  /** The member's value for this run only. */
  static readonly memory = <Ref extends AnyLiveRef>(ref: Ref, initial: ValueOf<Ref>) =>
    State.use((state) => state.memory(ref, initial));
}

/** One of the quark's places with its params, as `Palette.open` makes it:
 * where a palette entry or a notification takes the quark's window. */
export type PlaceTarget = Extract<PaletteTarget, { readonly kind: "place" }>;

/** How a person is told something, by the quark. */
export interface Notification {
  readonly title: string;
  readonly body?: string;
  /** A later notification with the same key replaces this one. */
  readonly key?: string;
  /** Where its Open takes the quark's window, made as a palette entry's
   * place is (`Palette.open(views.entry, { id })`), which Matter checks
   * against the running package; absent, where the person was in it last. */
  readonly place?: PlaceTarget;
}

/** A confirmation: what the person approves, row by row. */
export interface Confirmation {
  /** What it asks, as a question ("Deploy web-app to production?"). */
  readonly title: string;
  /** One sentence naming the consequence, where the title and rows don't. */
  readonly summary?: string;
  /** What the person reads to decide, fact by fact; `warn` draws the eye. */
  readonly rows?: readonly {
    readonly label: string;
    readonly value: string;
    readonly warn?: boolean;
  }[];
  /** The approving button's words: the action ("Send"). */
  readonly confirmLabel: string;
  /** The declining button's words, in place of Decline ("Deny"). */
  readonly declineLabel?: string;
  /** Draws the action as destructive. */
  readonly danger?: true;
  /** The exact words the person types before the button enables. */
  readonly typeToConfirm?: string;
  /** Enter never confirms it, and declining reads first. */
  readonly deliberate?: true;
  /** Reading under the rows: release notes, an exact request. */
  readonly details?: {
    /** Its heading; left out, none is drawn. */
    readonly label?: string;
    readonly items: readonly {
      /** Left out, the item is its body alone. */
      readonly title?: string;
      readonly body: string;
      readonly code?: boolean;
    }[];
  };
  /** What the action writes, file by file, drawn as a diff: write exactly
   * `after` once confirmed, over exactly `before` (null for a new file). */
  readonly diffs?: readonly {
    readonly path: string;
    readonly before: string | null;
    readonly after: string;
  }[];
}

/** A confirmation that takes a value only the person can give (a one-time
 * code), typed into the card: it never reaches an agent, a log or the
 * quark's state unless the quark puts it there. */
export interface TypedAsk extends Confirmation {
  readonly input: {
    readonly label: string;
    readonly placeholder?: string;
    /** Where the person gets the value: a page Matter opens in their browser. */
    readonly source?: { readonly label: string; readonly url: string };
    /** Anchored regex source the value must match (`^\\d{6}$`). */
    readonly pattern?: string;
    /** Masked, and kept out of autofill: a password. */
    readonly secret?: true;
  };
}

/** A confirmation with two ways to say yes ("Allow once", "Always allow"). */
export interface ChoiceAsk extends Confirmation {
  readonly alternative: { readonly label: string };
}

/** Asked outside a call: under the allowed action it needs, if any, which
 * Matter checks before the card and at the yes. */
type Permitted<Ask> = Ask & { readonly permission?: PermissionKey };

/** What a confirmation can fail with: the person's no (with the note they
 * gave, if any), a card that closed unanswered, too many waiting, or the
 * allowed action it needs off. */
type Refused = Declined | ActionUnconfirmed | ConfirmationBusy | PermissionOff;

export class Person extends Context.Service<
  Person,
  {
    /** Needs the call it asks in: however it is reached, it compiles only
     * in a handler. */
    readonly confirm: (ask: Confirmation) => Effect.Effect<void, Refused, Call>;
    /** What the person typed, redacted. */
    readonly ask: (ask: TypedAsk) => Effect.Effect<Redacted.Redacted<string>, Refused, Call>;
    /** Which of the two ways to say yes they took. */
    readonly pick: (ask: ChoiceAsk) => Effect.Effect<"confirm" | "alternative", Refused, Call>;
    /** Succeeds once Matter has it. Fails with Matter's word on why it didn't
     * show: the person hasn't let the quark notify them yet
     * (`NOTIFICATIONS_OFF`), or it notified too often (`NOTIFICATIONS_LIMIT`,
     * with when the next may go). */
    readonly notify: (notification: Notification) => Effect.Effect<void, MatterFailure>;
  }
>()("@matter/Person") {
  /** Asks the person, in the call: it succeeds on their yes and fails
   * `DECLINED` on their no. What they saw is what the handler goes on with. */
  static readonly confirm = (ask: Confirmation) => Person.use((person) => person.confirm(ask));
  static readonly ask = (ask: TypedAsk) => Person.use((person) => person.ask(ask));
  static readonly pick = (ask: ChoiceAsk) => Person.use((person) => person.pick(ask));
  static readonly notify = (notification: Notification) =>
    Person.use((person) => person.notify(notification));
}

export class Poller extends Context.Service<
  Poller,
  {
    readonly every: <A, E extends CodedFailure>(
      gap: Duration.Input,
      /** Run by the poller, each check in a scope of its own. */
      check: Effect.Effect<A, E, Scope.Scope>,
      tell:
        | ((now: Exit.Exit<A, E>, before: Exit.Exit<A, E> | undefined) => Effect.Effect<void>)
        | undefined,
      unseen?: true,
    ) => Effect.Effect<Effect.Effect<A, E>, never, Scope.Scope>;
  }
>()("@matter/Poller") {
  /**
   * Runs `check` on Matter's pace for the run: `gap` (at least 10 seconds)
   * after each check ends, longer after each failure, never two at once, and
   * paused while nothing of the quark is on screen (its windows, Settings
   * page or drawn gluons), unless `tell` says what changed to the person or
   * `unseen` keeps shared work current.
   * Answers `checkNow`, which joins a
   * running check or starts one. A `tell` that fails goes to the quark's log.
   */
  static readonly every = <A, E, R, RT = never>(
    gap: Duration.Input,
    check: Effect.Effect<A, E, R> &
      NoCall<R, "Poller.every's check"> &
      CodedOnly<E, "Poller.every's check">,
    options?: {
      /** Runs while nothing of the quark is on screen too. Only for what agents
       * or the person's work read at any time (a clone kept current), never to redraw a view. */
      readonly unseen?: true;
      readonly tell?: (
        now: Exit.Exit<A, E>,
        before: Exit.Exit<A, E> | undefined,
      ) => Effect.Effect<void, MatterFailure, RT> & NoCall<RT, "Poller.every's tell">;
    },
  ): Effect.Effect<Effect.Effect<A, E>, never, Poller | Scope.Scope | R | RT> =>
    // The checks above typed it; the one body below runs every poll.
    every<A, E & CodedFailure, R, RT>(gap, check as never, options?.tell, options?.unseen) as never;
}

/** A program the quark started, ended with the scope it was started in. */
export interface Command {
  /** Its program's process ID, as the system knows it: for a quark to tell
   * its own program from another's (the one listening on a port). It is
   * Matter's to end, with the scope that started it. */
  readonly pid: number;
  /** Closes stdin after the writes already sent; output remains readable. */
  readonly end: Effect.Effect<void, ProcessFailed>;
  /** Ends the program and its whole group now, as its scope's end does, and
   * fails `PROCESS_FAILED` (reason `COMMAND_NOT_ENDED`) when Matter couldn't
   * verify it is gone, where a scope's end only logs that. */
  readonly stop: Effect.Effect<void, ProcessFailed>;
  readonly stdout: Stream.Stream<Uint8Array, ProcessFailed>;
  readonly stderr: Stream.Stream<Uint8Array, ProcessFailed>;
  readonly write: (input: Uint8Array | string) => Effect.Effect<void, ProcessFailed>;
  readonly exited: Effect.Effect<
    | { readonly kind: "exited"; readonly code: number }
    | { readonly kind: "signalled"; readonly signal: string },
    ProcessFailed
  >;
}

/** A program in a terminal of its own. */
export interface Pty {
  readonly output: Stream.Stream<string, ProcessFailed>;
  readonly write: (input: string) => Effect.Effect<void, ProcessFailed>;
  readonly resize: (cols: number, rows: number) => Effect.Effect<void, ProcessFailed>;
  readonly exited: Command["exited"];
}

export interface CommandOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export class Processes extends Context.Service<
  Processes,
  {
    readonly command: (
      file: string,
      args: readonly string[],
      options?: CommandOptions,
    ) => Effect.Effect<Command, ProcessFailed, Scope.Scope>;
    readonly pty: (
      file: string,
      args: readonly string[],
      options: CommandOptions & { readonly cols: number; readonly rows: number },
    ) => Effect.Effect<Pty, ProcessFailed, Scope.Scope>;
  }
>()("@matter/Processes") {
  /** Starts a program in Matter's process group; the scope ending ends it. */
  static readonly command = (file: string, args: readonly string[], options?: CommandOptions) =>
    Processes.use((processes) => processes.command(file, args, options));
  static readonly pty = (
    file: string,
    args: readonly string[],
    options: CommandOptions & { readonly cols: number; readonly rows: number },
  ) => Processes.use((processes) => processes.pty(file, args, options));
}

export class Windows extends Context.Service<
  Windows,
  {
    /** Needs the call it opens for, as `Person.confirm` does. */
    readonly open: <V extends ViewDefinition>(
      view: V & { readonly name: string },
      params: NoInfer<Schema.Codec.Encoded<V["params"]>>,
    ) => Effect.Effect<void, MatterFailure, Call>;
  }
>()("@matter/Windows") {
  /** Opens one of the quark's views (`ui/views.ts`) for the person, for the
   * call it serves. */
  static readonly open = <V extends ViewDefinition>(
    view: V & { readonly name: string },
    params: NoInfer<Schema.Codec.Encoded<V["params"]>>,
  ) => Windows.use((windows) => windows.open(view, params));
}

export class Quark extends Context.Service<
  Quark,
  {
    readonly id: string;
    /** The quark's own folder for its data. */
    readonly dataDir: string;
    /** Asks the person outside a call, as `Person.confirm`, `ask` and `pick`
     * do in one: one card per quark at a time. */
    readonly confirm: (ask: Permitted<Confirmation>) => Effect.Effect<void, Refused | InvalidInput>;
    readonly ask: (
      ask: Permitted<TypedAsk>,
    ) => Effect.Effect<Redacted.Redacted<string>, Refused | InvalidInput>;
    readonly pick: (
      ask: Permitted<ChoiceAsk>,
    ) => Effect.Effect<"confirm" | "alternative", Refused | InvalidInput>;
    /** Run in the run's scope, which ends it. */
    readonly background: <A, E>(
      work: Effect.Effect<A, E, Scope.Scope>,
    ) => Effect.Effect<Fiber.Fiber<A, E>>;
    /** Whether the person allows the action now. Matter checks it again
     * itself before every call that needs it and at the person's yes; a
     * quark reads it to show or skip what it would ask. */
    readonly allowed: (permission: PermissionKey) => Effect.Effect<boolean>;
  }
>()("@matter/Quark") {
  static readonly confirm = (ask: Permitted<Confirmation>) =>
    Quark.use((quark) => quark.confirm(ask));
  static readonly ask = (ask: Permitted<TypedAsk>) => Quark.use((quark) => quark.ask(ask));
  static readonly pick = (ask: Permitted<ChoiceAsk>) => Quark.use((quark) => quark.pick(ask));
  static readonly allowed = (permission: PermissionKey) =>
    Quark.use((quark) => quark.allowed(permission));
  /** Runs `work` for the run, outliving the call that started it, as the
   * quark rather than as that call's caller. Nothing waits on it: a failure
   * it doesn't handle ends only it, and goes to the quark's log. */
  static readonly background = <A, E, R>(
    work: Effect.Effect<A, E, R> &
      NoCall<R, "Quark.background's work"> &
      CodedOnly<E, "Quark.background's work">,
  ): Effect.Effect<Fiber.Fiber<A, E>, never, Quark | R> =>
    background<A, E & CodedFailure, R>(work as never) as never;
}

export class Secrets extends Context.Service<
  Secrets,
  {
    /** Fails with Matter's word when its store can't answer (a file it can't read). */
    readonly get: (
      key: SecretKey,
    ) => Effect.Effect<Option.Option<Redacted.Redacted<string>>, MatterFailure>;
    readonly set: (
      key: SecretKey,
      value: Redacted.Redacted<string>,
    ) => Effect.Effect<void, MatterFailure>;
    readonly remove: (key: SecretKey) => Effect.Effect<void, MatterFailure>;
    /** Each key as it changes. */
    readonly changes: Stream.Stream<SecretKey>;
  }
>()("@matter/Secrets") {
  static readonly get = (key: SecretKey) => Secrets.use((secrets) => secrets.get(key));
  static readonly set = (key: SecretKey, value: Redacted.Redacted<string>) =>
    Secrets.use((secrets) => secrets.set(key, value));
  static readonly remove = (key: SecretKey) => Secrets.use((secrets) => secrets.remove(key));
}

export class Settings extends Context.Service<
  Settings,
  {
    // biome-ignore lint/suspicious/noExplicitAny: a setting of any value; the static helpers type it
    readonly get: (setting: SettingRef<any>) => Effect.Effect<unknown, NotListed>;
    // biome-ignore lint/suspicious/noExplicitAny: as above
    readonly changes: (setting: SettingRef<any>) => Stream.Stream<unknown, NotListed>;
  }
>()("@matter/Settings") {
  /** The setting's value now. One `defineQuark`'s `settings` doesn't list
   * fails `NOT_LISTED`, which names the field to add it to. */
  static readonly get = <A>(setting: SettingRef<A>): Effect.Effect<A, NotListed, Settings> =>
    Settings.use((settings) => settings.get(setting) as Effect.Effect<A, NotListed>);
  /** Its value now, then each new one: for a backend that acts when the
   * person saves it (drops what it holds, reads again). */
  static readonly changes = <A>(setting: SettingRef<A>): Stream.Stream<A, NotListed, Settings> =>
    Stream.unwrap(
      Settings.useSync((settings) => settings.changes(setting) as Stream.Stream<A, NotListed>),
    );
}

/** A message from this quark. Reusing an ID sends the same message once.
 * `from`: the agent behind a call the quark serves (`Call.agent`), passed on
 * whole, when the words are that agent's: Matter draws and tells them as
 * its, through the quark. */
export type QuarkAgentMessage = Pick<AgentMessage, "text" | "context" | "gluons"> & {
  readonly id?: string;
  readonly from?: CallAgent;
};
export type QuarkAgentDescriptor = Omit<AgentDescriptor, "engine"> & {
  readonly key: string;
  readonly engine?: AgentEngine;
};
export interface QuarkAgent {
  readonly key: string;
  /** Tells it something as the quark, in the quark's name, or, with `from`,
   * what that agent wrote, passed on by the quark. */
  readonly tell: (message: string | QuarkAgentMessage) => Effect.Effect<void, MatterFailure>;
  /** Sends what the person wrote in the quark's window as theirs, where
   * `tell` speaks as the quark: written once per id, so a send repeated
   * after a restart is the same message. It takes the message as state
   * keeps it. */
  readonly send: (message: ReadonlyValue<PersonMessage>) => Effect.Effect<void, MatterFailure>;
  readonly fork: (at: {
    turn: string;
    key: string;
    name?: string;
    folder?: string;
  }) => Effect.Effect<QuarkAgent, AgentForkRefused | MatterFailure, Scope.Scope>;
  readonly stop: () => Effect.Effect<void, MatterFailure>;
  readonly retry: () => Effect.Effect<void, MatterFailure>;
  /** Chooses one of its options, as the person's picker does: one its engine
   * offers (`Agents.options`), else `AGENT_OPTION_UNAVAILABLE`. An engine
   * that can't change it mid-turn takes it as the turn ends. How much the
   * agent may do unasked is no option: that stays the person's. */
  readonly setOption: (option: string, value: string) => Effect.Effect<void, MatterFailure>;
  /** Moves it to `engine`, as the person's picker does, with `model` there
   * when given: now, or once its running turn ends, its journal and queue
   * with it. Its access goes with it, never more than it had. */
  readonly switchEngine: (
    engine: AgentEngine,
    model?: string,
  ) => Effect.Effect<void, MatterFailure>;
  /** Answers an open question this agent asked with its own question tool,
   * by field key, as the agent behind the call the handler serves: Matter
   * stamps who answered from that call (`Call.agent`), and a call no agent
   * made fails `NO_CALLING_AGENT`. Never an approval, a confirmation or a
   * form. The person still sees it and may answer first; a late answer fails
   * `QUESTION_GONE`, one outside its fields `INVALID_INPUT`. */
  readonly answerQuestion: (
    question: string,
    answers: ReadonlyValue<import("../agent-questions.ts").QuestionAnswer>,
  ) => Effect.Effect<void, MatterFailure, Call>;
  readonly delete: () => Effect.Effect<void, MatterFailure>;
  /** Its journal now and the news that last changed it, then each change.
   * The journal is read the first time this or `read` is used: an agent
   * opened only to be told things, or shown in a list (`Agents.statuses`),
   * reads none. */
  readonly changes: Stream.Stream<
    { readonly value: AgentJournal; readonly news: AgentNews },
    MatterFailure
  >;
  /** Pages of 100 entries, starting at page zero. */
  readonly read: (page: number) => Effect.Effect<readonly AgentEntry[], MatterFailure>;
}

export class Agents extends Context.Service<
  Agents,
  {
    /** Opens the agent under `key`, making it with `instructions` in
     * `folder` when new; its journal is read the first time its `changes` or
     * `read` is used. */
    readonly open: (
      agent: QuarkAgentDescriptor,
    ) => Effect.Effect<QuarkAgent, MatterFailure, Scope.Scope>;
    readonly list: Effect.Effect<
      readonly { key: string; descriptor: AgentDescriptor; engine: AgentEngine }[],
      MatterFailure
    >;
    readonly options: (engine: AgentEngine) => Effect.Effect<AgentEngineOptions, MatterFailure>;
    /** The engines the person can start an agent on now, each with its name
     * and limits, whether or not the quark has an agent yet. */
    readonly engines: Effect.Effect<readonly AgentEngineChoice[], MatterFailure>;
    /** Tells Matter's agent, or the agent behind a call (`Call`'s
     * `agent`), something, as a message from this quark: sent into its turn
     * while it works, otherwise starting one. Fails with Matter's word when
     * it can't take it (an agent outside Matter, one gone, past the rate). */
    readonly tell: (
      to: "matter" | CallAgent,
      text: string,
    ) => Effect.Effect<void, AgentUnavailable | MatterFailure>;
    /** Where each agent this run opened stands, by its key: now, then whole
     * again at each change. One not in it is at rest: nothing of a quark's
     * agents runs before the quark opens it. */
    readonly statuses: Stream.Stream<ReadonlyMap<string, AgentStatus>>;
    /** What changes about agents that called this quark: how the person
     * lets one work, or that it is gone for good. */
    readonly changes: Stream.Stream<CallAgentChange>;
  }
>()("@matter/Agents") {
  static readonly open = (agent: QuarkAgentDescriptor) =>
    Agents.use((agents) => agents.open(agent));
  static readonly list = Agents.use((agents) => agents.list);
  static readonly options = (engine: AgentEngine) => Agents.use((agents) => agents.options(engine));
  static readonly engines = Agents.use((agents) => agents.engines);
  static readonly tell = (to: "matter" | CallAgent, text: string) =>
    Agents.use((agents) => agents.tell(to, text));
  static readonly statuses = Stream.unwrap(Effect.map(Agents, (agents) => agents.statuses));
}

export class Generate extends Context.Service<
  Generate,
  {
    readonly run: (request: {
      readonly prompt: string;
      readonly output: Wire;
      readonly purpose: string;
    }) => Effect.Effect<unknown, GenerateFailure>;
  }
>()("@matter/Generate") {
  /** One answer of `output`'s shape from the person's Quick answers model
   * (Settings → Providers), with no tools, conversation or files. `purpose` says
   * why, for the person. */
  static readonly run = <S extends Wire>(request: {
    readonly prompt: string;
    readonly output: S;
    readonly purpose: string;
  }): Effect.Effect<S["Type"], GenerateFailure, Generate> =>
    Generate.use((generate) => generate.run(request) as Effect.Effect<S["Type"], GenerateFailure>);
  /** A short name for a thing from the words that say what it is, by the
   * same model: plain words, no quotes or closing full stop, at most
   * `NAME_MAX` code points. An answer with nothing of a name in it fails
   * `GENERATE_UNREADABLE`. */
  static readonly nameFor = (
    thing: NameRequest,
  ): Effect.Effect<string, GenerateFailure, Generate> =>
    Generate.run({ prompt: namePrompt(thing), output: Named, purpose: thing.purpose }).pipe(
      Effect.flatMap(({ name }) => {
        const named = nameOf(name);
        return named === "" ? Effect.fail(new GenerateUnreadable()) : Effect.succeed(named);
      }),
    );
}

const GLUON_KIND = /^[a-z][a-z0-9-]{0,63}$/;
const gluonKind = (kind: string) => {
  if (!GLUON_KIND.test(kind))
    throw new TypeError(
      `A gluon kind is the name of a view of ui/views.ts, lowercase words joined by "-": ${JSON.stringify(kind)} isn't`,
    );
  return kind;
};

/** What a hook of Matter's fails with: any coded failure of the quark's own,
 * none listed. Matter is a hook's only caller, and the person reads the
 * failure's own words. */
const quarksOwn: readonly AnyCodedErrorClass[] = [];

/** How a quark tells Matter one of its gluons changed (`Gluons.changed`). */
export class GluonChanges extends Context.Service<
  GluonChanges,
  { readonly changed: (kind: string, id?: string) => Effect.Effect<void> }
>()("@matter/GluonChanges") {}

/** How a quark asks Matter for the reference to an item of a provider it
 * uses (`Gluons.ref`): main checks the provider is one its manifest uses
 * and the kind one that provider offers, has the owner describe the item
 * now, and stamps whose it is. */
export class GluonRefs extends Context.Service<
  GluonRefs,
  {
    readonly ref: (
      provider: string,
      service: string,
      kind: string,
      id: string,
    ) => Effect.Effect<GluonRef, GluonRefFailure>;
    /** An item the agent behind `call` named, with no contract (`Gluons.named`). */
    readonly named: (
      call: (typeof Call)["Service"],
      item: { readonly quark: string; readonly kind: string; readonly id: string },
    ) => Effect.Effect<GluonRef, GluonRefFailure>;
  }
>()("@matter/GluonRefs") {}

/** What `Gluons.ref` can fail with: a kind the provider doesn't offer, an
 * item its owner says is gone, a provider that isn't running, or the
 * failure its owner answered when asked to describe the item. */
export type GluonRefFailure = GluonKindUnknown | GluonGone | DependencyUnavailable | MatterFailure;

/** A quark's gluons: what a kind's owner implements (`Gluons.of(kind)`:
 * `find` for the picker and search, `describe` for one item as it is now,
 * with `newer`, the ID of the item that supersedes it, once there is one,
 * `{ gone: true }` once it isn't), and how it tells Matter one changed.
 * Either may fail with a coded failure of the quark's own (an upstream that
 * didn't answer): the row or the search shows its words. Each field is held
 * to the limit Matter holds it to everywhere (`gluonFields`). */
export const Gluons = {
  of: <const Kind extends string>(kind: Kind) =>
    matterService(`gluons-${gluonKind(kind)}`, {
      find: {
        errors: quarksOwn,
        input: { query: Schema.optionalKey(gluonFields.query), limit: gluonFields.limit },
        output: Schema.Struct({
          items: Schema.Array(
            Schema.Struct({ id: gluonFields.id, title: gluonFields.title }),
          ).check(Schema.isMaxLength(GLUON_LIMITS.page)),
          more: Schema.Boolean,
        }),
      },
      describe: {
        errors: quarksOwn,
        input: { id: gluonFields.id },
        output: Schema.Union([
          Schema.Struct({
            title: gluonFields.title,
            status: Schema.optionalKey(gluonFields.status),
            needsYou: Schema.optionalKey(Schema.Boolean),
            newer: Schema.optionalKey(gluonFields.id),
          }),
          Schema.Struct({ gone: Schema.Literal(true) }),
        ]),
      },
    }),
  /** Tells Matter one of the quark's items of `kind` changed, or with no
   * `id` any of them may have: whoever holds one sees it described again. */
  changed: (kind: string, id?: string) =>
    GluonChanges.use((gluons) => gluons.changed(gluonKind(kind), id)),
  /** The reference to an item of `kind` of the provider of `version`, a
   * contract version the quark lists in `uses`, as Matter stamps it: whose
   * it is, the kind and id, and its title as its owner describes it now.
   * Hold it as any gluon is held (a state member, a `GluonList`); holding it
   * grants no access to the item or its provider. */
  ref: <C extends AnyContractVersion>(
    version: C,
    kind: string,
    id: string,
  ): Effect.Effect<GluonRef, GluonRefFailure, Uses<ContractIdOf<C>> | GluonRefs> =>
    Effect.gen(function* () {
      // The version's client, which only a quark that lists it in `uses` has.
      yield* version as unknown as Context.Service<Uses<ContractIdOf<C>>, unknown>;
      const contract = contractOf(version);
      if (!contract)
        return yield* Effect.die(new TypeError("Gluons.ref takes a contract's version"));
      return yield* GluonRefs.use((refs) =>
        refs.ref(contract.provider, routeOf(contract.provider, version), kind, id),
      );
    }),
  /** The reference to an item of any installed quark, `{ quark, kind, id }`,
   * that the agent behind the handler's call named, as Matter stamps it and
   * its owner describes it now, with no contract: the person can hold any
   * quark's item, and an agent does what the person can. It gives nothing
   * else of that quark, no call and no contract. Only a handler serving an
   * agent's call can (it needs `Call`; another call fails
   * `NO_CALLING_AGENT`); it fails as `ref` does for a quark that isn't
   * running, a kind it doesn't offer, an item that is gone. */
  named: (item: {
    readonly quark: string;
    readonly kind: string;
    readonly id: string;
  }): Effect.Effect<GluonRef, GluonRefFailure, Call | GluonRefs> =>
    Effect.gen(function* () {
      const call = yield* Call;
      return yield* GluonRefs.use((refs) => refs.named(call, item));
    }),
};

/** What a quark implements to let the person fork its agents: under which
 * unused key it keeps the fork, and its name and place where they differ. */
export const Forks = matterService("forks", {
  fork: {
    errors: quarksOwn,
    input: { from: Schema.String, name: Schema.String, summary: Schema.Boolean },
    output: Schema.Struct({
      key: Schema.String,
      name: Schema.optionalKey(Schema.String),
      place: Schema.optionalKey(Schema.String),
    }),
  },
});

/**
 * What a quark implements to give the subagents of its agents worktrees of
 * their own. `plan` answers at a subagent's start, before any of it exists:
 * the folder it will work in, what its row shows, and what its starter is
 * told of it; it makes no worktree. `open` makes the copy ready before each
 * of the subagent's messages, making it or making it again where it isn't
 * there, and answers what the subagent is told. Matter asks `open` of one
 * copy for several subagents at once where they share it, and ends an ask
 * whose message was stopped. Either fails with a coded failure of the
 * quark's own: the start or the message is refused in its words.
 */
export const Copies = matterService("copies", {
  plan: { errors: quarksOwn, input: copyAskFields, output: copyPlanSchema },
  // As long as a checkout and the setup the quark waits for take.
  open: { errors: quarksOwn, input: copyOpenFields, output: copyOpenedSchema, timeout: "1 hour" },
});

/** Why a quark that serves `Shell` didn't run the code, in the person's
 * words, which the code block shows. */
export class ShellRefused extends CodedError<ShellRefused>()("SHELL_REFUSED", {
  fields: { description: Schema.String },
  message: ({ description }) => description,
}) {}

/** What a quark implements to run shell code for the person: Run on a shell
 * code block in what a conversation's own agent wrote calls `run` with the
 * block's exact code and the absolute path of that conversation's folder, as
 * the person's call, while exactly one running quark serves it. */
export const Shell = matterService(SHELL_HOOK, {
  run: {
    input: {
      code: Schema.String.check(Schema.isBetweenCodePoints(1, SHELL_CODE_MAX)),
      folder: Schema.String.check(Schema.isMaxCodePoints(4096), Schema.isPattern(DISK_PATH)),
    },
    errors: [ShellRefused],
  },
});

// The bodies of Poller.every and Quark.background, named spans as effect.md asks,
// keeping each call's requirements as the static helpers check them.
const every = Effect.fn("Poller.every")(function* <A, E extends CodedFailure, R, RT>(
  gap: Duration.Input,
  check: Effect.Effect<A, E, R>,
  tell:
    | ((
        now: Exit.Exit<A, E>,
        before: Exit.Exit<A, E> | undefined,
      ) => Effect.Effect<void, MatterFailure, RT>)
    | undefined,
  unseen?: true,
) {
  const context = runOnly(yield* Effect.context<R | RT>());
  const poller = yield* Poller;
  return yield* poller.every<A, E>(
    gap,
    runAs(check, context),
    tell &&
      ((now, before) =>
        Effect.scoped(runAs(tell(now, before), context)).pipe(
          // The person not being told never changes the pace: it is logged.
          Effect.catchCause((cause) => Effect.logWarning("A poll's tell failed", cause)),
        )),
    unseen,
  );
});

const background = Effect.fn("Quark.background")(function* <A, E extends CodedFailure, R>(
  work: Effect.Effect<A, E, R>,
) {
  const context = runOnly(yield* Effect.context<R>());
  const quark = yield* Quark;
  return yield* quark.background(runAs(work, context));
});

/** Sandboxed pages Matter hosts in the quark's windows. */
/** How a page is recorded: in the revision the quark expects, for at most
 * `ms`, `bytes` and `fps` (`WEB_RECORDING_LIMITS` where it names none). */
export interface WebRecordOptions {
  readonly expectedRevision: string;
  readonly ms?: number;
  readonly bytes?: number;
  readonly fps?: number;
}

/** A recording under way: `stop` ends it and answers its file. */
export interface WebRecorder {
  readonly id: string;
  readonly stop: Effect.Effect<WebRecording, WebFailed>;
}

export class Web extends Context.Service<
  Web,
  {
    readonly create: (profile: WebProfile) => Effect.Effect<WebHandle, WebFailed, Scope.Scope>;
    readonly clearProfile: (profile: WebProfile) => Effect.Effect<void, WebFailed>;
    readonly dispatch: (
      handle: WebHandle,
      dispatch: WebDispatch,
    ) => Effect.Effect<unknown, WebFailed>;
    readonly configure: (
      handle: WebHandle,
      directives: WebDirectives,
    ) => Effect.Effect<void, WebFailed>;
    readonly answer: (id: string, answer: WebAnswer) => Effect.Effect<void, WebFailed>;
    readonly cancelDownload: (id: string) => Effect.Effect<void, WebFailed>;
    /** Records the page, for as long as the scope it is asked in, at most
     * `ms` (60 s) and `bytes` (50 MB) and with no sound; Matter shows the
     * person it records. `stop` ends it and hands its file over; the scope
     * ending first, or the page closing, ends it and removes the file. */
    readonly record: (
      handle: WebHandle,
      options: WebRecordOptions,
    ) => Effect.Effect<WebRecorder, WebFailed, Scope.Scope>;
    /** Opens or closes the page's inspector in a window of its own. Only the
     * person opens it, from the quark's window, in the revision they saw;
     * closing takes any revision. */
    readonly devTools: (
      handle: WebHandle,
      input: { readonly expectedRevision: string; readonly open: boolean },
    ) => Effect.Effect<void, WebFailed>;
    readonly surfaces: Effect.Effect<readonly WebSurfaceState[]>;
    readonly events: Stream.Stream<WebEvent>;
  }
>()("@matter/Web") {
  /** The surface closes when the scope that created it ends. */
  static readonly create = (profile: WebProfile) => Web.use((web) => web.create(profile));
  static readonly clearProfile = (profile: WebProfile) =>
    Web.use((web) => web.clearProfile(profile));
  static readonly dispatch = (handle: WebHandle, dispatch: WebDispatch) =>
    Web.use((web) => web.dispatch(handle, dispatch));
  static readonly configure = (handle: WebHandle, directives: WebDirectives) =>
    Web.use((web) => web.configure(handle, directives));
  static readonly answer = (id: string, answer: WebAnswer) =>
    Web.use((web) => web.answer(id, answer));
  static readonly cancelDownload = (id: string) => Web.use((web) => web.cancelDownload(id));
  /** The recording ends with the scope it is asked in, unless `stop` took its file. */
  static readonly record = (handle: WebHandle, options: WebRecordOptions) =>
    Web.use((web) => web.record(handle, options));
  static readonly devTools = (
    handle: WebHandle,
    input: { readonly expectedRevision: string; readonly open: boolean },
  ) => Web.use((web) => web.devTools(handle, input));
  static readonly surfaces = Web.use((web) => web.surfaces);
  static readonly events = Stream.unwrap(Effect.map(Web, (web) => web.events));
}

/** The bounded index Matter searches locally, replaced whole on each publish. */
export class Palette extends Context.Service<
  Palette,
  {
    readonly publish: (
      entries: readonly PaletteEntry[],
      options?: { readonly search?: PaletteSearch },
    ) => Effect.Effect<void, MatterFailure>;
  }
>()("@matter/Palette") {
  static readonly publish = (
    entries: readonly PaletteEntry[],
    options?: { readonly search?: PaletteSearch },
  ) => Palette.use((palette) => palette.publish(entries, options));
  static readonly open = <V extends ViewDefinition>(
    view: V & { readonly name: string },
    params: NoInfer<Schema.Codec.Encoded<V["params"]>>,
  ): PlaceTarget => ({
    kind: "place",
    view: view.name,
    params: params as JsonValue,
  });
  static readonly run = <I, O, E>(
    method: MethodRef<I, O, E>,
    input: NoInfer<I>,
  ): PaletteTarget => ({
    kind: "method",
    service: method.service,
    member: method.member,
    ...(input === undefined
      ? {}
      : {
          // As it crosses, by its one wire form.
          input: Effect.runSync(wireOf(method).input.encode(input)) as JsonValue,
        }),
  });
  static readonly search = <V extends ViewDefinition>(
    view: V & { readonly name: string },
    param: {
      [K in keyof Schema.Codec.Encoded<V["params"]> & string]: string extends Schema.Codec.Encoded<
        V["params"]
      >[K]
        ? K
        : never;
    }[keyof Schema.Codec.Encoded<V["params"]> & string],
  ): PaletteSearch => ({ view: view.name, param });
}

/** Needs only the quark can know, replaced whole and gone with its run. */
export class Setup extends Context.Service<
  Setup,
  {
    readonly needs: (needs: readonly SetupNeed[]) => Effect.Effect<void, MatterFailure>;
  }
>()("@matter/Setup") {
  static readonly needs = (needs: readonly SetupNeed[]) => Setup.use((setup) => setup.needs(needs));
}

/** The quark's own servers on this computer's loopback, as its windows on
 * the person's other computers reach them (`useLoopbackPort`). */
export class Loopback extends Context.Service<
  Loopback,
  {
    /** Offers `port` of 127.0.0.1, which a server of this run listens at, to
     * the quark's windows: gone with the scope it is offered in, and with the
     * run. No other port of this computer is carried for them. */
    readonly offer: (port: number) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@matter/Loopback") {
  static readonly offer = (port: number) => Loopback.use((loopback) => loopback.offer(port));
}

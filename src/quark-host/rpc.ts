// What main and a quark's process ask each other over their channel
// (`channel.ts`): fixed envelopes, the same for every quark, so main never
// imports a quark's code. A quark's own inputs, answers and states travel
// inside them as JSON its manifest describes, which main checks before
// forwarding (`router.ts`) and the quark decodes with its own schemas.

import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import type { InstalledQuark } from "../home/registry.ts";
import type { OwnAgentEvent } from "../sdk/agent-journal.ts";
import type { Caller } from "../sdk/backend/services.ts";
import type { CallAgentChange } from "../sdk/call-agent.ts";
import { callAgentSchema } from "../sdk/call-agent-schema.ts";
import { confirmationOutcomeSchema } from "../sdk/confirmations-schema.ts";
import { gluonFields, gluonRefSchema } from "../sdk/gluons-schema.ts";
import { WIRE_TEXT_MAX } from "../sdk/limits.ts";
import type { LiveFrame } from "../sdk/live-frame.ts";
import { LOG_LEVELS } from "../sdk/log-entries.ts";
import { palettePublishSchema } from "../sdk/palette.ts";
import { quickAnswerRequestSchema } from "../sdk/quick-answer.ts";
import { setupNeedsSchema } from "../sdk/setup.ts";
import type { WebEvent } from "../sdk/web.ts";
import type { ProviderState } from "./process-protocol.ts";

/** A value as it crossed: Node's JSON channel made it, so it is JSON, and
 * nothing walks it again. What it must be is checked where it is used. */
const Passed = Schema.declare((_value: unknown): _value is unknown => true, {
  toCodecJson: () => undefined,
});
/** What main sends a quark's process, which takes main's word for its shape. */
const fromMain = <T>() =>
  Schema.declare((_value: unknown): _value is T => true, { toCodecJson: () => undefined });

/** An answer that may be none: JSON has no undefined to carry. */
const Answer = Schema.Struct({ value: Schema.optionalKey(Passed) });
const CallAnswer = Schema.Struct({
  value: Schema.optionalKey(Passed),
  parts: Schema.optionalKey(Passed),
});

/** How much of a log entry crosses to Matter, which cuts it to the log's own sizes. */
export const LOG_CARRIED_MAX = 65_536;

const Text = Schema.String.check(Schema.isMaxLength(WIRE_TEXT_MAX));
const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
/** A name main gives itself (a call's, a route, a subscription's): its own
 * words, which the quark needn't check. */
const Named = Schema.String;

/** A failure as it crosses: its message, and a coded one's code, guidance and
 * detail. One without a code is an unexpected failure: a bug. */
export const Failure = Schema.Struct({
  message: Text,
  code: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
  guidance: Schema.optionalKey(Text),
  agentGuidance: Schema.optionalKey(Text),
  detail: Schema.optionalKey(Passed),
});
export type Failure = typeof Failure.Type;
/** Whether a request failed with a `Failure` the other end answered, or a
 * refusal already as it crosses, where anything else means the channel itself
 * failed: the other end is gone. */
export const isFailure = (value: unknown): value is Failure =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { message?: unknown }).message === "string" &&
  !("_tag" in value);

/** How a quark's process starts: the one package it runs, and what Matter
 * says of its world. */
export interface StartPlan {
  quark: InstalledQuark;
  home: string;
  /** The allowed actions granted it, which `Quark.allowed` reads; main
   * holds and checks them. */
  grants: Record<string, boolean>;
  /** Something of it is on screen, which `Poller` reads. */
  seen: boolean;
  /** Its providers as Matter has them as it starts. */
  connections: Record<string, ProviderState>;
  activationMs: number;
  /** How often it beats, for main's watchdog. */
  heartbeatMs: number;
  /** A folder whose packages supply the quark's native externals; absent: Matter's. */
  resolveFrom?: string;
}

/** What main asks of a quark's process. */
export const QuarkRpcs = RpcGroup.make(
  /** Loads the package and runs its start; answers once it serves what its
   * manifest declares. */
  Rpc.make("Start", { payload: { plan: fromMain<StartPlan>() }, error: Failure }),
  /** One call of a method of `service`, by its route (`<quark>.<name>`, as
   * the manifest lists it). `call` is main's name for it, which `Cancel` and
   * what the quark asks during it carry; `caller` and `agent` are who is
   * behind it, as main stamped them, the agent written by its schema, so a
   * key that names no part of it never crosses. Its answer comes once the handler has
   * ended, however it ended: main holds the call's place until then. */
  Rpc.make("Invoke", {
    payload: {
      call: Named,
      service: Named,
      member: Named,
      input: Schema.optionalKey(Passed),
      caller: fromMain<Caller>(),
      agent: Schema.optionalKey(callAgentSchema),
      ownAgent: Schema.optionalKey(Named),
      /** For an agent's tool call: Matter's ID for it, which its card has too. */
      toolCall: Schema.optionalKey(Named),
    },
    success: CallAnswer,
    error: Failure,
  }),
  /** A tool's line for a call an agent asks to make (`describe`), before it
   * runs: the quark's describer, run with no call, which main gives a short
   * time and whose answer it cuts to one line. */
  Rpc.make("Describe", {
    payload: {
      service: Named,
      member: Named,
      input: Schema.optionalKey(Passed),
      ownAgent: Schema.optionalKey(Named),
    },
    success: Answer,
    error: Failure,
  }),
  /** Events from main for this installation, in the order main heard them. */
  Rpc.make("AgentsNews", { payload: { event: fromMain<OwnAgentEvent>() } }),
  Rpc.make("WebEvent", { payload: { event: fromMain<WebEvent>() } }),
  /** Interrupts the call's handler; its `Invoke` answers once it has ended. */
  Rpc.make("Cancel", { payload: { call: Named } }),
  /** Follows a state member for `watch`, main's name for the subscription,
   * until main sends `Unwatch` for it, when it answers, or the quark ends it
   * with why. Its frames cross
   * as `frame` events (`FrameEvent`), written as each commit happens, so a
   * call that changed the state answers after the change's frame reaches
   * main. Nothing bounds them on their way (docs/not-done.md). */
  Rpc.make("Watch", {
    // `input` for a state with an input, as main checked it.
    payload: { watch: Named, service: Named, member: Named, input: Schema.optionalKey(Passed) },
    error: Failure,
  }),
  /** Ends the subscription `watch`: its `Watch` answers, and no frame of it
   * follows. */
  Rpc.make("Unwatch", { payload: { watch: Named } }),
  /** The allowed actions the person grants it now, which `Quark.allowed`
   * reads; main still checks them itself at every call and every yes. */
  Rpc.make("Grants", { payload: { grants: fromMain<Record<string, boolean>>() } }),
  /** Whether something of it is on screen, which `Poller` reads. */
  Rpc.make("Seen", { payload: { seen: Schema.Boolean } }),
  /** The person set one of its secrets through Matter: its key alone. */
  Rpc.make("SecretSet", { payload: { key: Schema.String } }),
  /** What changed about an agent that called it: how the person lets it
   * work, or that it is gone for good. */
  Rpc.make("CallAgentChanged", { payload: { change: fromMain<CallAgentChange>() } }),
  /** Its providers as Matter has them now, each by its quark ID, in place
   * of what it said before. */
  Rpc.make("ProviderStates", { payload: { providers: fromMain<Record<string, ProviderState>>() } }),
  /** Ends the run: its calls are interrupted, its scope closes, which drains
   * its writes; answers how its cleanup went. */
  Rpc.make("Stop", { success: Schema.Struct({ error: Schema.optionalKey(Text) }) }),
);

/** A state's frame for the subscription `watch`, as the quark writes it. */
export interface FrameEvent {
  type: "frame";
  watch: string;
  frame: LiveFrame;
}
export const isFrameEvent = (event: unknown): event is FrameEvent => {
  const { type, watch, frame } = (event ?? {}) as Partial<FrameEvent>;
  return (
    type === "frame" &&
    typeof watch === "string" &&
    typeof frame === "object" &&
    frame !== null &&
    Number.isSafeInteger(frame.seq) &&
    ("value" in frame || "ops" in frame)
  );
};

/** What a quark's process asks of main. Its code is the quark's, so main
 * decodes every payload strictly before a handler runs: a key it doesn't
 * name fails the request. */
export const NativeRpcs = RpcGroup.make(
  Rpc.make("Generate", { payload: quickAnswerRequestSchema, success: Answer, error: Failure }),
  Rpc.make("Palette", { payload: palettePublishSchema }),
  Rpc.make("Setup", { payload: { needs: setupNeedsSchema } }),
  /** A port of this computer's loopback the run offers, `id` its name for
   * the offer, until it withdraws it or the run ends. */
  Rpc.make("LoopbackOffer", {
    payload: {
      id: Name,
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
    },
  }),
  Rpc.make("LoopbackWithdraw", { payload: { id: Name } }),
  /** One request of the quark's web surfaces, `id` its name for it, made
   * within its call `call` where it was made in one: main parses the
   * request (`webRequestSchema`) and holds the call by its own record. */
  Rpc.make("Web", {
    payload: { id: Name, call: Schema.optionalKey(Name), request: Passed },
    success: Answer,
    error: Failure,
  }),
  /** Stops the web request `id`; its `Web` answers as it ended. */
  Rpc.make("WebCancel", { payload: { id: Name } }),
  /** The quark's own agents; the broker decodes its one request schema. */
  Rpc.make("Agents", { payload: { request: Passed }, success: Answer, error: Failure }),
  /** An entry for the quark's own log; Matter cuts it to the log's sizes. */
  Rpc.make("Log", {
    payload: {
      level: Schema.Literals(LOG_LEVELS),
      message: Schema.String.check(Schema.isMaxLength(LOG_CARRIED_MAX)),
      fields: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(LOG_CARRIED_MAX))),
    },
  }),
  /** A quark asks on its own behalf, outside any call. Main checks its
   * declared permission before asking and at yes; Cancel ends its card. */
  Rpc.make("QuarkConfirm", {
    payload: { id: Name, input: Passed, permission: Schema.optionalKey(Name) },
    success: confirmationOutcomeSchema,
    error: Failure,
  }),
  Rpc.make("QuarkConfirmCancel", { payload: { id: Name } }),
  /** Asks the person, during the call `call`: answers how they decided, or
   * `timeout` for a card that closed unanswered, as its call ended. Main
   * parses what the card shows itself (`confirmationInputSchema`). */
  Rpc.make("Confirm", {
    payload: { call: Name, input: Passed },
    success: confirmationOutcomeSchema,
  }),
  /** Main parses the command union; reads pull at most one bounded chunk. */
  Rpc.make("Command", {
    payload: { request: Passed },
    success: Schema.Struct({ value: Schema.NullOr(Schema.String) }),
    error: Failure,
  }),
  /** Waits for the owned process, including its group and records, to end. */
  Rpc.make("CommandExit", {
    payload: { command: Schema.String.check(Schema.isUUID()) },
    success: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("exited"), code: Schema.Int }),
      Schema.Struct({ kind: Schema.Literal("signalled"), signal: Schema.String }),
      Schema.Struct({ kind: Schema.Literal("ended") }),
    ]),
    error: Failure,
  }),
  /** Reads, sets or deletes one of the secrets its quark.json declares; a
   * failure crosses as its code (`secret-broker.ts`). Main parses the
   * request itself, so one it can't read answers SECRET_INVALID_REQUEST. */
  Rpc.make("Secret", {
    payload: { request: Passed },
    success: Schema.Struct({ value: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    error: Failure,
  }),
  /** A notification for the person, which main parses itself
   * (`notificationSchema`): answers whether it showed or waits. */
  Rpc.make("Notify", {
    payload: { notification: Passed },
    success: Schema.Struct({ outcome: Schema.Literals(["shown", "waiting"]) }),
    error: Failure,
  }),
  /** A note for the agent at an address main gave, Matter's own included
   * (`agent-address.ts`); main parses the text. */
  Rpc.make("TellAgent", {
    payload: { to: Name, text: Passed },
    error: Failure,
  }),
  /** Takes the person to the quark's own window at one of its views, for
   * the call `call`, which must be one main is holding for it now. */
  Rpc.make("Open", {
    payload: { call: Name, place: Passed },
    error: Failure,
  }),
  /** One of the quark's own items of a gluon kind changed, or with no `id`
   * any of that kind may have. */
  Rpc.make("GluonChanged", {
    payload: { kind: Name, id: Schema.optionalKey(gluonFields.id) },
  }),
  /** The reference to an item of `kind` of the provider of a contract
   * version the quark uses (`service` is the version's route): main checks
   * both, has the owner describe the item, and stamps whose it is. */
  Rpc.make("GluonRef", {
    payload: Schema.Union([
      Schema.Struct({ provider: Name, service: Name, kind: Name, id: gluonFields.id }),
      /** Named by the agent behind the quark's call `call`: no contract. */
      Schema.Struct({ provider: Name, call: Name, kind: Name, id: gluonFields.id }),
    ]),
    success: Schema.Struct({ ref: gluonRefSchema }),
    error: Failure,
  }),
  /** A call of a provider's method, through a contract version its
   * manifest declares it uses (`service` is the version's route), within
   * its own call `during` when it was made in one; main checks the route,
   * stamps the caller and holds the call's place, as for any call. */
  Rpc.make("Use", {
    payload: {
      /** The quark's name for this call, which `CancelUse` names. */
      use: Name,
      provider: Name,
      service: Name,
      member: Name,
      input: Schema.optionalKey(Passed),
      during: Schema.optionalKey(Name),
    },
    success: Answer,
    error: Failure,
  }),
  /** Stops the call `use`; its `Use` answers once the provider's handler has ended. */
  Rpc.make("CancelUse", { payload: { use: Name } }),
  /** Follows a provider's state member, as `Watch` follows the quark's own:
   * its frames cross from main as `frame` events of the subscription
   * `follow`, the quark's name for it, until `Unfollow` ends it (it answers
   * then) or main ends it with why (the provider stopped). */
  Rpc.make("Follow", {
    payload: { follow: Name, provider: Name, service: Name, member: Name },
    error: Failure,
  }),
  Rpc.make("Unfollow", { payload: { follow: Name } }),
).annotateRpcs(Rpc.ParseOptions, { onExcessProperty: "error" });

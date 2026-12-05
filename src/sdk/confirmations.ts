import type {
  ConfirmationOutcome,
  ConfirmationResolution,
  confirmationInputSchema,
  confirmationRowSchema,
} from "./confirmations-schema.ts";
import type { ConversationAddress, QuarkConversation } from "./conversations.ts";
import type { CodedEnvelope } from "./errors.ts";
import type { QuarkNotification } from "./notifications.ts";

export type ConfirmationRow = typeof confirmationRowSchema.Type;

export type ConfirmationInput = typeof confirmationInputSchema.Type;

/** Who asks: a quark, stamped by Electron main from its installed manifest
 * (never quark-supplied), or Matter itself. */
export type Requester =
  | { id: ":matter"; title: string; installation?: never }
  | { id: string; title: string; installation: string };

/** Matter's own requests, such as removing a quark an agent asked to remove.
 * No quark ID starts with a colon. */
export const MATTER_REQUESTER: Requester = { id: ":matter", title: "Matter" };

/** Who wants what a request asks, stamped by Matter from where it was asked,
 * never by the quark: an agent (Matter's, a quark's in the life of its
 * conversation that called, or one outside Matter, which Matter can't tell
 * apart), the person from Matter's window, or another quark calling on its
 * own. Absent when nobody is behind it: a quark asking outside any call, or
 * Matter asking for itself. */
export type RequestCaller =
  | { kind: "matter-agent" }
  | { kind: "quark-agent"; quark: string; name: string; conversation: QuarkConversation }
  /** `name`: what its client called itself as it connected, only a label. */
  | { kind: "outside"; name?: string }
  /** An agent on another computer whose Matter is paired here, by its
   * device's name in Remote access. */
  | { kind: "computer"; name: string; device: string }
  | { kind: "person" }
  | { kind: "quark"; quark: string };

/** The conversation whose agent's call asked `request`, which draws it where
 * it was asked: none when no agent in Matter asked, and the request waits on
 * Matter's waiting card alone. */
export function askedIn({
  caller,
}: Pick<ConfirmationRequest, "caller">): ConversationAddress | undefined {
  if (caller?.kind === "matter-agent") return { kind: "matter" };
  return caller?.kind === "quark-agent" ? caller.conversation : undefined;
}

/** An agent on another computer, as every place names it: by that
 * computer's device's name whole, as Remote access lists it ("an agent from
 * Matter on studio"). What an agent reads quotes the name, as it quotes every
 * name (`agentWords`); a card the person reads doesn't. */
export const agentFrom = (name: string): string => `an agent from ${name}`;

/** Who asks for a request, as every card that shows it names them: the quark
 * or Matter that raised it and the agent it asks for when there is one, then,
 * for a quark's agent named apart from its quark, that conversation's name. */
export function requestedByParts({
  requester,
  caller,
}: {
  requester: Requester;
  caller?: RequestCaller | undefined;
}): readonly [who: string, conversation?: string] {
  if (!caller || caller.kind === "person") return [requester.title];
  if (caller.kind === "matter-agent" && requester.id === MATTER_REQUESTER.id)
    return ["Matter's agent"];
  const agent =
    caller.kind === "matter-agent"
      ? "Matter's agent"
      : caller.kind === "outside"
        ? "an agent outside Matter"
        : caller.kind === "computer"
          ? agentFrom(caller.name)
          : caller.quark;
  const who = `${requester.title}, for ${agent}`;
  return caller.kind === "quark-agent" && caller.name !== caller.quark ? [who, caller.name] : [who];
}

/** Who asks for a request, in one line (`requestedByParts`). */
export const requestedBy = (request: {
  requester: Requester;
  caller?: RequestCaller | undefined;
}): string => requestedByParts(request).join(" · ");

/** Who's behind a call, read only when a request it asks needs to say. */
export type Asker = () => Promise<RequestCaller>;

/** What a request's card offers, from who is behind it. An agent reads the
 * note the person declines with, and can wait: Later. The person asked from
 * their own window, so it is theirs to answer now: Cancel, which Escape
 * presses. Otherwise nobody reads a note, and Later puts it away. */
export type Posture = "agent" | "person" | "nobody";

export function postureOf(caller: RequestCaller | undefined): Posture {
  if (!caller || caller.kind === "quark") return "nobody";
  return caller.kind === "person" ? "person" : "agent";
}

/** Whether a decline of `request` can carry the person's note: only to an
 * agent, never when what they type is a secret, which a note could carry,
 * and never on Matter's card turning an allowed action on. */
export const takesNote = (
  request: Pick<ConfirmationRequest, "caller" | "input" | "permission">,
): boolean =>
  postureOf(request.caller) === "agent" &&
  request.input?.secret !== true &&
  // Keep off tells the agent its own fixed line: only the person turns it on.
  request.permission === undefined;

/** Matter's card asking to turn a quark's allowed action on for an agent's
 * call: the switch, and every tool it covers in the installed package, as
 * the host read them from its manifest. */
export interface PermissionCard {
  /** The quark's title. */
  quark: string;
  /** The allowed action's title. */
  action: string;
  /** The call's tool asks the person itself before it acts (`asks: true`). */
  asks: boolean;
  /** Who asks, in one line, where the card shows apart from the
   * conversation that asked ("Claude, in “Plan the launch”"). */
  askedBy: string;
  /** The call: its tool's title, and its input as Matter shows it, each
   * value by its path of keys with its schema's plain `title` beside it, one
   * its schema may mark secret masked, and a value named `path` first, shown
   * whole. */
  call: {
    title: string;
    fields: { name: string; value: string; masked?: true; path?: true; title?: string }[];
  };
  /** Every tool the switch covers, by title: `asks` for one that asks first. */
  covers: { title: string; asks: boolean }[];
}

/** A request waiting on the person, as the queue holds and shows it. */
export type ConfirmationRequest = ConfirmationInput & {
  id: string;
  requester: Requester;
  caller?: RequestCaller;
  /** When it was asked, in milliseconds. */
  askedAt: number;
  /** Main's first-notification consent, drawn on the notification card. A
   * quark cannot set this through its confirmation input. */
  notification?: QuarkNotification;
  /** Main's card turning an allowed action on, drawn with what the switch
   * covers. A quark cannot set this through its confirmation input. */
  permission?: PermissionCard;
};

/**
 * `cancelled` is an explicit human "no". `timeout` means the request ended
 * unanswered: what asked stopped (its call, its quark, Matter). A request
 * waits for the person however long they take, whether or not anything of
 * Matter's is open to show it. Both leave the action untaken; they are
 * distinct so the caller can tell the user which happened.
 *
 * `busy` is not a human's answer: too many requests already wait for the
 * person, so this one was never put to them. It stays distinct from `timeout`
 * because the two call for opposite next moves — wait and retry, versus stop
 * and ask.
 */
export const CONFIRMATION_DECISIONS = ["confirmed", "cancelled", "timeout", "busy"] as const;

export type ConfirmationDecision = (typeof CONFIRMATION_DECISIONS)[number];

export type { ConfirmationOutcome } from "./confirmations-schema.ts";

/** Longest decline note kept — enough for an instruction, not an essay. */
export const CONFIRMATION_NOTE_MAX = 500;

/** The most requests one requester has waiting, and all of them together:
 * past either, a request is answered `busy`. */
export const WAITING_PER_REQUESTER = 8;

export const WAITING_AT_MOST = 32;

/**
 * The window's answer to a pending request, as it crosses its connection:
 * renderer (modal) → the door → the bridge's confirmation service.
 * One shape shared by all the hops — the service's `resolve` takes it
 * whole — so a field added here reaches every side at once. Only a human
 * verdict crosses — `timeout` and `busy` are outcomes the service produces
 * itself, never an answer.
 */
export type { ConfirmationResolution } from "./confirmations-schema.ts";

/** What the person's answer to `request` gives the quark, or undefined when
 * Matter's dialog doesn't take it: an approval of a request with `input`
 * needs a value its pattern accepts. A note stays only with a decline, and a
 * typed value only with an approval. */
export function outcomeOfAnswer(
  request: Pick<ConfirmationInput, "input" | "alternative">,
  { decision, alternative, note, inputValue }: Omit<ConfirmationResolution, "id">,
): ConfirmationOutcome | undefined {
  // Only a request that offers one is confirmed with its alternative.
  if (alternative && (decision !== "confirmed" || !request.alternative)) return undefined;
  if (decision === "confirmed" && request.input) {
    if (!inputValue) return undefined;
    try {
      if (request.input.pattern && !new RegExp(request.input.pattern).test(inputValue))
        return undefined;
    } catch {
      return undefined;
    }
  }
  const kept = decision === "cancelled" ? note?.trim().slice(0, CONFIRMATION_NOTE_MAX) : undefined;
  // A secret's decline never carries a note, which could hold the secret.
  if (kept && request.input?.secret) return undefined;
  return {
    decision,
    ...(alternative ? { alternative } : {}),
    ...(kept ? { note: kept } : {}),
    ...(decision === "confirmed" && inputValue ? { inputValue } : {}),
  };
}

/** The person's answer to a confirmation as the agent's refusal, with the
 * note a decline carries; undefined when they confirmed. One wording and one
 * set of codes for every action that asks first. */
export function refusalFor(outcome: ConfirmationOutcome, what: string): CodedEnvelope | undefined {
  if (outcome.decision === "confirmed") return undefined;
  if (outcome.decision === "cancelled")
    return {
      ok: false,
      code: "DECLINED",
      message: `The person declined ${what}.`,
      ...(outcome.note ? { userNote: outcome.note } : {}),
      guidance: outcome.note
        ? "The note is the person's own instruction: follow it. Don't ask again."
        : "Don't ask again unless the person asks for it.",
    };
  if (outcome.decision === "busy")
    return {
      ok: false,
      code: "CONFIRMATION_BUSY",
      message: `Too many requests wait for the person, so ${what} wasn't put to them.`,
      guidance: "Ask again once they've answered some.",
    };
  return {
    ok: false,
    code: "ACTION_UNCONFIRMED",
    message: `The request for ${what} ended unanswered.`,
    guidance: "This needs the person: ask them to answer it in Matter, then call again.",
  };
}

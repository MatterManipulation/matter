import type { ShownAsk } from "@matter/ui/host";
import type { AgentWaiting, OwnAgentWaiting, QuarkAgentWaiting } from "../agent/bridge.ts";
import type { ApprovalView, QuestionView } from "../agent/view.ts";
import { namedPlace, quarkAgentLine } from "../sdk/agent-label.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import {
  askedIn,
  type ConfirmationRequest,
  postureOf,
  requestedByParts,
} from "../sdk/confirmations.ts";
import {
  type ConversationAddress,
  type HelperConversation,
  sameConversation,
  sameTree,
  targetKey,
} from "../sdk/conversations.ts";
import type { ShownConversation } from "../sdk/desktop.ts";
import { stepOf } from "../ui/conversation/tool-steps.ts";
import { withoutKey } from "../without-key.ts";
import type { WindowId } from "./window-area.ts";

/** Whose an agent's request is: Matter's agent, or one of a quark's, named
 * as the person knows it. Its answer goes back to that owner alone. */
export type AgentOwner =
  | { kind: "matter-agent" }
  /** One of Matter's agent's side questions. */
  | ({ kind: "own" } & Omit<OwnAgentWaiting, "approvals" | "questions">)
  | ({ kind: "quark" } & Omit<QuarkAgentWaiting, "approvals" | "questions">);

/** The conversation an agent's request is in, where its answer goes. */
export const conversationOf = (owner: AgentOwner): ConversationAddress =>
  owner.kind === "matter-agent" ? { kind: "matter" } : owner.owner;

/** One thing waiting for the person, whoever owns it: a request a
 * computer's Matter holds (a quark's, or Matter's own), or an approval or a
 * question one of its agents holds. Each is answered through its own owner
 * on its own `computer`; this list only orders them. Its `id` is unique
 * across computers (`itemId`). */
export type WaitingItem = { computer: string; id: string; askedAt: number } & (
  | { kind: "confirmation"; request: ConfirmationRequest }
  | { kind: "approval"; approval: ApprovalView; owner: AgentOwner }
  | { kind: "question"; question: QuestionView; owner: AgentOwner }
);

/** An item's ID: what its owner on `computer` calls it, which another
 * computer's may call one of its own too. */
export const itemId = (computer: string, id: string): string => JSON.stringify([computer, id]);
export type AgentItem = Extract<WaitingItem, { kind: "approval" | "question" }>;

/** An agent's asks as items: their IDs unique across agents, since two may use the same. */
function agentItems(
  computer: string,
  asks: { approvals: readonly ApprovalView[]; questions: readonly QuestionView[] },
  owner: AgentOwner,
): WaitingItem[] {
  const idOf = (id: string) =>
    itemId(
      computer,
      owner.kind === "matter-agent"
        ? id
        : owner.kind === "own"
          ? `${targetKey(owner.owner)}/${id}`
          : `${owner.owner.installation}/${owner.owner.key}/${id}`,
    );
  return [
    ...asks.approvals.map(
      (approval): WaitingItem => ({
        computer,
        kind: "approval",
        id: idOf(approval.id),
        askedAt: approval.askedAt,
        approval,
        owner,
      }),
    ),
    ...asks.questions.map(
      (question): WaitingItem => ({
        computer,
        kind: "question",
        id: idOf(question.id),
        askedAt: question.askedAt,
        question,
        owner,
      }),
    ),
  ];
}

const isOwn = (waiting: AgentWaiting): waiting is OwnAgentWaiting => waiting.owner.kind !== "quark";

/** What a page calls the computer whose agents asked: "this computer" where
 * the page is that computer's own device on the computer asked (`here`,
 * `devices.here`), else its device's name there. */
const askerName = (device: string, name: string, here: string | null) =>
  device === here ? "this computer" : name;

/** Everything waiting on `computer`, oldest first; `here`, the device this
 * page is on `computer`, if it is one (`devices.here`). */
export function waitingItems(
  computer: string,
  confirmations: readonly ConfirmationRequest[],
  agent: {
    approvals: readonly ApprovalView[];
    questions: readonly QuestionView[];
  } | null,
  quarkAgents: readonly AgentWaiting[] = [],
  here: string | null = null,
): WaitingItem[] {
  return [
    ...confirmations.map(
      (request): WaitingItem => ({
        computer,
        kind: "confirmation",
        id: itemId(computer, request.id),
        askedAt: request.askedAt,
        request:
          request.caller?.kind === "computer"
            ? {
                ...request,
                caller: {
                  ...request.caller,
                  name: askerName(request.caller.device, request.caller.name, here),
                },
              }
            : request,
      }),
    ),
    ...(agent ? agentItems(computer, agent, { kind: "matter-agent" }) : []),
    ...quarkAgents.flatMap((waiting) => {
      const { approvals, questions } = waiting;
      if (isOwn(waiting)) {
        const { owner, from } = waiting;
        const by =
          from === undefined
            ? undefined
            : owner.kind === "helper" && owner.parent.kind === "computer"
              ? askerName(owner.parent.device, from, here)
              : from;
        return agentItems(
          computer,
          { approvals, questions },
          { kind: "own", owner, name: by ? `${waiting.name} · from ${by}` : waiting.name },
        );
      }
      const { approvals: _approvals, questions: _questions, ...about } = waiting;
      return agentItems(computer, { approvals, questions }, { kind: "quark", ...about });
    }),
  ].sort((a, b) => a.askedAt - b.askedAt);
}

/** Which asks each window draws that the person can answer there, outside
 * React: its frame says so (`showAsks`) while its view draws them and no
 * dialog covers them. */
export function drawnAsks() {
  let drawn: ReadonlyMap<WindowId, readonly ShownAsk[]> = new Map();
  const listeners = new Set<() => void>();
  const set = (next: ReadonlyMap<WindowId, readonly ShownAsk[]>) => {
    drawn = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => drawn,
    show(window: WindowId, asks: readonly ShownAsk[]) {
      set(new Map(drawn).set(window, asks));
      return () => {
        if (drawn.get(window) !== asks) return;
        set(withoutKey(drawn, window));
      };
    },
  };
}

/** What the waiting card holds: everything waiting but the asks a window in
 * sight draws, so nothing is asked twice and nothing goes unasked. A window
 * draws its own computer's asks (`sightOn`: the computer of a window in
 * sight, none for one out of it), so another computer's ask of the same ID
 * stays on the card; and another computer's where it draws one of that
 * computer's conversations inside it, whose asks name that computer. */
export function cardItems(
  items: readonly WaitingItem[],
  drawn: ReadonlyMap<WindowId, readonly ShownAsk[]>,
  sightOn: (window: WindowId) => string | undefined,
): WaitingItem[] {
  const shown = [...drawn].flatMap(([window, asks]) => {
    const inSight = sightOn(window);
    // An ask of another computer's conversation drawn inside it is that one's.
    return inSight === undefined
      ? []
      : asks.map((ask) => ({ ask, computer: ask.computer ?? inSight }));
  });
  return items.filter(
    (item) =>
      !shown.some(
        ({ ask, computer }) =>
          computer === item.computer &&
          (item.kind === "confirmation"
            ? ask.kind === "confirmation" && ask.id === item.request.id
            : isDrawn(ask, item)),
      ),
  );
}

/** The oldest of `items` (oldest first) on `computer` that a tree another
 * computer started there asks, its root's or any helper's under it, by the
 * tree's root, as its row in the mark's menu names it: every helper of that
 * tree has the root's parent, the tree there. */
export const farAskOf = (
  items: readonly WaitingItem[],
  root: HelperConversation,
  computer: string,
): WaitingItem | undefined =>
  items.find(
    (item) =>
      item.computer === computer &&
      item.kind !== "confirmation" &&
      item.owner.kind === "own" &&
      item.owner.owner.kind === "helper" &&
      sameTree(item.owner.owner.parent, root.parent),
  );

/** Whether `owner`'s row in the mark's menu, on `computer`, stands for `item`:
 * the conversation it is answered in, or the tree another computer started. */
export function rowOf(
  item: WaitingItem,
  owner: ShownConversation | HelperConversation,
  computer: string,
): boolean {
  if (computer !== item.computer) return false;
  if (owner.kind === "helper") return farAskOf([item], owner, computer) !== undefined;
  const where = answeredIn(item);
  return owner.kind === "quark"
    ? where?.kind === "quark" &&
        where.installation === owner.installation &&
        where.key === owner.key
    : where?.kind === "matter";
}

/** An item as its conversation's panel says it draws it, which Open puts in front there. */
export const shownAskOf = (item: WaitingItem): ShownAsk =>
  item.kind === "confirmation"
    ? { kind: "confirmation", id: item.request.id }
    : {
        owner: conversationOf(item.owner),
        kind: item.kind,
        id: item.kind === "approval" ? item.approval.id : item.question.id,
      };

const isDrawn = (ask: ShownAsk, item: AgentItem) =>
  ask.kind !== "confirmation" &&
  ask.kind === item.kind &&
  ask.id === (item.kind === "approval" ? item.approval.id : item.question.id) &&
  sameConversation(ask.owner, conversationOf(item.owner));

/** Who asks: Matter's agent, or the quark or Matter that raised the request;
 * then, for an agent's ask, the conversation it asks in, as words that may
 * be long (a thread is often named by its first message). */
export function whoAsks(item: WaitingItem): readonly [who: string, conversation?: string] {
  // Matter's card turning an action on says who asks once, in its own words.
  if (item.kind === "confirmation" && item.request.permission)
    return [item.request.permission.askedBy];
  if (item.kind === "confirmation") return requestedByParts(item.request);
  const { owner } = item;
  if (owner.kind === "matter-agent") return ["Matter's agent"];
  // A helper's name says whose it is.
  if (owner.kind === "own")
    return owner.owner.kind === "helper" ? [owner.name] : ["Matter's agent", owner.name];
  const place = namedPlace(owner.quark.title, owner.place);
  return [owner.quark.title, place ? `${owner.name} in ${place}` : owner.name];
}

/** The conversation where the person answers an item, which its panel
 * draws: the one its agent asks in, or the one an agent's call raised a
 * request in. A request the person's own press started, or one of Matter's
 * own or a quark's with no conversation, has none: its card answers it. */
export function answeredIn(item: WaitingItem): ShownConversation | undefined {
  const address =
    item.kind !== "confirmation"
      ? conversationOf(item.owner)
      : item.request.notification || postureOf(item.request.caller) === "person"
        ? undefined
        : askedIn(item.request);
  if (!address) return undefined;
  // A side question is asked from Matter's conversation; a helper is opened
  // from its parent's. One of a tree another computer started has no parent
  // conversation here: the card answers it.
  if (address.kind === "helper" && address.parent.kind === "computer") return undefined;
  const shown = address.kind === "helper" ? address.parent : address;
  return shown.kind === "quark"
    ? { kind: "quark", installation: shown.installation, key: shown.key }
    : { kind: "matter" };
}

/** Whether the person's own press started it: theirs to answer before anything else. */
export const isPersons = (item: WaitingItem): boolean =>
  item.kind === "confirmation" && postureOf(item.request.caller) === "person";

/** Whose an item is, named once, and the conversation it is in, as its card
 * says them. */
export function lineWho(item: WaitingItem): { who: string; conversation?: string } {
  if (item.kind === "confirmation" && item.request.permission)
    return { who: item.request.permission.askedBy };
  if (item.kind === "confirmation") {
    const [who, conversation] = requestedByParts(item.request);
    return { who, ...(conversation ? { conversation } : {}) };
  }
  const { owner } = item;
  if (owner.kind === "matter-agent") return { who: "Matter's agent" };
  // A helper's name says whose it is, and from which computer it was started.
  if (owner.kind === "own")
    return owner.owner.kind === "helper"
      ? { who: owner.name }
      : { who: "Matter's agent", conversation: owner.name };
  const [who, conversation] = quarkAgentLine(
    owner.quark.title,
    namedPlace(owner.quark.title, owner.place) ?? owner.name,
  );
  return { who, ...(conversation ? { conversation } : {}) };
}

/** Which item the dialog shows: the one chosen while it still waits,
 * otherwise the oldest of the computer whose item it showed (`shown`), and
 * the oldest of all once none of that computer's waits. Another computer's
 * ask never takes the card from under the person: one older by its own
 * clock, or back with its computer, waits behind it. */
export function chosenItem(
  items: readonly WaitingItem[],
  chosen: string | null,
  shown: string | null = null,
): WaitingItem | undefined {
  const picked = items.find((item) => item.id === chosen);
  if (picked) return picked;
  const before = items.find((item) => item.id === shown);
  return (before && items.find((item) => item.computer === before.computer)) ?? items[0];
}

/** What an item asks, in the words that name it where one line does: a
 * request's title, then the first thing it states, which tells two alike apart
 * ("Add a marketplace? github.com/mira/quarks"). */
export function askLine(item: WaitingItem): string {
  if (item.kind === "confirmation") {
    const [first] = item.request.rows;
    // As written, a path's or a name's own marks included.
    const [line] = first?.value.trim().split("\n", 1) ?? [];
    return line ? `${item.request.title} ${line}` : item.request.title;
  }
  return item.kind === "question" ? questionTitle(item.question) : stepOf(item.approval).label;
}

/** Whether the dialog opens by itself: something arrived that wasn't there
 * when the person last put it away. */
export function arrived(items: readonly WaitingItem[], seen: ReadonlySet<string>): boolean {
  return items.some((item) => !seen.has(item.id));
}

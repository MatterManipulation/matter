import type { QuarkAgentActivity } from "../agent/bridge.ts";
import { type EngineId, engineSpec } from "../agent/engines.ts";
import type { LinkedView } from "../agent/linked-trees.ts";
import type { ConversationActivity, SessionView } from "../agent/view.ts";
import { namedPlace } from "../sdk/agent-label.ts";
import { AGENT_STANDS_ON_PERSON, type AgentStanding } from "../sdk/agent-state.ts";
import { askedIn, type ConfirmationRequest } from "../sdk/confirmations.ts";
import {
  type ConversationAddress,
  type HelperConversation,
  sameConversation,
} from "../sdk/conversations.ts";
import { titleText, type WindowTitle, windowTitle } from "./window-places.ts";

/** A conversation the mark's menu opens: Matter's, or one life of a quark's agent. */
export type OpensConversation = Extract<ConversationAddress, { kind: "matter" | "quark" }>;

/** One conversation of the mark's menu. Its full address keeps different
 * installations and different lives of an agent apart. A helper of a tree
 * another computer started is a row that only says: its ask is answered on
 * the card, and Revoke access in Connections stops it. */
export interface ActiveConversation extends ConversationActivity {
  owner: OpensConversation | HelperConversation;
  name: string;
  /** Its name in its parts: whose it is, which the row never cuts first,
   * and where it is in that quark, cut at its end where the row is short. */
  title: WindowTitle;
  /** The conversation alone, as the person knows it: its place in its quark,
   * else its agent's name. */
  thing: string;
  engine: EngineId;
}

/** The session's activity, with confirmations in its calls counted as waits
 * too. No UI clock supplies a start time, and several asks make one row. */
export function activeConversations(
  matter: SessionView | null,
  agents: readonly QuarkAgentActivity[],
  confirmations: readonly ConfirmationRequest[],
  linked: readonly LinkedView[] = [],
): ActiveConversation[] {
  const conversations = [
    ...(matter
      ? [
          {
            owner: { kind: "matter" } as const,
            name: "Matter",
            title: { quark: "Matter" },
            thing: "Matter",
            engine: matter.engine,
            activity: matter.activity,
          },
        ]
      : []),
    ...agents.map(({ owner, name, place, quark, engine, activity }) => {
      const title = windowTitle(quark.title, [place, name].filter(Boolean).join(" · "));
      const thing = namedPlace(quark.title, place) ?? name;
      return { owner, name: titleText(title), title, thing, engine, activity };
    }),
  ];
  return conversations
    .flatMap(({ activity, ...conversation }): ActiveConversation[] => {
      const asks = confirmations.filter((request) => {
        const owner = askedIn(request);
        return owner && sameConversation(owner, conversation.owner);
      });
      // A quark's card in its calls is an approval too, waiting from the first asked.
      const state = asks.length
        ? {
            state: "approval" as const,
            since: Math.min(
              ...asks.map((item) => item.askedAt),
              ...(activity && AGENT_STANDS_ON_PERSON.has(activity.state) ? [activity.since] : []),
            ),
          }
        : activity;
      return state ? [{ ...conversation, ...state }] : [];
    })
    .concat(
      linked.map(({ helper, from, engine, standing }) => {
        const title = { quark: engineSpec(engine).title, place: `from ${from}` };
        const name = titleText(title);
        return { owner: helper, name, title, thing: name, engine, ...standing };
      }),
    )
    .sort(byGroup);
}

/** The menu's order: by group (`ACTIVITY_GROUPS`), then the longest waiting first. */
export const byGroup = (a: ActiveConversation, b: ActiveConversation): number =>
  groupOf(a.state) - groupOf(b.state) || a.since - b.since;

/** The menu's groups, in its order: what needs the person, what failed, work. */
export const ACTIVITY_GROUPS = ["Needs you", "Failed", "Working"] as const;

/** The group a conversation's row is under, by its index in `ACTIVITY_GROUPS`.
 * A plan is the person's to read, though its agent asks nothing on a card. */
export const groupOf = (state: AgentStanding): number =>
  AGENT_STANDS_ON_PERSON.has(state) || state === "plan" ? 0 : state === "failed" ? 1 : 2;

/** It works, or waits on work it started: the mark works with it. */
export const atWork = (state: AgentStanding): boolean => groupOf(state) === 2;

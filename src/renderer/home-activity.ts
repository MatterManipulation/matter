import type { EngineId } from "../agent/engines.ts";
import { questionTitle } from "../sdk/agent-questions.ts";
import { AGENT_STANDING_WORDS, type AgentStanding } from "../sdk/agent-state.ts";
import { askedIn } from "../sdk/confirmations.ts";
import { sameConversation, sameTree } from "../sdk/conversations.ts";
import { askedWhat } from "../ui/conversation/asked-what.ts";
import {
  type ActiveConversation,
  atWork,
  groupOf,
  type OpensConversation,
} from "./conversation-activity.ts";
import type { On } from "./shell/notices.ts";
import { conversationOf, lineWho, type WaitingItem } from "./waiting.ts";

/** One line of home in the hand: what it is, and what it asks of the person. */
export interface HomeRow {
  readonly key: string;
  readonly title: string;
  /** The quark it is in, where its title isn't that already. */
  readonly quark?: string;
  /** What it asks; nothing for work, whose agent's ring says it. */
  readonly says?: string;
  readonly state: AgentStanding;
  /** Whose work it is; none where Matter or a quark asks by itself. */
  readonly engine?: EngineId;
  readonly since: number;
  readonly computer: string;
  /** What a press opens: its conversation, with what it asks there, or that
   * alone. Nothing for work with no conversation here, a helper's that another
   * computer started. */
  readonly opens?:
    | {
        readonly kind: "conversation";
        readonly owner: OpensConversation;
        readonly item?: WaitingItem;
      }
    | { readonly kind: "item"; readonly item: WaitingItem };
}

const lowerFirst = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);
const firstLine = (words: string) => words.split("\n", 1)[0] ?? words;

/** What `item` asks, in a line: an approval as what the agent wants to do. */
function asks(item: WaitingItem): string {
  if (item.kind === "question") return questionTitle(item.question);
  if (item.kind === "confirmation") return item.request.title;
  const { approval } = item;
  const what = askedWhat(approval, undefined);
  if (approval.toolKind === "execute" && what.exact && !what.outside)
    return `Asks to run ${firstLine(what.exact)}`;
  // With nothing structured to say it by, its engine's own words stand.
  if (what.title === approval.title) return approval.title;
  const about = what.exact ?? what.named;
  return `Asks to ${lowerFirst(what.title)}${about ? `: ${firstLine(about)}` : ""}`;
}

/** Whether it stands still until the person comes: a finished plan does too,
 * though no card asks about it. */
const standsOnPerson = (state: AgentStanding) => groupOf(state) === 0 || state === "plan";

/** Whether `item` waits in `conversation`: its own ask, one in a call of its or
 * of its helpers', or, for a tree another computer started, any of that tree's. */
function waitsIn(item: WaitingItem, { owner, computer }: On<ActiveConversation>): boolean {
  if (item.computer !== computer) return false;
  const address = item.kind === "confirmation" ? askedIn(item.request) : conversationOf(item.owner);
  if (!address) return false;
  if (owner.kind === "helper")
    return address.kind === "helper" && sameTree(address.parent, owner.parent);
  if (address.kind === "side") return owner.kind === "matter";
  const at = address.kind === "helper" ? address.parent : address;
  return at.kind !== "computer" && sameConversation(at, owner);
}

/** Home's lines in the hand: what needs the person, longest waiting first and
 * what failed after them, and what works, in the menu's own order. What waits
 * for them in no conversation listed, as Matter's own card, is a line of its own. */
export function homeActivity(
  active: readonly On<ActiveConversation>[],
  waiting: readonly WaitingItem[],
): { readonly needs: readonly HomeRow[]; readonly works: readonly HomeRow[] } {
  const rowOf = (conversation: On<ActiveConversation>): HomeRow => {
    const { owner, computer, thing, title, state, since, engine } = conversation;
    const item = waiting.find((each) => waitsIn(each, conversation));
    const group = groupOf(state);
    const opens: HomeRow["opens"] =
      owner.kind !== "helper"
        ? { kind: "conversation", owner, ...(item ? { item } : {}) }
        : item && { kind: "item", item };
    return {
      key: JSON.stringify([computer, owner]),
      title: thing,
      ...(title.quark === thing ? {} : { quark: title.quark }),
      ...(group === 0 && item
        ? { says: asks(item) }
        : atWork(state) && !standsOnPerson(state)
          ? {}
          : { says: AGENT_STANDING_WORDS[state] }),
      state,
      engine,
      since,
      computer,
      ...(opens ? { opens } : {}),
    };
  };
  const loose = waiting
    .filter((item) => !active.some((each) => groupOf(each.state) === 0 && waitsIn(item, each)))
    .map((item): HomeRow => {
      const { who, conversation } = lineWho(item);
      return {
        key: item.id,
        title: conversation ?? who,
        says: asks(item),
        since: item.askedAt,
        computer: item.computer,
        state: item.kind === "question" ? "input" : "approval",
        opens: { kind: "item", item },
      };
    });
  const rowsOf = (kept: (state: AgentStanding) => boolean) =>
    active.filter(({ state }) => kept(state)).map(rowOf);
  return {
    needs: [
      ...[...rowsOf(standsOnPerson), ...loose].sort((a, b) => a.since - b.since),
      ...rowsOf((state) => state === "failed"),
    ],
    works: rowsOf((state) => atWork(state) && !standsOnPerson(state)),
  };
}

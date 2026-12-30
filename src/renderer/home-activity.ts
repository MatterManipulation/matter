import { questionTitle } from "../sdk/agent-questions.ts";
import { AGENT_STANDING_WORDS } from "../sdk/agent-state.ts";
import { askedIn } from "../sdk/confirmations.ts";
import { sameConversation, sameTree } from "../sdk/conversations.ts";
import { askedWhat } from "../ui/conversation/asked-what.ts";
import type { IconName } from "../ui/icons.tsx";
import {
  type ActiveConversation,
  groupOf,
  type OpensConversation,
} from "./conversation-activity.ts";
import type { On } from "./shell/notices.ts";
import { conversationOf, lineWho, type WaitingItem } from "./waiting.ts";

/** One line of home in the hand: what it is, then what it asks or does. */
export interface HomeRow {
  readonly key: string;
  /** Whose it is: its quark by name, "Matter", or the engine another
   * computer's helper runs on. */
  readonly quark: string;
  readonly title: string;
  /** Nothing where it would only say the title again. */
  readonly says?: string;
  readonly since: number;
  readonly computer: string;
  /** How it stands, by a glyph: none for work. */
  readonly sign?: { readonly icon: IconName; readonly tone: "warn" | "info" | "danger" };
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

const APPROVES = { icon: "allowed", tone: "warn" } as const;
const ASKS = { icon: "question", tone: "info" } as const;
const FAILED = { icon: "caution", tone: "danger" } as const;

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
 * what failed after them, and what works. What waits for them in no
 * conversation listed, as Matter's own card, is a line of its own. */
export function homeActivity(
  active: readonly On<ActiveConversation>[],
  waiting: readonly WaitingItem[],
): { readonly needs: readonly HomeRow[]; readonly works: readonly HomeRow[] } {
  const rowOf = (conversation: On<ActiveConversation>): HomeRow => {
    const { owner, computer, thing, title, state, since } = conversation;
    const item = waiting.find((each) => waitsIn(each, conversation));
    const group = groupOf(state);
    const words = AGENT_STANDING_WORDS[state];
    const says = group === 0 && item ? asks(item) : state === "working" ? title.quark : words;
    const opens: HomeRow["opens"] =
      owner.kind !== "helper"
        ? { kind: "conversation", owner, ...(item ? { item } : {}) }
        : item && { kind: "item", item };
    return {
      key: JSON.stringify([computer, owner]),
      quark: title.quark,
      title: thing,
      ...(says === thing ? {} : { says }),
      since,
      computer,
      ...(group === 1
        ? { sign: FAILED }
        : group === 0
          ? { sign: state === "input" ? ASKS : APPROVES }
          : {}),
      ...(opens ? { opens } : {}),
    };
  };
  const loose = waiting
    .filter((item) => !active.some((each) => groupOf(each.state) === 0 && waitsIn(item, each)))
    .map((item): HomeRow => {
      const { who, conversation } = lineWho(item);
      return {
        key: item.id,
        quark: who,
        title: conversation ?? who,
        says: asks(item),
        since: item.askedAt,
        computer: item.computer,
        sign: item.kind === "question" ? ASKS : APPROVES,
        opens: { kind: "item", item },
      };
    });
  const inGroup = (group: number) =>
    active.filter((each) => groupOf(each.state) === group).map(rowOf);
  return {
    needs: [...[...inGroup(0), ...loose].sort((a, b) => a.since - b.since), ...inGroup(1)],
    works: inGroup(2),
  };
}

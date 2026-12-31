import type { EngineId } from "../agent/engines.ts";
import { AGENT_STANDING_WORDS, type AgentStanding } from "../sdk/agent-state.ts";
import { askedWhat } from "../ui/conversation/asked-what.ts";
import {
  type ActiveConversation,
  atWork,
  groupOf,
  type OpensConversation,
} from "./conversation-activity.ts";
import type { On } from "./shell/notices.ts";
import { askLine, lineWho, rowOf, type WaitingItem } from "./waiting.ts";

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
  if (item.kind !== "approval") return askLine(item);
  const { approval } = item;
  const what = askedWhat(approval, undefined);
  if (approval.toolKind === "execute" && what.exact && !what.outside)
    return `Asks to run ${firstLine(what.exact)}`;
  // With nothing structured to say it by, its engine's own words stand.
  if (what.title === approval.title) return approval.title;
  const about = what.exact ?? what.named;
  return `Asks to ${lowerFirst(what.title)}${about ? `: ${firstLine(about)}` : ""}`;
}

/** Home's lines in the hand: what needs the person, longest waiting first and
 * what failed after them, and what works, in the menu's own order. What waits
 * for them in no conversation listed, as Matter's own card, is a line of its own.
 * What a card over home says now (`carded`) has none: put away, it has one again. */
export function homeActivity(
  going: readonly On<ActiveConversation>[],
  waiting: readonly WaitingItem[],
  carded: readonly WaitingItem[] = [],
): { readonly needs: readonly HomeRow[]; readonly works: readonly HomeRow[] } {
  const active = going.filter(
    ({ owner, computer }) => !carded.some((item) => rowOf(item, owner, computer)),
  );
  const lineOf = (conversation: On<ActiveConversation>): HomeRow => {
    const { owner, computer, thing, title, state, since, engine } = conversation;
    const item = waiting.find((each) => rowOf(each, owner, computer));
    const group = groupOf(state);
    const opens: HomeRow["opens"] =
      owner.kind !== "helper"
        ? { kind: "conversation", owner, ...(item ? { item } : {}) }
        : item && { kind: "item", item };
    return {
      key: JSON.stringify([computer, owner]),
      title: thing,
      ...(title.quark === thing ? {} : { quark: title.quark }),
      ...(atWork(state)
        ? {}
        : { says: group === 0 && item ? asks(item) : AGENT_STANDING_WORDS[state] }),
      state,
      engine,
      since,
      computer,
      ...(opens ? { opens } : {}),
    };
  };
  const loose = waiting
    .filter(
      (item) =>
        !carded.includes(item) &&
        !active.some((each) => groupOf(each.state) === 0 && rowOf(item, each.owner, each.computer)),
    )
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
  const inGroup = (group: number) =>
    active.filter((each) => groupOf(each.state) === group).map(lineOf);
  return {
    needs: [...[...inGroup(0), ...loose].sort((a, b) => a.since - b.since), ...inGroup(1)],
    works: inGroup(2),
  };
}

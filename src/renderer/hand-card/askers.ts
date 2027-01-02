import { useAtomValue } from "@effect/atom-react/Hooks";
import { type Asker, quarkHue } from "@matter/ui/host";
import { namedPlace } from "../../sdk/agent-label.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import type { ShownConversation } from "../../sdk/desktop.ts";
import type { PlacedQuark } from "../connections.ts";
import { agentViewOfAtom } from "../shell/agent.ts";
import { quarkActivityAtom } from "../shell/facts.ts";
import { quarksOfAtom } from "../shell/matter-state.ts";

const MATTER: Asker = { kind: "matter" };

/** `quark`'s ring: its icon in its colour, or Matter's sign for one the page doesn't have. */
export const askerOf = (quark: PlacedQuark | undefined): Asker =>
  quark?.iconUrl
    ? { kind: "quark", icon: quark.iconUrl, hue: quarkHue(quark.manifest.title) }
    : MATTER;

/** Whose card it is on `computer`, for its ring: the agent of a conversation,
 * by the engine it runs on, and a quark, by its ID or its installation. What
 * the page has no fact of falls back: an agent to its quark, a quark to Matter. */
export function useAskers(computer: string) {
  const view = useAtomValue(agentViewOfAtom(computer));
  const activity = useAtomValue(quarkActivityAtom(computer));
  const quarks = useAtomValue(quarksOfAtom(computer));
  const quarkOf = (which: string | undefined): Asker =>
    askerOf(quarks.find((each) => each.manifest.id === which || each.installation === which));
  const activityOf = (conversation: ConversationAddress | ShownConversation) =>
    conversation.kind === "quark"
      ? activity.find(
          ({ owner }) =>
            owner.installation === conversation.installation && owner.key === conversation.key,
        )
      : undefined;
  const engineOf = (conversation: ConversationAddress | ShownConversation) => {
    if (conversation.kind === "quark") return activityOf(conversation)?.engine;
    // A helper may run on another engine than the conversation it works for.
    if (conversation.kind === "helper")
      return view?.linked?.find(({ helper }) => helper.helper === conversation.helper)?.engine;
    return view?.session?.engine;
  };
  return {
    quarkOf,
    /** A conversation's own name, as home has it; none for one the page has no fact of. */
    nameOf(conversation: ShownConversation): string | undefined {
      const its = activityOf(conversation);
      return its && (namedPlace(its.quark.title, its.place) ?? its.name);
    },
    agentOf(conversation: ConversationAddress | ShownConversation): Asker {
      const engine = engineOf(conversation);
      if (engine) return { kind: "agent", engine };
      return conversation.kind === "quark" ? quarkOf(conversation.installation) : MATTER;
    },
  };
}

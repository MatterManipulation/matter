import type { QuarkAgentActivity } from "../agent/bridge.ts";
import { quarkAgentLine } from "../sdk/agent-label.ts";
import { type QuarkConversation, sameConversation } from "../sdk/conversations.ts";

/** The owner main names on a finished card, from the current installation
 * and the exact conversation life that ended. */
export function finishedFrom(
  conversation: QuarkConversation,
  agents: readonly QuarkAgentActivity[],
  quarks: readonly { installation: string; manifest: { title: string } }[],
): string {
  const title =
    quarks.find((quark) => quark.installation === conversation.installation)?.manifest.title ??
    "A quark";
  const agent = agents.find((agent) => sameConversation(agent.owner, conversation));
  return quarkAgentLine(title, agent?.place).join(" · ");
}

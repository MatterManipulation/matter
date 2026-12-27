import type { AgentControlsBridge } from "../../sdk/agent-controls.ts";
import type { ConversationTarget } from "../../sdk/conversations.ts";
import { availabilityOf } from "./agent-bar.tsx";
import { messageId } from "./message-draft.ts";
import { type Carry, intoDraft, outboxOf } from "./outbox.ts";

/** Words alone carry nothing to give back. */
const NOTHING_CARRIED: Carry = () => ({ files: [], gluons: [], missing: [] });

/**
 * The person's words, typed outside a conversation's box (the mark's bar),
 * sent to it on `computer` through `agent` as its box sends them: under their
 * own ID, by the one way every message goes (`deliver`), the draft in the box
 * untouched, shown on their way until the journal holds them. Where the box
 * takes no message now (its condition, `availabilityOf`: no engine chosen, a
 * set-up, sign-in or choice waiting on the person) or the conversation can't
 * be read (its computer away), they go into the box's draft instead, never lost.
 */
export async function sendFromAfar(
  agent: AgentControlsBridge,
  computer: string,
  conversation: ConversationTarget,
  text: string,
): Promise<void> {
  const read = await agent.conversation.snapshot(conversation).catch(() => undefined);
  const snapshot = read?.ok ? read.snapshot : undefined;
  if (!read?.ok || !snapshot || availabilityOf(snapshot.state.connection, "").kind !== "ready")
    return intoDraft(computer, conversation, text);
  const outbox = outboxOf(computer, conversation);
  const id = messageId();
  const last = snapshot.entries.at(-1)?.id;
  outbox.add({
    message: { id, text },
    at: Date.now(),
    standing: { state: "waiting", ...(last ? { after: last } : {}) },
  });
  await outbox.deliver(
    id,
    () => agent.conversation.request(read.address, { op: "send", id, text }),
    NOTHING_CARRIED,
  );
}

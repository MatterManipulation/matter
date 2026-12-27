import type { AgentControlsBridge } from "../../sdk/agent-controls.ts";
import type { ConversationTarget } from "../../sdk/conversations.ts";
import { boxAvailability } from "./agent-bar.tsx";
import type { ConversationHost } from "./host.ts";
import { messageId } from "./message-draft.ts";
import { type Carry, intoDraft, outboxOf } from "./outbox.ts";

/** Words alone carry nothing to give back. */
const NOTHING_CARRIED: Carry = () => ({ files: [], gluons: [], missing: [] });

/**
 * The person's words, typed outside a conversation's box (the mark's bar),
 * sent to it on `computer` through `agent` as its box sends them: under their
 * own ID, by the one way every message goes (`deliver`), the draft in the box
 * untouched, shown on their way until the journal holds them. Only when the
 * box itself would take them (`boxAvailability`, with its engine's
 * `readiness` as the conversation's host answers it); else, or where the
 * conversation can't be read (its computer away), they go into the box's
 * draft instead, never lost.
 */
export async function sendFromAfar(
  agent: AgentControlsBridge,
  computer: string,
  conversation: ConversationTarget,
  text: string,
  readiness: ConversationHost["engineReadiness"],
): Promise<void> {
  const read = await agent.conversation.snapshot(conversation).catch(() => undefined);
  const snapshot = read?.ok ? read.snapshot : undefined;
  const state = snapshot?.state;
  // As the box: its Send open (`boxAvailability`) and no journal it can't write (Composer's `open`).
  const takes =
    state &&
    !state.journalProblem &&
    boxAvailability({
      runsOn: state.engine,
      connection: state.connection,
      needed: state.needed,
      journalFailed: false,
      readiness:
        state.connection !== "ready" ? readiness?.(state.engine, state.connection) : undefined,
      unread: "",
    }).kind === "ready";
  if (!read?.ok || !snapshot || !takes) return intoDraft(computer, conversation, text);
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

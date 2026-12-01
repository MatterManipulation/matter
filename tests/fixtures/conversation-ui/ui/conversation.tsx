import { AgentConversation } from "@matter/ui";

/** A conversation with one of the quark's agents. */
export function ConversationFixture() {
  return (
    <div className="conversation-example">
      <AgentConversation agent={{ key: "writer", name: "Writer" }} onOpenLink={() => {}} />
    </div>
  );
}

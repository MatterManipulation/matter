import { useState } from "react";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { Icon } from "../icons.tsx";
import { Tooltip } from "../Tooltip.tsx";
import { ConversationAt } from "./AgentConversation.tsx";
import { useControls } from "./controls.ts";

type Side = Extract<ConversationAddress, { kind: "side" }>;

/**
 * A side question, in the panel beside the conversation it was asked from:
 * a conversation of its own on the same model, which starts with that one's
 * context, reads but changes nothing, and answers while the agent there
 * works. Each answer's Quote in chat puts its words in the person's next message
 * there. Closing it ends it for good.
 */
export function SideQuestion({
  side,
  name,
  quoteInChat,
  onOpenLink,
  onClosed,
}: {
  side: Side;
  /** Who answers, as the conversation it came from names its agent. */
  name: string;
  quoteInChat(text: string): void;
  onOpenLink(url: string): void | Promise<void>;
  /** Heard once main has ended it. */
  onClosed(): void;
}) {
  const [closing, setClosing] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const { side: sideQuestions } = useControls();
  return (
    <aside className="matter-conversation conversation-side" aria-label="Side question">
      <header className="conversation-side-header">
        <span className="conversation-side-title">Side question</span>
        <Tooltip label="Close the side question">
          <button
            type="button"
            className="conversation-side-close"
            disabled={closing}
            onClick={async () => {
              setClosing(true);
              setProblem(undefined);
              const closed = await sideQuestions.close(side);
              if (closed.ok) return onClosed();
              setClosing(false);
              setProblem(closed.problem);
            }}
          >
            <Icon name="close" />
          </button>
        </Tooltip>
      </header>
      {problem && (
        <p className="conversation-problem" role="alert">
          {problemLine(problem)}
        </p>
      )}
      <ConversationAt
        at={side}
        name={name}
        label="Side question"
        boxLabel="Ask a side question"
        placeholder="Ask a side question…"
        focus={1}
        quoteInChat={quoteInChat}
        onOpenLink={onOpenLink}
      />
    </aside>
  );
}

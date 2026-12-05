import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { drawUnderTheMark } from "../../../src/renderer/UnderTheMark.tsx";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import "../../../src/renderer/index.css";

// A conversation long enough to scroll, with a card open over it, and a
// window of the stage's behind them.
const entries: AgentEntry[] = Array.from({ length: 30 }, (_, index) => [
  {
    kind: "message" as const,
    id: `m${index}`,
    at: index,
    from: { kind: "person" as const },
    text: `Question ${index}`,
    delivery: { state: "accepted" as const, turn: `t${index}` },
  },
  {
    kind: "reply" as const,
    id: `r${index}`,
    at: index,
    turn: `t${index}`,
    text: `Answer ${index}.\n\nHere are the details of this answer.`,
  },
]).flat();
const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
const gone = () => {};
flushSync(() =>
  createRoot(host).render(
    <>
      <div
        role="dialog"
        aria-label="A window"
        className="floating-window"
        data-managed=""
        style={{ left: 300, top: 200, width: 400, height: 300 }}
      >
        {/* What a window holds fixed is placed in the window, as a menu is. */}
        <div
          role="menu"
          aria-label="Fixed in the window"
          style={{ position: "fixed", left: 30, top: 40, width: 10, height: 10 }}
        />
      </div>
      <AgentConversationView
        label="Conversation"
        allowedActions={false}
        transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
        composer={{
          conversation: "solid-glass",
          draft: { text: "", chips: [] },
          availability: { kind: "ready" },
          onDraftChange() {},
          async onSend() {},
        }}
      />
      {drawUnderTheMark(
        {
          kind: "finished",
          finished: {
            id: "turn",
            from: "Matter's agent",
            line: "Ready",
            conversation: { kind: "matter" },
          },
        },
        { drop: 48, beside: null },
        {
          waiting: () => null,
          installs: { onCancel() {}, onAskToFix() {}, onUpdate() {}, onDismiss() {} },
          notification: { iconUrl: () => undefined, open() {}, dismiss() {}, gone() {} },
          finished: { iconUrl: () => undefined, open: gone, gone },
        },
      )}
    </>,
  ),
);

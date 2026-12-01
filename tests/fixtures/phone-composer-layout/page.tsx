import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import "../../../src/renderer/index.css";

type Tool = Extract<AgentEntry, { kind: "tool" }>;
const subagent = (id: string, subagent: NonNullable<Tool["subagent"]>): Tool => ({
  kind: "tool",
  id,
  at: Date.now() - 30_000,
  turn: "t",
  title: "Task",
  status: subagent.state === "running" ? "in_progress" : "completed",
  subagent,
});

const entries: AgentEntry[] = [
  ...Array.from({ length: 12 }, (_, index) => [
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
      text: `Answer ${index} with enough words to fill the conversation.`,
    },
  ]).flat(),
  subagent("work-1", { description: "Run checks", state: "running" }),
  subagent("work-2", { description: "Read logs", state: "running" }),
];

const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
flushSync(() =>
  createRoot(host).render(
    <div className="app-root" data-compact="">
      <div className="floating-window-place">
        <div className="floating-window" style={{ inset: 0, width: "100%", height: "100%" }}>
          <div className="floating-window-header" style={{ height: "var(--window-header-height)" }}>
            <span className="floating-window-title">Matter</span>
          </div>
          <div className="floating-window-body">
            <AgentConversationView
              label="Conversation"
              allowedActions={false}
              transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
              composer={{
                conversation: "phone-composer",
                draft: { text: "Hello", chips: [] },
                availability: { kind: "ready" },
                running: false,
                onDraftChange() {},
                async onSend() {},
              }}
            />
          </div>
        </div>
      </div>
    </div>,
  ),
);

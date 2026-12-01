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
// One still at work, so the open list has its foot, and ended ones with a
// long report, as the list showed them.
const entries: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Five that say hi, two that sleep",
    delivery: { state: "accepted", turn: "t" },
  },
  subagent("sleep", { description: "Sleep then done", state: "running" }),
  // Two at work, so the open list has a head that counts them and rows under it.
  subagent("nap", { description: "Nap then done", state: "running" }),
  ...Array.from({ length: 5 }, (_, index) =>
    subagent(`hi${index}`, {
      description: "Say hi",
      state: "done",
      endedAt: Date.now() - index * 1_000,
      summary:
        "The command is running in the foreground and will take 120 seconds and I'll be automatically notified.",
    }),
  ),
];
const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
flushSync(() =>
  createRoot(host).render(
    <AgentConversationView
      label="Conversation"
      allowedActions={false}
      transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
      composer={{
        conversation: "subagents",
        draft: { text: "", chips: [] },
        availability: { kind: "ready" },
        running: true,
        onDraftChange() {},
        async onSend() {},
        async onStop() {},
      }}
    />,
  ),
);

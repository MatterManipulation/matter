// The message box in its conversation, drawn with real components and CSS:
// empty, with a draft of `lines` lines and a file's chip, as a turn runs.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import { AgentPicker } from "../../../src/ui/conversation/AgentPicker.tsx";
import "../../../src/renderer/index.css";

const entries: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "Check the build",
    delivery: { state: "accepted", turn: "t" },
  },
  {
    kind: "tool",
    id: "checks",
    at: 2,
    turn: "t",
    title: "Task",
    status: "in_progress",
    subagent: { description: "Run the checks", state: "running" },
  },
];
const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
const root = createRoot(host);

interface Scene {
  compact?: boolean;
  lines?: number;
  files?: number;
  running?: boolean;
}

function draw({ compact = false, lines = 0, files = 0, running = false }: Scene) {
  flushSync(() =>
    root.render(
      <div className="app-root" data-compact={compact || undefined}>
        <AgentConversationView
          label="Conversation"
          allowedActions={false}
          transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
          composer={{
            conversation: "composer-layout",
            draft: {
              text: Array.from({ length: lines }, (_, line) => `Line ${line}`).join("\n"),
              chips: [],
            },
            availability: { kind: "ready" },
            running,
            onDraftChange() {},
            async onSend() {},
            async onStop() {},
            attachments: {
              items: Array.from({ length: files }, (_, at) => ({
                key: `file-${at}`,
                state: "failed",
                name: `notes-${at}.txt`,
                message: "Too large",
              })),
              addFiles() {},
              remove() {},
            },
            bar: {
              start: (
                <AgentPicker
                  engine={{ value: "opencode" }}
                  options={[
                    {
                      id: "model",
                      name: "Model",
                      value: "small",
                      values: [{ value: "small", name: "Small model" }],
                    },
                  ]}
                  onOption={async () => {}}
                />
              ),
            },
          }}
        />
      </div>,
    ),
  );
}
Object.assign(window, { draw });

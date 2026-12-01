import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { drawUnderTheMark } from "../../../src/renderer/UnderTheMark.tsx";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import { AgentPicker } from "../../../src/ui/conversation/AgentPicker.tsx";
import "../../../src/renderer/index.css";

const entries: AgentEntry[] = Array.from({ length: 40 }, (_, index) => [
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
function Notification() {
  const [shown, setShown] = useState(false);
  const [answer, setAnswer] = useState("Ready");
  const gone = () => setShown(false);
  return (
    <>
      <button
        type="button"
        aria-label="Matter"
        style={{ position: "fixed", top: 8, left: 8 }}
        onClick={() => setShown(true)}
      >
        Matter
      </button>
      <button
        type="button"
        style={{ position: "fixed", top: 8, left: 80 }}
        onClick={() =>
          setAnswer(
            "npm test ran in your cedar-studio folder and all three invoice tests passed. The totals now include tax and round correctly before they are displayed.",
          )
        }
      >
        Long answer
      </button>
      {drawUnderTheMark(
        shown
          ? {
              kind: "finished",
              finished: {
                id: "turn",
                from: "Matter's agent",
                line: answer,
                conversation: { kind: "matter" },
              },
            }
          : { kind: "none" },
        { drop: 48, beside: null },
        {
          waiting: () => null,
          installs: { onCancel() {}, onAskToFix() {}, onUpdate() {}, onDismiss() {} },
          notification: { iconUrl: () => undefined, open() {}, dismiss() {}, gone() {} },
          finished: { iconUrl: () => undefined, open: gone, gone },
        },
      )}
    </>
  );
}
flushSync(() =>
  createRoot(host).render(
    <>
      <AgentConversationView
        label="Conversation"
        allowedActions={false}
        transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
        composer={{
          conversation: "layout",
          draft: { text: "", chips: [] },
          availability: { kind: "ready" },
          onDraftChange() {},
          async onSend() {},
          bar: {
            start: (
              <AgentPicker
                engine={{ value: "opencode" }}
                options={[
                  {
                    id: "model",
                    name: "Model",
                    value: "small",
                    values: [
                      { value: "small", name: "Small model" },
                      { value: "large", name: "Large model" },
                    ],
                  },
                ]}
                onOption={async () => {}}
              />
            ),
          },
        }}
      />
      <Notification />
    </>,
  ),
);

import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import type { ConversationRequest } from "../../../src/ui/conversation/types.ts";
import "../../../src/renderer/index.css";

// A long conversation at its end with an approval over its box: Answer takes
// the card away, as the person's Allow does; Flicker draws a tall row at the
// end and takes it away the next frame, as a message on its way can before it
// is drawn as taken; More adds the agent's next words, and Word one more on
// their last line, drawn before the click returns.
const talk: AgentEntry[] = Array.from({ length: 30 }, (_, index) => [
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
const card: ConversationRequest = {
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id: "run",
    askedAt: 1,
    title: "Run a command",
    toolKind: "execute",
    input: '{"command":"ls -la /tmp/work"}',
    options: [
      { id: "no", name: "Decline", kind: "reject_once" },
      { id: "once", name: "Allow", kind: "allow_once" },
    ],
  },
};
const tall: AgentEntry = {
  kind: "reply",
  id: "tall",
  at: 98,
  turn: "t29",
  text: Array.from({ length: 12 }, (_, line) => `Line ${line + 1}`).join("\n\n"),
};
const more: AgentEntry = {
  kind: "reply",
  id: "next",
  at: 99,
  turn: "t29",
  text: "Here's what is in the folder:\n\n1. note.txt\n2. report.txt\n3. up.html\n\nThree files.",
};

function Page() {
  const [asked, setAsked] = useState(true);
  const [entries, setEntries] = useState(talk);
  return (
    <>
      <button
        type="button"
        style={{ position: "fixed", top: 0, left: 0 }}
        onClick={() => setAsked(false)}
      >
        Answer
      </button>
      <button
        type="button"
        style={{ position: "fixed", top: 0, left: 80 }}
        onClick={() => {
          setEntries([...talk, tall]);
          requestAnimationFrame(() => setEntries(talk));
        }}
      >
        Flicker
      </button>
      <button
        type="button"
        style={{ position: "fixed", top: 0, left: 160 }}
        onClick={() => setEntries([...talk, more])}
      >
        More
      </button>
      <button
        type="button"
        style={{ position: "fixed", top: 0, left: 240 }}
        onClick={() =>
          flushSync(() =>
            setEntries((now) =>
              now.map((entry) =>
                entry.kind === "reply" && entry.id === more.id
                  ? { ...entry, text: `${entry.text} More.` }
                  : entry,
              ),
            ),
          )
        }
      >
        Word
      </button>
      <AgentConversationView
        label="Conversation"
        allowedActions={false}
        transcript={{
          entries,
          name: "Agent",
          requests: asked ? [card] : [],
          onOpenLink() {},
          onOpenAttachment() {},
        }}
        composer={{
          conversation: "card-leaves",
          draft: { text: "", chips: [] },
          availability: { kind: "ready" },
          onDraftChange() {},
          async onSend() {},
        }}
      />
    </>
  );
}

const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
flushSync(() => createRoot(host).render(<Page />));

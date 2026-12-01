import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { QuestionField } from "../../../src/sdk/agent-questions.ts";
import { type PendingAsk, PendingPanel } from "../../../src/ui/conversation/RequestCards.tsx";
import "../../../src/renderer/index.css";

// A conversation as tall as the room a 980×680 window gives it, its dock
// over the transcript's foot with the card and a message box in it: a card
// of three questions, one of one, and an approval with its Details open in a
// short pane.
const choice = (key: string, title: string, options: string[]): QuestionField => ({
  key,
  title,
  description: `Which ${title.toLowerCase()} should it be?`,
  required: true,
  kind: "choice",
  own: true,
  options: options.map((value) => ({
    value,
    title: value,
    description: `${value} for the board.`,
  })),
});
const three = [
  choice("q0", "Board", ["Particles", "Forces", "Timeline"]),
  choice("q1", "Size", ["Small", "Medium", "Large"]),
  choice("q2", "Name", ["Margherita", "Classic"]),
];
/** A command's approval whose Details hold a long input. */
const approval: PendingAsk = {
  request: {
    owner: { kind: "matter" },
    kind: "approval",
    approval: {
      id: "run",
      askedAt: 1,
      title: "Run the checks",
      input: Array.from({ length: 60 }, (_, line) => `line ${line} of what the call takes`).join(
        "\n",
      ),
      options: [
        { id: "once", name: "Allow once", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  },
};
const ask = (id: string, fields: QuestionField[]): PendingAsk => ({
  request: { owner: { kind: "matter" }, kind: "question", question: { id, askedAt: 1, fields } },
});

function Conversation({
  id,
  height,
  fields,
  asked,
}: {
  id: string;
  height: number;
  fields?: QuestionField[];
  asked?: PendingAsk;
}) {
  return (
    <section id={id} className="matter-conversation conversation" style={{ width: 530, height }}>
      <div className="conversation-frame" />
      <div className="conversation-dock">
        <PendingPanel
          onOpenLink={() => {}}
          asks={[asked ?? ask(id, fields ?? [])]}
          calls={new Map()}
        />
        <div className="conversation-composer" style={{ height: 100, flex: "none" }} />
      </div>
    </section>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
flushSync(() =>
  createRoot(root).render(
    <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
      <Conversation id="three" height={582} fields={three} />
      <Conversation id="one" height={582} fields={three.slice(0, 1)} />
      <Conversation id="one-tall" height={900} fields={three.slice(0, 1)} />
      <Conversation id="approval" height={360} asked={approval} />
    </div>,
  ),
);

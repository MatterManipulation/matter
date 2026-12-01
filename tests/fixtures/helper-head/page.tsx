// A helper's view drawn alone, with real components and CSS: its head, at a
// column's width as the person opened it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { HelperView } from "../../../src/ui/conversation/HelperView.tsx";
import "../../../src/renderer/index.css";

type Tool = Extract<AgentEntry, { kind: "tool" }>;
const call: Tool = {
  kind: "tool",
  id: "helper",
  at: 1,
  turn: "t",
  title: "Task",
  status: "in_progress",
  subagent: {
    description: "Write a note on studio",
    state: "running",
    runs: { engine: "opencode", access: "Asks before each change" },
  },
};
const element = document.getElementById("root");
if (!element) throw new Error("No fixture root");
const root = createRoot(element);

/** The head and starter row at `width`: how much of the title shows, and no sideways overflow. */
function draw(width: number) {
  flushSync(() =>
    root.render(
      <div style={{ width, height: 400, display: "flex", flexDirection: "column" }}>
        <HelperView
          part={{ kind: "tool", key: "helper", call, work: [] }}
          shows={{ instead: "Its conversation shows here." }}
          starterRole="Lead"
          covered={false}
          onOpenLink={() => {}}
          onBack={() => document.body.setAttribute("data-back", "")}
        />
      </div>,
    ),
  );
  const box = (selector: string) => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`No ${selector}`);
    return found;
  };
  const title = box(".conversation-subagent-title");
  const starter = box(".conversation-starter-row");
  return {
    width,
    title: {
      whole: title.scrollWidth <= title.clientWidth,
      shown: title.clientWidth,
    },
    starter: {
      overflow: starter.scrollWidth > starter.clientWidth,
    },
  };
}

let released: Promise<void>;
/** The centre of the view's own words, where a person presses. */
function words() {
  document.body.removeAttribute("data-back");
  released = new Promise((done) =>
    window.addEventListener("keyup", (event) => event.key === "Escape" && done()),
  );
  const { left, top, width, height } = (
    document.querySelector(".conversation-helper-view") as Element
  ).getBoundingClientRect();
  return { x: Math.round(left + width / 2), y: Math.round(top + height / 3) };
}
/** Whether the view went back, once Escape is let go. */
const wentBack = () => released.then(() => document.body.hasAttribute("data-back"));

Object.assign(window, { draw, words, wentBack });

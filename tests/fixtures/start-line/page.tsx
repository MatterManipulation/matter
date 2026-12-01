import { createRoot } from "react-dom/client";
import { AgentStarting } from "../../../src/renderer/Conversation.tsx";
import { WaitingLine } from "../../../src/ui/waiting.tsx";
import "../../../src/renderer/index.css";

// The lines a phone's page shows in turn as it starts, under a window's
// 48 px head as compact draws it: the frame's line before the roster is read
// and while its computer connects (`AwayWindow`), then Matter's agent
// starting (`AgentStarting`). The startup HTML's line is `index.html`'s own.
const which = location.search.slice(1);
const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
createRoot(root).render(
  <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
    <div style={{ height: 48, flex: "none" }} />
    <div className="conversation-window" style={{ flex: 1, minHeight: 0 }}>
      {which === "agent" ? (
        <AgentStarting />
      ) : (
        <WaitingLine atOnce>Connecting to studio…</WaitingLine>
      )}
    </div>
  </div>,
);

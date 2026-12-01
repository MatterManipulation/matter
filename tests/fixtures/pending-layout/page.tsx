import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MATTER_SERVER } from "../../../src/sdk/matter-names.ts";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { type PendingAsk, PendingPanel } from "../../../src/ui/conversation/RequestCards.tsx";
import type { ConversationApproval } from "../../../src/ui/conversation/types.ts";
import "../../../src/renderer/index.css";

// Each panel in a conversation of its own width, at the foot of its column as
// over a message box: a quark's delete card, and an approval whose line comes late.
const card: PendingAsk = {
  request: {
    owner: { kind: "matter" },
    kind: "confirmation",
    request: {
      id: "delete",
      askedAt: 1,
      title: "Delete project “Matter test project for every ask at a glance”?",
      confirmLabel: "Delete",
      danger: true,
      rows: [{ label: "Its files stay in", value: "/tmp/matter-test-project" }],
      requester: { id: "projects", title: "Projects", installation: "p1" },
      caller: {
        kind: "quark-agent",
        quark: "Code",
        name: "Test the Projects quark with its tools",
        conversation: { kind: "quark", installation: "c1", key: "k", record: "r" },
      },
    },
  },
};
const approval: ConversationApproval = {
  id: "move",
  askedAt: 2,
  title: "matter_projects_edit",
  mcp: { server: MATTER_SERVER, tool: "matter_projects_edit" },
  input: '{"project":"dfa4bd98b51b7053","section":"Testing"}',
  options: [
    { id: "no", name: "Decline", kind: "reject_once" },
    { id: "once", name: "Allow", kind: "allow_once" },
  ],
};

/** The page as a conversation's host knows Projects' tool, on no computer; nothing else is read. */
const host = {
  connection: { computer: "", agent: undefined, confirmations: undefined, base: "" },
  quarks: {
    icon: () => undefined,
    senderIcon: () => undefined,
    tool: (name: string) =>
      name === "matter_projects_edit"
        ? { title: "Edit a project", quark: "Projects", icon: undefined }
        : undefined,
  },
} as Partial<ConversationHost> as ConversationHost;

/** A helper's call, described, its helper's task long, its line long too. */
const helped: PendingAsk = {
  whose: "Find every place the old billing export is still called and list them by service",
  request: {
    owner: { kind: "matter" },
    kind: "approval",
    approval: {
      ...approval,
      described:
        "Move Matter test project for every ask at a glance from Backlog to Testing on the board",
    },
  },
};

function Column({ width, id, ask }: { width: number; id: string; ask: PendingAsk }) {
  return (
    <div
      id={id}
      className="matter-conversation conversation"
      style={{ width, height: 280, justifyContent: "flex-end" }}
    >
      <PendingPanel onOpenLink={() => {}} asks={[ask]} calls={new Map()} />
      <div className="conversation-composer" style={{ height: 60 }} />
    </div>
  );
}

function Page() {
  const [line, setLine] = useState<string>();
  const asked: PendingAsk = {
    request: {
      owner: { kind: "matter" },
      kind: "approval",
      approval: line ? { ...approval, described: line } : approval,
    },
  };
  return (
    <ConversationHostContext.Provider value={host}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 16,
          alignItems: "flex-start",
          width: 1160,
        }}
      >
        <Column width={360} id="narrow-card" ask={card} />
        <Column width={760} id="wide-card" ask={card} />
        <Column width={760} id="wide-approval" ask={asked} />
        <Column width={360} id="narrow-helper" ask={helped} />
        <Column width={760} id="wide-helper" ask={helped} />
        <button
          type="button"
          onClick={() => setLine("Move Matter test from Backlog to Testing")}
          style={{ position: "fixed", top: 0, right: 0 }}
        >
          Describe
        </button>
      </div>
    </ConversationHostContext.Provider>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
flushSync(() => createRoot(root).render(<Page />));

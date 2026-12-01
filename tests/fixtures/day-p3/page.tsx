import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEvent } from "../../../src/agent/bridge.ts";
import type { AgentView } from "../../../src/agent/view.ts";
import { AgentCard } from "../../../src/renderer/onboarding/AgentCard.tsx";
import { ShellAtoms } from "../../../src/renderer/shell/registry.tsx";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { themeVariables } from "../../../src/sdk/appearance.ts";
import { forgetConversations } from "../../../src/ui/conversation/per-conversation.ts";
import { agentBridge, desktopBridge, matterConversation } from "../../bridge-fixture.ts";
import { appearanceSnapshot } from "./appearance.ts";
import "../../../src/renderer/index.css";

type Phase = "installing" | "connecting" | "ready";
const host = (() => {
  const element = document.getElementById("root");
  if (!element) throw new Error("No fixture root");
  return element;
})();
let root = createRoot(host);
let report = (_phase: Phase) => {};
const command = "printf confirmed >> notes.txt";

function Approval() {
  const [shown, show] = useState(true);
  return shown ? (
    <WaitingDialog
      items={[
        {
          computer: "here",
          kind: "approval",
          id: "command",
          askedAt: Date.now(),
          owner: { kind: "matter-agent" },
          approval: {
            id: "command",
            askedAt: Date.now(),
            title: command,
            toolKind: "execute",
            input: command,
            options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
          },
        },
      ]}
      pick={{ id: "command" }}
      iconOf={() => undefined}
      answer={async () => ({ ok: true })}
      approve={async () => true}
      reply={async () => true}
      onLater={() => show(false)}
      go={() => {}}
      shows={() => true}
      top={54}
    />
  ) : (
    <output>Card put away</output>
  );
}

function reset(theme: string) {
  flushSync(() => root.unmount());
  localStorage.clear();
  forgetConversations();
  root = createRoot(host);
  const snapshot = appearanceSnapshot();
  const palette = snapshot.themes.find((t) => t.id === theme)?.palette;
  if (!palette) throw new Error("No fixture theme");
  for (const [name, value] of Object.entries(themeVariables(palette)))
    document.documentElement.style.setProperty(name, value);
  return { ...snapshot, appearance: { ...snapshot.appearance, theme } };
}

function agent(theme: string) {
  const snapshot = reset(theme);
  let listener: ((event: AgentEvent) => void) | undefined;
  const conversation = matterConversation();
  const view = (phase: Phase): AgentView => {
    const install =
      phase === "installing"
        ? { state: "installing" as const, line: "Downloading 40%" }
        : { state: "installed" as const, version: "1" };
    const engine = {
      program: { by: "person" as const, version: "1", path: "/usr/local/bin/agent" },
      get: {
        by: "installer" as const,
        command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
      },
      install,
      signIn: { state: "idle" as const },
    };
    return {
      engines: { claude: engine, codex: engine, opencode: engine, pi: engine, antigravity: engine },
      access: "asks",
      session: {
        engine: "claude",
        auth: { state: "unknown" },
        connection: { state: phase === "ready" ? "ready" : "connecting" },
        options: [],
        running: false,
        queued: [],
        approvals: [],
        questions: [],
        commands: [],
      },
    };
  };
  let current = view("installing");
  const bridge = agentBridge({
    conversation: conversation.group,
    view: async () => current,
    // As main answers: a pick says where it went, here on the engine at once.
    request: async (request: { type: string }) =>
      request.type === "choose"
        ? { ok: true as const, picked: "applied" as const }
        : { ok: true as const },
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  report = (phase) =>
    flushSync(() => {
      current = view(phase);
      conversation.view(current);
      listener?.({ type: "view", view: current });
    });
  conversation.view(current);
  const desktop = desktopBridge({
    appearance: { snapshot, save: async () => {}, onChange: () => () => {} },
  });
  function Card() {
    const [next, setNext] = useState(false);
    return (
      <div className="onboarding-card matter-glass" style={{ top: 160 }}>
        <div className="onboarding-page">
          {next ? (
            <h2 className="onboarding-title">About you</h2>
          ) : (
            <AgentCard
              openExternal={() => {}}
              onPreparing={() => {}}
              onNext={() => setNext(true)}
              onLater={() => {}}
            />
          )}
        </div>
      </div>
    );
  }
  flushSync(() =>
    root.render(
      <ShellAtoms bridge={desktop} agent={bridge}>
        <Card />
      </ShellAtoms>,
    ),
  );
}

Object.assign(window, {
  dayP3: {
    agent,
    report: (phase: Phase) => report(phase),
    approval(theme: string) {
      reset(theme);
      flushSync(() => root.render(<Approval />));
    },
  },
});

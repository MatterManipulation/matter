import { SettingsCard } from "@matter/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ENGINE_CHOICES } from "../../../src/agent/engines.ts";
import { AgentRow, PathUnread } from "../../../src/renderer/AgentSettings.tsx";
import { AgentCard } from "../../../src/renderer/onboarding/AgentCard.tsx";
import { useAgent } from "../../../src/renderer/shell/agent.ts";
import { ABSENT, INSTALLED, onPage, sessionOn, viewOf } from "../../agent-store-fixture.tsx";
import "../../../src/renderer/index.css";

declare const __PI_FAILURE__: import("../../../src/agent/view.ts").EngineView["optionsDiscovery"];

/** Every engine's whole row at once, to measure them against each other. */
function Rows() {
  const agent = useAgent();
  const { view } = agent;
  if (!view) return null;
  return (
    <>
      <PathUnread agent={agent} view={view} />
      <SettingsCard>
        {ENGINE_CHOICES.map((choice) => (
          <AgentRow
            key={choice.id}
            agent={agent}
            view={view}
            choice={choice}
            openExternal={() => {}}
          />
        ))}
      </SettingsCard>
    </>
  );
}
const Settings = onPage(Rows, "agent");
const Card = onPage(AgentCard, "store");
let view = viewOf();
const store = {
  get: () => ({ view }),
  subscribe: () => () => {},
  request: async () => ({ ok: true as const }),
  act: async () => ({ ok: true as const }),
  models: async () => ({ ok: true as const, models: [] }),
};
const element = document.getElementById("root");
if (!element) throw new Error("The layout fixture has no root");
const root = createRoot(element);
const stages = [
  { ...ABSENT, install: { state: "installing" as const } },
  {
    ...ABSENT,
    install: {
      state: "installing" as const,
      line: "echo 'export PATH=\"$HOME/.local/bin:$PATH\"' >> your shell config file && source your shell config file",
    },
  },
  INSTALLED,
  {
    ...ABSENT,
    install: {
      state: "failed" as const,
      problem: { message: "Couldn't reach claude.ai. Check your connection, then Try again." },
    },
  },
  ABSENT,
  { ...INSTALLED, identity: { signedIn: true, label: "long-account-name@example.test" } },
  {
    ...INSTALLED,
    signIn: { state: "running" as const, acceptsCode: false, url: "https://signin.example.test" },
  },
];
Object.assign(window, {
  scenarios: stages.length,
  scenario(
    kind: "card" | "settings",
    at: number,
    narrow = false,
    width = narrow ? 320 : 728,
    failures = false,
  ) {
    view = viewOf({
      engines: {
        claude: stages[at] ?? ABSENT,
        codex: failures ? { ...ABSENT, program: { by: "none", unread: true } } : INSTALLED,
        opencode: {
          ...INSTALLED,
          program: {
            by: "person",
            version: "2.0.0",
            path: "~/bin/opencode",
            older: {
              line: "OpenCode 2.0.0 is older than this Matter was tried with (2.3.0)",
              update: false,
            },
          },
        },
        pi: {
          ...(failures
            ? {
                ...INSTALLED,
                program: { by: "person" as const, version: "0.65.0", path: "~/bin/pi" },
                optionsDiscovery: __PI_FAILURE__,
              }
            : ABSENT),
          get: { by: "hand", command: "curl -fsSL https://pi.dev/install.sh | sh" },
        },
        antigravity: {
          ...(failures
            ? {
                ...INSTALLED,
                program: { by: "person" as const, version: "0.65.0", path: "~/bin/pi" },
                optionsDiscovery: __PI_FAILURE__,
              }
            : ABSENT),
          get: { by: "hand", command: "curl -fsSL https://pi.dev/install.sh | sh" },
        },
      },
      session: sessionOn("claude"),
    });
    flushSync(() =>
      root.render(
        kind === "card" ? (
          <section aria-label="First open" className="onboarding-card">
            <Card
              store={store}
              openExternal={() => {}}
              onPreparing={() => {}}
              onNext={() => {}}
              onLater={() => {}}
            />
          </section>
        ) : (
          <section aria-label="Agent settings" className="settings-content" style={{ width }}>
            <Settings agent={store} />
          </section>
        ),
      ),
    );
  },
});

// @vitest-environment jsdom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AgentSettings } from "../src/renderer/AgentSettings.tsx";
import { MatterApp } from "../src/renderer/App.tsx";
import { DictationSettings } from "../src/renderer/dictation/DictationSettings.tsx";
import { EngineCards } from "../src/renderer/EngineCards.tsx";
import { QuarksPanel } from "../src/renderer/QuarksPanel.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge, QuarksSnapshot } from "../src/sdk/desktop.ts";
import type { DictationState } from "../src/sdk/dictation.ts";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { INSTALLED, viewOf } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge, quietDictation } from "./bridge-fixture.ts";
import { drafted, layoutStubs } from "./message-box-fixture.ts";
import { useOwnHost } from "./own-host.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const buttons = () => [...document.body.querySelectorAll("button")];
const button = (name: string) =>
  buttons().find((each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name);

/** `children` drawn in Matter's page, in the app's window (`inApp`) or in a
 * browser on another device. */
const drawIn = (bridge: DesktopBridge, children: ReactNode) =>
  act(async () => root.render(<ShellAtoms bridge={bridge}>{children}</ShellAtoms>));

const NO_QUARKS: QuarksSnapshot = {
  installed: [],
  building: [],
  failed: [],
  kit: { status: "ready" },
};

test.each([true, false])(
  "installing from a folder is offered in Matter's window, and says it is done on the computer elsewhere (in the app: %s)",
  async (inApp) => {
    const bridge = desktopBridge({ inApp });
    await drawIn(
      bridge,
      <QuarksPanel
        quarks={{ ...bridge.quarks, snapshot: async () => NO_QUARKS }}
        openable={[]}
        down={{}}
        onOpen={() => {}}
        onAsk={() => {}}
        openExternal={() => {}}
      />,
    );
    await act(async () => {});
    const folder = button(
      inApp ? "Install from folder…" : "Install from folder in Matter on the computer",
    );
    expect(folder?.getAttribute("aria-disabled")).toBe(inApp ? null : "true");
  },
);

test.each([true, false])(
  "Settings → Dictation chooses its key in Matter's window, and elsewhere says it is used on the computer (in the app: %s)",
  async (inApp) => {
    const state: DictationState = {
      card: { kind: "none" },
      model: { kind: "absent" },
      key: { choice: "either" },
      available: true,
    };
    const bridge = desktopBridge({ inApp });
    await drawIn(
      bridge,
      <DictationSettings bridge={bridge.dictation} state={state} platform="linux" />,
    );
    expect(document.body.querySelector('button[aria-haspopup="listbox"]') !== null).toBe(inApp);
    expect(container.textContent?.includes("Dictation is used in Matter on computer.")).toBe(
      !inApp,
    );
  },
);

test.each([true, false])(
  "an engine on the computer is said to be on this computer in Matter's window, and on the computer by its name elsewhere (in the app: %s)",
  async (inApp) => {
    const agent = {
      view: viewOf({ engines: { ...viewOf().engines, claude: INSTALLED } }),
      request: async () => undefined,
      act: async () => undefined,
      choose: async () => ({ picked: "applied" as const }),
    };
    await drawIn(desktopBridge({ inApp }), <EngineCards agent={agent} />);
    const card = button("Claude");
    // The fixture's computer is named "computer".
    expect(card?.textContent).toContain(inApp ? "On this computer" : "On computer");
    expect(container.textContent).not.toContain(inApp ? "On computer" : "this computer");
  },
);

test.each([
  ["Matter's window", true, false, "On this computer"],
  ["a browser holding one computer, whose head names none", false, false, "On computer"],
  ["a browser holding two, whose head names it", false, true, "On that computer"],
] as const)(
  "Settings → Agent says an engine is there, leaving the computer's name to its head only where the head says it: %s",
  async (_where, inApp, two, says) => {
    const view = viewOf({ engines: { ...viewOf().engines, codex: INSTALLED } });
    const other = {
      computer: {
        id: "00000000-0000-4000-8000-0000000000bb",
        name: "studio",
        icon: "desktop" as const,
      },
      matter: desktopBridge(),
      agent: undefined,
      base: "/computers/studio",
      state: { kind: "live" as const },
    };
    await act(async () =>
      root.render(
        <ShellAtoms
          bridge={desktopBridge({ inApp })}
          agent={agentBridge({ view: async () => view })}
          {...(two ? { elsewhere: [other] } : {})}
        >
          <AgentSettings openExternal={() => {}} connectCommands={async () => []} />
        </ShellAtoms>,
      ),
    );
    await act(async () => {});
    const states = [...container.querySelectorAll(".settings-engine-standing")].map(
      (each) => each.textContent,
    );
    expect(states).toContain(says);
  },
);

test.each([true, false])(
  "a page on another device that saved nothing yet opens on Matter's conversation; Matter's window opens on its menu (in the app: %s)",
  async (inApp) => {
    await act(async () => root.render(<MatterApp bridge={desktopBridge({ inApp })} />));
    await act(async () => {});
    expect([button("Close Matter") !== undefined, button("Settings") !== undefined]).toEqual([
      !inApp,
      inApp,
    ]);
  },
);

/** A message box under the host Matter's page gives its conversations. */
function Box({ bridge }: { bridge: DesktopBridge }) {
  const host = useOwnHost({ bridge, allowed: false });
  return (
    <ConversationHostContext.Provider value={host}>
      <ConversationComposer
        conversation="one"
        draft={drafted("")}
        onDraftChange={() => {}}
        running={false}
        availability={{ kind: "ready" }}
        onSend={async () => {}}
        onStop={async () => {}}
      />
    </ConversationHostContext.Provider>
  );
}

test.each([true, false])(
  "the message box has its mic in Matter's window and none elsewhere (in the app: %s)",
  async (inApp) => {
    const bridge = desktopBridge({ inApp });
    await drawIn(bridge, <Box bridge={bridge} />);
    await act(async () => {});
    expect(button("Dictate") !== undefined).toBe(inApp);
  },
);

test.each([true, false])(
  "a take listening on the computer records in Matter's window, and a page elsewhere neither records nor shows it (in the app: %s)",
  async (inApp) => {
    const asked: unknown[][] = [];
    const listening: DictationState = {
      card: { kind: "listening", take: "c", handsFree: false },
      model: { kind: "present" },
      key: { choice: "either" },
      available: true,
    };
    const bridge = desktopBridge({
      inApp,
      dictation: {
        ...quietDictation,
        snapshot: async () => listening,
        recordingFailed: async (...args) => void asked.push(["recordingFailed", ...args]),
        recorded: async (...args) => void asked.push(["recorded", ...args]),
      },
    });
    await act(async () => root.render(<MatterApp bridge={bridge} />));
    await act(async () => {});
    await act(async () => {});
    // jsdom has no microphone: the window says so for its take; elsewhere nothing opens one.
    expect(asked).toEqual(inApp ? [["recordingFailed", "c", "failed"]] : []);
    expect(document.body.querySelector(".dictation-card") !== null).toBe(inApp);
  },
);

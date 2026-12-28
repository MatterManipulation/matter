import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as Atom from "effect/reactivity/Atom";
import { useContext, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Standing } from "../../../src/contract/computers.ts";
import type { Device } from "../../../src/renderer/bridges.ts";
import { type Connection, connections } from "../../../src/renderer/connections.ts";
import { factsAtom } from "../../../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms } from "../../../src/renderer/shell/registry.tsx";
import { WindowFrame } from "../../../src/renderer/WindowFrame.tsx";
import { quarkWindowId, type WindowId } from "../../../src/renderer/window-area.ts";
import type { WindowTitle } from "../../../src/renderer/window-places.ts";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import { stagedAttachmentStore } from "../../../src/ui/conversation/staged-attachments.ts";
import "../../../src/renderer/index.css";

const LAPTOP_ID = "22222222-2222-4222-8222-222222222222";
const STUDIO_ID = "11111111-1111-4111-8111-111111111111";

const LAPTOP = {
  id: LAPTOP_ID,
  name: "Laptop",
  icon: "laptop" as const,
  origin: "https://laptop.example",
};

const entries: AgentEntry[] = Array.from({ length: 24 }, (_, index) => [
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

function fakeConnection(state: Connection["state"]): Connection {
  return {
    computer: LAPTOP,
    base: "",
    state,
    matter: {} as Connection["matter"],
    agent: {} as Connection["agent"],
  };
}

const device = {
  inApp: true,
  platform: "linux",
  network: { online: () => true, onChange: () => () => {} },
  computers: {
    kind: "link" as const,
    snapshot: async () => ({ ok: true as const, computers: [LAPTOP] }),
    onChange: () => () => {},
    ticket: () => new Promise(() => {}),
  },
} as unknown as Device;

type SceneMode = "standard" | "long-pill" | "narrow-tabs";

const noop = () => {};
const swap = {
  start: noop,
  move: noop,
  finish: noop,
  cancel: noop,
  keyDown: noop,
};

function App() {
  return (
    <ShellAtoms
      device={device}
      held={connections(null, [fakeConnection({ kind: "live" })])}
      starting={
        [
          [
            factsAtom,
            { [LAPTOP_ID]: { reach: { kind: "connected" }, trying: false, asked: false } },
          ],
        ] as [Atom.Writable<unknown>, unknown][]
      }
    >
      <Scene />
    </ShellAtoms>
  );
}

function Scene() {
  const registry = useContext(RegistryContext);
  const [compact, setCompact] = useState(window.innerWidth <= 500);
  const [mode, setMode] = useState<SceneMode>("standard");
  const [tries, setTries] = useState(0);

  const applyState = (
    connState: Connection["state"],
    reach: Standing,
    opts: { trying?: boolean; asked?: boolean; offerTry?: boolean } = {},
  ) => {
    registry.set(connectionsAtom, connections(null, [fakeConnection(connState)]));
    registry.set(factsAtom, {
      [LAPTOP_ID]: {
        reach,
        trying: opts.trying ?? false,
        asked: opts.asked ?? false,
        ...(opts.offerTry
          ? {
              tryNow: () => {
                setTries((n) => n + 1);
                applyState(
                  { kind: "away" },
                  { kind: "unreachable" },
                  {
                    trying: true,
                    asked: true,
                    offerTry: true,
                  },
                );
              },
            }
          : {}),
      },
    });
  };

  (
    window as unknown as {
      __awayTest: {
        setCompact(v: boolean): void;
        setMode(m: SceneMode): void;
        setConnected(): void;
        setReconnecting(): void;
        setUnreachable(): void;
        finishTry(): void;
        resetTries(): void;
        getTries(): number;
        stagePut(id: string, name: string, text: string): Promise<void>;
        stageGet(id: string): Promise<{ name: string; text: string } | null>;
        stageRemove(id: string): Promise<void>;
      };
    }
  ).__awayTest = {
    setCompact,
    setMode,
    setConnected: () => applyState({ kind: "live" }, { kind: "connected" }),
    setReconnecting: () => applyState({ kind: "away" }, { kind: "reconnecting" }),
    setUnreachable: () => applyState({ kind: "away" }, { kind: "unreachable" }, { offerTry: true }),
    finishTry: () =>
      applyState(
        { kind: "away" },
        { kind: "unreachable" },
        { trying: false, asked: false, offerTry: true },
      ),
    resetTries: () => setTries(0),
    getTries: () => tries,
    stagePut: async (id, name, text) => {
      const bytes = new TextEncoder().encode(text);
      await stagedAttachmentStore().put({
        id,
        computer: LAPTOP_ID,
        name,
        size: bytes.byteLength,
        bytes,
      });
    },
    stageGet: async (id) => {
      const record = await stagedAttachmentStore().get(id);
      return record ? { name: record.name, text: new TextDecoder().decode(record.bytes) } : null;
    },
    stageRemove: async (id) => {
      await stagedAttachmentStore().removeMany([id]);
    },
  };

  const tab2 = quarkWindowId({ quarkId: "board", number: 1 });
  const tab3 = quarkWindowId({ quarkId: "terminal", number: 1 });
  const tabs: WindowId[] = mode === "narrow-tabs" ? ["conversation", tab2, tab3] : ["conversation"];
  const titleOf = (id: string): WindowTitle => {
    if (mode === "long-pill") {
      return {
        quark: "Workspace Notes",
        place: "Quarterly Architecture and Layout Planning Notes",
        computer: { name: "MacBook Pro Studio Workstation" },
      };
    }
    if (id === tab2)
      return {
        quark: "Board",
        place: "Sprint Checklist",
        computer: { name: "Laptop", icon: "laptop" },
      };
    if (id === tab3)
      return {
        quark: "Terminal",
        place: "Build Logs",
        computer: { name: "Studio", icon: "desktop" },
      };
    return {
      quark: "Matter",
      ...(mode === "narrow-tabs" ? { place: "Release Checklist" } : {}),
      computer: { name: "Laptop", icon: "laptop" },
    };
  };

  const width = window.innerWidth;
  const height = window.innerHeight;

  return (
    <div
      className="app-root"
      data-compact={compact || undefined}
      style={{ "--window-header-height": "36px" } as React.CSSProperties}
    >
      <div className="matter-workspace">
        <WindowFrame
          id="conversation"
          title="Matter · Laptop"
          tabs={tabs}
          titleOf={titleOf}
          keys={{}}
          active
          inSight
          band={1}
          tiled
          compact={compact}
          zoomed={false}
          hidden={false}
          flashing={false}
          recording={mode === "narrow-tabs" ? noop : undefined}
          geometry={{ x: 0, y: 0, width, height }}
          header={compact ? { start: 60, end: 12 } : undefined}
          sidebarCollapsed={false}
          sidebarWidth={undefined}
          endPanelCollapsed={false}
          endPanelWidth={undefined}
          back={mode === "narrow-tabs" ? { label: "Back", onBack: noop } : undefined}
          computer={
            mode === "long-pill"
              ? undefined
              : {
                  value: LAPTOP_ID,
                  options: [
                    { value: STUDIO_ID, label: "Studio", here: true },
                    { value: LAPTOP_ID, label: "Laptop", here: false },
                  ],
                  onChange: noop,
                }
          }
          awayComputer={LAPTOP_ID}
          onGeometry={noop}
          onFocus={noop}
          onFocusEnter={noop}
          onFocusTab={noop}
          onMinimize={noop}
          onZoom={noop}
          onClose={noop}
          onCloseTab={noop}
          onSidebar={noop}
          onSidebarWidth={noop}
          onEndPanel={noop}
          onEndPanelWidth={noop}
          swap={swap}
          showAsks={() => noop}
        >
          <div className="conversation-window">
            <AgentConversationView
              label="Conversation"
              allowedActions={false}
              transcript={{ entries, name: "Agent", onOpenLink: noop, onOpenAttachment: noop }}
              composer={{
                conversation: "away-layout",
                draft: { text: "Draft while away", chips: [] },
                availability: { kind: "ready" },
                onDraftChange: noop,
                async onSend() {},
              }}
            />
          </div>
        </WindowFrame>
      </div>
    </div>
  );
}

const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
createRoot(host).render(<App />);

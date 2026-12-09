// @vitest-environment jsdom
// Install the DevTools hook before React loads; keep this side-effect import first.
import "./render-count-fixture.ts";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started } from "../src/renderer/window-area.ts";
import type { ConversationNews } from "../src/sdk/agent-controls.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { DictationState } from "../src/sdk/dictation.ts";
import { ARRIVING_MS } from "../src/ui/conversation/markdown/arrivals.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { commits } from "./render-count-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
HTMLCanvasElement.prototype.toDataURL = () => "";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  layoutStubs();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  commits.length = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.matterAgent;
  forgetConversations();
  vi.restoreAllMocks();
});

const installed = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  signIn: { state: "idle" },
} as const;
const ready: AgentView = {
  engines: {
    claude: installed,
    codex: installed,
    opencode: installed,
    pi: installed,
    antigravity: installed,
  },
  session: {
    engine: "claude",
    auth: { state: "signedIn", label: "Claude" },
    connection: { state: "ready" },
    options: [],
    running: true,
    queued: [],
    approvals: [],
    questions: [],
    commands: [],
  },
};
function quark(id: string): QuarkDescriptor {
  return {
    manifest: {
      id,
      title: id,
      version: "1",
      kit: "2026.11.30.05",
      renderer: "ui.js",
      icon: "icon.svg",
      window: { width: 600, height: 400 },
      views: ONE_SCREEN_VIEWS,
      description: id,
      operations: [],
    },
    installation: id,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: `/quarks/${id}` },
    rendererUrl: `app://matter/quarks/${id}/ui.js`,
  };
}
function BoardView() {
  return <p>Board content</p>;
}
function bridge(initial: MatterState): DesktopBridge {
  return desktopBridge({
    platform: "darwin",
    state: async () => initial,
    appearance: { snapshot: appearanceSnapshot(), save: async () => {}, onChange: () => () => {} },
  });
}
function measured(from: number) {
  const names: Record<string, number> = {};
  let total = 0;
  for (const count of commits.slice(from)) {
    total += count.total;
    for (const [name, n] of Object.entries(count.names)) names[name] = (names[name] ?? 0) + n;
  }
  return { total, names };
}
async function mount() {
  const conversation = matterConversation();
  conversation.view(ready);
  conversation.entries([{ kind: "start", id: "start", at: 1, turn: "live", engine: "claude" }]);
  conversation.entries([
    { kind: "agent", id: "reply", at: 2, turn: "live", engine: "claude", text: "Reading" },
  ]);
  const initial = await conversation.group.snapshot({ kind: "matter" });
  if (!initial.ok || !initial.snapshot) throw new Error("Conversation snapshot unavailable");
  const reply = initial.snapshot.entries.find((entry) => entry.kind === "reply");
  if (!reply) throw new Error("Initial reply unavailable");
  let seq = initial.snapshot.seq;
  const listeners = new Set<(next: ConversationNews) => void>();
  const agent = agentBridge({
    conversation: {
      ...conversation.group,
      news: (next) => {
        listeners.add(next);
        return () => {
          listeners.delete(next);
        };
      },
    },
    view: async () => ready,
  });
  window.matterAgent = agent;
  const board = quark("board");
  const other = quark("other");
  const state: MatterState = {
    quarks: [board, other],
    hostStatus: "ready",
    permissions: { installations: {}, seeWindows: true },
  };
  let push: ((next: MatterState) => void) | undefined;
  let dictate: ((next: DictationState) => void) | undefined;
  const desktop = bridge(state);
  desktop.dictation = {
    ...desktop.dictation,
    subscribe: (next) => {
      dictate = next;
      return () => {
        dictate = undefined;
      };
    },
  };
  desktop.subscribe = (next) => {
    push = next;
    return () => {
      push = undefined;
    };
  };
  saveArea(started([quarkWindow("board"), "settings", "conversation"]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={desktop}
        agentBridge={agent}
        loadQuark={async () => ({ default: oneScreen({ View: BoardView }) })}
      />,
    ),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(commits.some((count) => (count.names.SettingsView ?? 0) > 0)).toBe(true);
  });
  expect(container.textContent).toContain("Board content");
  expect(container.querySelector('[aria-label="Message Matter"]')).not.toBeNull();
  const mark = container.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="menu"][aria-label^="Matter"]',
  );
  if (!mark) throw new Error("Matter menu not found");
  await act(async () => mark.click());
  return {
    show: (text: string) =>
      act(async () => {
        if (!listeners.size) throw new Error("Conversation did not subscribe");
        seq++;
        for (const news of listeners)
          news({
            type: "change",
            address: { kind: "matter" },
            change: { seq, feed: "f", entries: [{ ...reply, text }] },
          });
      }),
    push: () =>
      act(async () => {
        if (!push) throw new Error("Shell did not subscribe");
        push({ ...state, quarks: [board, { ...other, status: "starting" }] });
      }),
    dictation: (next: DictationState) =>
      act(async () => {
        if (!dictate) throw new Error("Dictation did not subscribe");
        dictate(next);
        // An atom's update reaches its readers a turn later.
        await new Promise((resolve) => setImmediate(resolve));
      }),
  };
}

// Ceilings on all one change draws, at about twice what it draws now: the
// total only catches a draw of everything; a wrapper or one more line is not
// a regression. What must not draw is named in each test.
const SHELL_PER_WORD = 50;
const OUTSIDE_CONVERSATION = [
  "MatterWorkspace",
  "Nucleus",
  "MatterMenu",
  "WindowFrame",
  "SettingsView",
  "BoardView",
];
test("a streamed word draws only the conversation in the whole shell", async () => {
  const shell = await mount();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let words = "Reading";
  await shell.show(words);
  for (const name of OUTSIDE_CONVERSATION) {
    expect(
      commits.some((count) => (count.names[name] ?? 0) > 0),
      name,
    ).toBe(true);
  }
  for (let word = 0; word < 9; word++) {
    words += ` word${word}`;
    now += ARRIVING_MS;
    const from = commits.length;
    await shell.show(words);
    const count = measured(from);
    expect(container.textContent).toContain(words);
    expect(count.total).toBeGreaterThan(0);
    for (const name of OUTSIDE_CONVERSATION) expect(count.names[name] ?? 0, name).toBe(0);
    expect(count.total).toBeLessThanOrEqual(SHELL_PER_WORD);
  }
});
/** A push of Matter's state for another quark's change, with a quark window,
 * Settings and the conversation open and the mark's menu showing: what the
 * page draws in all, over the two commits it makes (main's push, then that
 * quark's UI unbinding). What draws lists every quark (Settings' rail, the
 * menu, Matter's status), and `WebPages`, drawn with the page, which places
 * its pages only when its windows or their layout changed. */
const SHELL_PER_STATE_PUSH = 270;
/** What shows nothing of the quark that changed, and so isn't drawn again. */
const UNTOUCHED = [
  "WindowFrame",
  "IconButton",
  "BoardView",
  "QuarkWindowView",
  "Conversation",
  "ConversationTranscript",
];
test("a push of Matter's state that changes another quark draws no window's frame, no other quark's view and not the conversation", async () => {
  const shell = await mount();
  const from = commits.length;
  await shell.push();
  const count = measured(from);
  expect(container.textContent).toContain("Board content");
  expect(count.names.MatterMenu).toBeGreaterThan(0);
  for (const name of UNTOUCHED) expect(count.names[name] ?? 0, name).toBe(0);
  expect(count.total).toBeLessThanOrEqual(SHELL_PER_STATE_PUSH);
});

test("dictation's news that changes none of what a message box shows draws no box", async () => {
  const shell = await mount();
  const quiet: DictationState = {
    card: { kind: "none" },
    model: { kind: "absent" },
    key: { choice: "either" },
    available: true,
  };
  // The model downloading: the box shows only whether dictation is on, listening or writing.
  for (const received of [10, 20, 30]) {
    const from = commits.length;
    await shell.dictation({ ...quiet, model: { kind: "downloading", received } });
    expect(measured(from).names.Composer ?? 0).toBe(0);
  }
  // Listening is what a box shows: it draws.
  const from = commits.length;
  await shell.dictation({ ...quiet, card: { kind: "listening" } as DictationState["card"] });
  expect(measured(from).names.Composer ?? 0).toBeGreaterThan(0);
});

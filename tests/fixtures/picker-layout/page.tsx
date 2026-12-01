import { createRoot } from "react-dom/client";
import { engineChoice } from "../../../src/agent/engines.ts";
import { AgentPicker } from "../../../src/ui/conversation/AgentPicker.tsx";
import type { EngineRead } from "../../../src/ui/conversation/host.ts";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import "../../../src/renderer/index.css";

/** Claude's fifteen models and its five efforts, as Claude Code lists them,
 * and eight of Codex's models. */
const EFFORTS = ["Low", "Medium", "High", "Extra high", "Max"];
const models = (engine: string) => ({
  options: [
    {
      id: "model",
      name: "Model",
      value: `${engine}-1`,
      values: Array.from({ length: engine === "claude" ? 15 : 8 }, (_, at) => ({
        value: `${engine}-${at + 1}`,
        name: `${engine} model ${at + 1}`,
      })),
    },
    ...(engine === "claude"
      ? [
          {
            id: "effort",
            name: "Effort",
            value: "low",
            values: EFFORTS.map((name) => ({ value: name.toLowerCase(), name })),
          },
          {
            id: "fast",
            name: "Fast mode",
            value: "off",
            values: [
              { value: "on", name: "On", description: "Charged to extra usage" },
              { value: "off", name: "Off" },
            ],
          },
        ]
      : []),
  ],
});
/** What the picker reads of Matter's page: each engine's models, kept once read. */
const reads = new Map<string, EngineRead>();
const listeners = new Set<() => void>();
const host = {
  engineOptions: async (engine: string) => {
    const read = models(engine);
    reads.set(engine, { state: "ready", options: read });
    for (const listener of listeners) listener();
    return read;
  },
  engineSetup: () => null,
  setupChanges: { subscribe: () => () => {}, get: () => undefined },
  engineReads: {
    get: (engine: string) => reads.get(engine),
    subscribe: (_engine: string, listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  },
  // Favourites, the rail's first tab: with the four engines, the real five.
  favourites: { list: [], toggle: () => {} },
} as unknown as ConversationHost;

/** A start view (its box reads its own width) 300 px down a phone's page upright, its picker in it;
 * on its side, the box at the page's foot as a conversation has it. */
const upright = window.innerHeight > window.innerWidth;
const keyboard = window.innerWidth <= 400 && window.innerHeight <= 400;
createRoot(document.getElementById("root") as HTMLElement).render(
  <ConversationHostContext.Provider value={host}>
    <div className="app-root" data-compact="">
      <div
        className="matter-conversation conversation-new"
        // Padded, not a margin: a margin would collapse through the page's root, which clips.
        style={{
          position: "relative",
          paddingTop: keyboard
            ? window.innerHeight - 108
            : upright
              ? 300
              : window.innerHeight - 120,
        }}
      >
        <div className="conversation-composer" style={{ position: "relative", height: 108 }}>
          <AgentPicker
            engines={[
              engineChoice("claude"),
              engineChoice("codex"),
              engineChoice("opencode"),
              engineChoice("pi"),
            ]}
            engine={{ value: "claude" }}
            options={models("claude").options}
            permissions={{
              value: "plan",
              values: [
                { value: "own", name: "Works on its own" },
                { value: "plan", name: "Plan" },
              ],
              onPick: async () => {},
            }}
            onRestart={() => {}}
            onOption={async () => {}}
            onEngine={async () => {}}
          />
        </div>
      </div>
    </div>
  </ConversationHostContext.Provider>,
);

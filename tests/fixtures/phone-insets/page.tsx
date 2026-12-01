import type { CSSProperties } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Palette } from "../../../src/renderer/palette/Palette.tsx";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import "../../../src/renderer/index.css";

const entries: AgentEntry[] = [
  {
    kind: "message",
    id: "m1",
    at: 1,
    from: { kind: "person" },
    text: "Check the insets.",
    delivery: { state: "accepted", turn: "t1" },
  },
  {
    kind: "reply",
    id: "r1",
    at: 2,
    turn: "t1",
    text: "Art reaches the bars while text and controls keep clear.",
  },
];

const noop = () => {};
const found = Array.from({ length: 12 }, (_, at) => ({
  id: `${at}`,
  section: "items" as const,
  title: `Session ${at}`,
  kind: "Session",
  actions: [
    { id: "open", title: "Open", target: { kind: "quark", quark: "code", computer: "mac" } },
  ] as const,
}));

const host = document.getElementById("root");
if (!host) throw new Error("No fixture root");
flushSync(() =>
  createRoot(host).render(
    <>
      <div className="app-root" data-compact="">
        <div
          className="nucleus"
          data-place="row"
          style={{ left: 12, top: 0, width: 48, height: 48 }}
        >
          <button
            type="button"
            className="nucleus-mark"
            style={{ top: 0, width: 48, height: 48 }}
          />
        </div>
        <div className="floating-window-place">
          <div className="floating-window" style={{ inset: 0, width: "100%", height: "100%" }}>
            <header
              className="floating-window-header"
              data-title-row=""
              style={{ "--header-row-start": "70px" } as CSSProperties}
            >
              <span className="window-pill">
                <button type="button" className="window-pill-title">
                  <span className="window-pill-words">
                    <span className="window-pill-place">{"A long place ".repeat(12)}</span>
                  </span>
                </button>
              </span>
            </header>
            <div className="floating-window-body">
              <AgentConversationView
                label="Conversation"
                allowedActions={false}
                transcript={{ entries, name: "Agent", onOpenLink() {}, onOpenAttachment() {} }}
                composer={{
                  conversation: "phone-insets",
                  draft: { text: "", chips: [] },
                  availability: { kind: "ready" },
                  running: false,
                  onDraftChange() {},
                  async onSend() {},
                }}
              />
            </div>
          </div>
        </div>
        <fieldset className="nucleus-panel matter-glass" data-fills="" hidden>
          <div className="nucleus-menu" data-home="">
            <div className="nucleus-home-rows" />
          </div>
          <div className="matter-dock-foot nucleus-home-dock">
            <Palette
              entries={found}
              uses={new Map()}
              iconOf={() => undefined}
              initial="s"
              dock={{ onAsk: noop }}
              onRun={noop}
              onClose={noop}
            />
          </div>
        </fieldset>
        <div className="palette matter-glass" hidden>
          <div className="palette-head">
            <input className="palette-field" placeholder="Search Matter" readOnly />
            <button type="button" className="palette-filter-button">
              <span>All</span>
            </button>
          </div>
          <div className="palette-list" role="listbox">
            <div className="palette-list-content">
              <div className="palette-section">
                <div className="palette-section-label">Actions</div>
                <button type="button" className="palette-row" role="option">
                  <span className="palette-title">Ask Matter</span>
                </button>
                <button type="button" className="palette-row" role="option">
                  <span className="palette-title">Open Settings</span>
                </button>
                <button type="button" className="palette-row" role="option">
                  <span className="palette-title">Find in the conversation</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div
        className="waiting-card matter-glass"
        style={{ "--waiting-top": "54px" } as CSSProperties}
      >
        <div className="waiting-detail">
          <div className="waiting-who">
            <span className="waiting-asker">Code, for an agent outside Matter</span>
            <span className="waiting-when">just now</span>
          </div>
          <h2 className="waiting-title">Add 1 repository?</h2>
          <form className="matter-conversation confirm-form">
            <div className="confirm-rows">
              <p className="confirm-rows-summary">Code makes its own copy of each repository.</p>
              <label className="confirm-note">
                <span className="confirm-note-label">Note for the agent</span>
                <textarea className="confirm-note-input" rows={2} defaultValue="noabc" />
              </label>
            </div>
            <div className="confirm-answers">
              <button type="button" className="matter-button" data-size="sm">
                Later
              </button>
              <button type="button" className="matter-button" data-size="sm">
                Decline with note
              </button>
              <button type="button" className="matter-button" data-size="sm" data-variant="primary">
                Add
              </button>
            </div>
          </form>
        </div>
      </div>
      <div className="matter-reconnecting">Reconnecting</div>
      <div className="matter-modal-backdrop" hidden>
        <div className="matter-modal-content matter-modal-content--narrow">Dialog</div>
      </div>
    </>,
  ),
);

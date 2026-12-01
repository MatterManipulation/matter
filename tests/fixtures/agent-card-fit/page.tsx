import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentRequest } from "../../../src/agent/bridge.ts";
import type { AgentView } from "../../../src/agent/view.ts";
import { AgentCard } from "../../../src/renderer/onboarding/AgentCard.tsx";
import { INSTALLED, onPage, viewOf } from "../../agent-store-fixture.tsx";
import "../../../src/renderer/index.css";

// The first open's agent card as Matter hangs it under the galaxy, on an
// agent that finds every engine or none: what it asks, and Later, are heard.
const Card = onPage(AgentCard, "store");
const heard: string[] = [];
let view: AgentView = viewOf();
/** Whether a choice waits for its answer, as a slow save does. */
let holding = false;
const store = {
  get: () => ({ view }),
  subscribe: () => () => {},
  request: async (request: AgentRequest) => {
    heard.push(request.type);
    if (holding && request.type === "choose") await new Promise(() => {});
    return request.type === "choose"
      ? { ok: true as const, picked: "applied" as const }
      : { ok: true as const };
  },
  act: async () => ({ ok: true as const }),
  models: async () => ({ ok: true as const, models: [] }),
};
const element = document.getElementById("root");
if (!element) throw new Error("The agent card fixture has no root");
const root = createRoot(element);
let shown = 0;
Object.assign(window, {
  heard,
  /** The card anew, its focus where it puts it, on every engine found or on
   * none; `hold`, its choices are never answered. */
  show(found: "five" | "none", hold = false) {
    heard.length = 0;
    holding = hold;
    (document.activeElement as HTMLElement | null)?.blur();
    view =
      found === "five"
        ? viewOf({
            engines: {
              claude: INSTALLED,
              codex: INSTALLED,
              opencode: INSTALLED,
              pi: INSTALLED,
              antigravity: INSTALLED,
            },
          })
        : viewOf();
    shown += 1;
    flushSync(() =>
      root.render(
        <section key={shown} className="onboarding-card matter-glass" style={{ top: 67 }}>
          <div className="onboarding-page">
            <Card
              store={store}
              openExternal={() => {}}
              onPreparing={() => {}}
              onNext={() => {}}
              onLater={() => heard.push("Later")}
            />
          </div>
        </section>,
      ),
    );
  },
});

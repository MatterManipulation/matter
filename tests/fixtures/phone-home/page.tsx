// Matter's page at home, with conversations on two computers that need the
// person, failed and work.
import { createRoot } from "react-dom/client";
import type { QuarkAgentActivity } from "../../../src/agent/bridge.ts";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { AgentStanding } from "../../../src/sdk/agent-state.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import { computer, reached, STUDIO, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

const LONG = "Add quarks and matter repos to the workspace and index them all";
const activity = (
  key: string,
  name: string,
  state: AgentStanding,
  minutes: number,
): QuarkAgentActivity => ({
  owner: { kind: "quark", installation: "board-mac", key, record: key },
  quark: { id: "board", title: "Board" },
  name,
  engine: "claude",
  activity: { state, since: Date.now() - minutes * 60_000 - 10_000 },
});
const held = [
  activity("ask", LONG, "approval", 40),
  activity("input", "Which colour?", "input", 12),
  activity("failed", LONG, "failed", 18),
  activity("work", "Add quarks and matter repos", "working", 3),
  activity("waits", "From Matter on studio", "waiting", 21),
];
const board = (): QuarkUiModule => ({
  default: defineUi({ views, components: { home: () => null, item: () => null } }),
});
const mac = computer(HERE, "mac", []);
localStorage.clear();
saveArea(started([quarkWindow("board", 1, HERE)]));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp
    bridge={mac.matter}
    agentBridge={{
      ...mac.agent,
      quarkActivity: { snapshot: async () => held, subscribe: () => () => {} },
    }}
    elsewhere={[reached(computer(STUDIO, "studio", []))]}
    loadQuark={async () => board()}
  />,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const settle = async () => {
  for (let at = 0; at < 24; at++) await frame();
};
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const box = (element: Element | null | undefined) => {
  if (!element) return undefined;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
/** How many of its letters show before the dots. */
const letters = (element: HTMLElement | null) => {
  if (!element) return 0;
  const words = element.textContent ?? "";
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return Number.NaN;
  canvas.font = getComputedStyle(element).font;
  if (element.scrollWidth <= element.clientWidth) return words.length;
  let shown = words.length;
  while (shown && canvas.measureText(`${words.slice(0, shown)}…`).width > element.clientWidth)
    shown--;
  return shown;
};

Object.assign(window, {
  scenes: async () => {
    while (!document.querySelector(".window-pill")) await frame();
    document
      .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]')
      ?.click();
    while (!document.querySelector(".nucleus-conversation .matter-computer-mark")) await frame();
    await settle();
    return {};
  },
  wants: [
    [320, 640],
    [360, 780],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    await settle();
    return {
      width: innerWidth,
      sideways: document.documentElement.scrollWidth > innerWidth,
      rows: all(".nucleus-conversation").map((row) => {
        const name = row.querySelector<HTMLElement>(".nucleus-conversation-place");
        const says = row.querySelector<HTMLElement>(".nucleus-conversation-says");
        const state = row.querySelector<HTMLElement>(".nucleus-conversation-state");
        return {
          state: row.dataset.state,
          row: box(row),
          name: box(name),
          letters: letters(name),
          says: says?.textContent,
          saysWhole: says ? says.scrollWidth <= says.clientWidth : undefined,
          saysInk: says ? getComputedStyle(says).color : undefined,
          saysAt: box(says),
          end: box(state),
          endWords: state?.textContent,
          endInk: state ? getComputedStyle(state).color : undefined,
        };
      }),
    };
  },
});

// Matter's page with Settings' window, whose search is at its list's head on a
// wide page and in its dock on a compact one.
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import { computer } from "../../spans-fixture.tsx";
import { HERE } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

const mac = computer(HERE, "mac", []);
localStorage.clear();
saveArea(started(["settings"]));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp bridge={mac.matter} agentBridge={mac.agent} />,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const settle = async () => {
  for (let at = 0; at < 30; at++) await frame();
};
const search = () =>
  [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Search settings"]')].find(
    (each) => each.checkVisibility(),
  );
let field: HTMLInputElement | undefined;
const now = () => ({
  compact: document.querySelector(".app-root")?.hasAttribute("data-compact"),
  /** The search focused first is drawn still, with the focus. */
  held: field?.isConnected === true && document.activeElement === field,
  /** How far down the window reaches. */
  bottom: document.querySelector(".floating-window")?.getBoundingClientRect().bottom,
});

Object.assign(window, {
  scenes: async () => {
    while (!document.querySelector(".floating-window")) await frame();
    return { coarse: matchMedia("(pointer: coarse)").matches };
  },
  wants: [
    [1280, 800, "focus"],
    [1280, 420],
    [1280, 800],
    [780, 360, "focus"],
    [780, 200],
  ],
  sized: async (width: number, height: number, then?: "focus") => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    await settle();
    if (then === "focus") {
      field = search();
      field?.focus();
      await settle();
    }
    return now();
  },
});

// Matter's page over one computer's Board, whose windows draw what a fixture
// gives, and what a fixture reads of the page it drew.
import type { ComponentType, FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import { defineUi, type LayoutProps } from "../../../src/sdk/ui.ts";
import { computer, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";

export function drawBoard(
  Home: FunctionComponent,
  layout?: ComponentType<LayoutProps<typeof views>>,
) {
  const mac = computer(HERE, "mac", []);
  localStorage.clear();
  saveArea(started([quarkWindow("board", 1, HERE)]));
  const board = {
    default: defineUi({
      views,
      components: { home: Home, item: Home },
      ...(layout ? { layout } : {}),
    }),
  };
  createRoot(document.body.appendChild(document.createElement("div"))).render(
    <MatterApp bridge={mac.matter} agentBridge={mac.agent} loadQuark={async () => board} />,
  );
}

export const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
export const find = (selector: string) => document.querySelector<HTMLElement>(selector);
export const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
export const box = (element: Element | null | undefined) => {
  if (!element) return undefined;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};

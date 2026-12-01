// Matter's real waiting line/card, with an owner that can put it away.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { drawn, surface } from "./drawn.ts";

let root: Root | undefined, host: HTMLElement | undefined;
let clicked = false;
let received = Promise.resolve();
const buttonNamed = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === label,
  );
function clearChipControls() {
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
}
async function drawChipControls(card: boolean) {
  clearChipControls();
  clicked = false;
  function Waiting() {
    const [beside, setBeside] = useState<HTMLDivElement | null>(null);
    const [visible, setVisible] = useState(true);
    return (
      <>
        <div className="app-title-row" style={{ height: 48 }} />
        <div
          ref={setBeside}
          className="title-row-beside"
          data-words=""
          style={{ left: 150, top: 24, maxWidth: 1000 }}
        />
        {visible && (
          <WaitingDialog
            beside={card ? null : beside}
            items={[1, 2].map((n) => ({
              computer: "here",
              kind: "confirmation",
              id: `ask-${n}`,
              askedAt: n,
              request: {
                id: `ask-${n}`,
                askedAt: n,
                title: `Continue ${n}?`,
                rows: [],
                confirmLabel: "Continue",
                requester: { id: "atlas", installation: "atlas", title: "Atlas" },
                ...(card ? {} : { caller: { kind: "matter-agent" as const } }),
              },
            }))}
            iconOf={() => undefined}
            answer={async () => ({ ok: true })}
            approve={async () => true}
            reply={async () => true}
            onLater={() => setVisible(false)}
            go={() => {}}
            shows={() => false}
            top={12}
          />
        )}
      </>
    );
  }
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Waiting />));
  await surface(() => buttonNamed("Later") ?? null);
  return readChipControls();
}
const readChipControls = () => ({
  trusted: clicked,
  shown: !!document.querySelector('[role="dialog"]'),
  position: document.querySelector(".waiting-position")?.textContent?.trim(),
});
export function chipPoint(label: string) {
  const button = buttonNamed(label);
  if (!button) throw Error(`No waiting control: ${label}`);
  const r = button.getBoundingClientRect(),
    x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  clicked = false;
  received = new Promise<void>((done) =>
    button.addEventListener(
      "click",
      (e) => {
        clicked = e.isTrusted;
        done();
      },
      { once: true },
    ),
  );
  return {
    x,
    y,
    hit: button.contains(document.elementFromPoint(x, y)),
    region: getComputedStyle(button).getPropertyValue("-webkit-app-region"),
    height: r.height,
  };
}
export async function chipPressed(label: string) {
  await received;
  const position = label === "Next request" ? "2 of 2" : "1 of 2";
  await drawn(() => {
    const state = readChipControls();
    return (label === "Later" ? !state.shown : state.position === position) ? true : undefined;
  });
  return { clicked, ...readChipControls() };
}
Object.assign(window, {
  drawChipControls,
  clearChipControls,
  chipPoint,
  chipPressed,
  readChipControls,
});

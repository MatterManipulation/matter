// The small bar over the title row, where a press must reach its buttons and
// not drag the window.
import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import { drawn, surface } from "./drawn.ts";

let root: Root | undefined, host: HTMLElement | undefined;
let clicked = false;
let received = Promise.resolve();
/** What its buttons did, in order. */
let did: string[] = [];
const buttonNamed = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === label,
  );
function clearCardControls() {
  root?.unmount();
  host?.remove();
  root = undefined;
  host = undefined;
}
async function drawCardControls() {
  clearCardControls();
  clicked = false;
  did = [];
  function Waiting() {
    const [visible, setVisible] = useState(true);
    return (
      <>
        <div className="app-title-row" style={{ height: 48 }} />
        {visible && (
          <WaitingDialog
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
                caller: { kind: "matter-agent" as const },
              },
            }))}
            answer={async () => ({ ok: true })}
            approve={async () => true}
            reply={async () => true}
            onLater={() => {
              did.push("Put away");
              setVisible(false);
            }}
            onMore={() => did.push("1 more waiting")}
            go={() => did.push("Open")}
            shows={() => false}
          />
        )}
      </>
    );
  }
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  flushSync(() => root?.render(<Waiting />));
  await surface(() => buttonNamed("Put away") ?? null);
}
export function cardPoint(label: string) {
  const button = buttonNamed(label);
  if (!button) throw Error(`No control on the card: ${label}`);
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
  };
}
export async function cardPressed(label: string) {
  await received;
  await drawn(() => (did.at(-1) === label ? true : undefined));
  return { clicked, did: did.at(-1) };
}
Object.assign(window, {
  drawCardControls,
  clearCardControls,
  cardPoint,
  cardPressed,
});

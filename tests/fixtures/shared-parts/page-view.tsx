// A page an agent showed, in a glass window moved by a transform, as a
// conversation draws it: its frame opened full size and put back by real
// input, its guest's loads counted.
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { PageView } from "../../../src/ui/conversation/PageView.tsx";
import { KEYS_HELD_MS } from "../../../src/ui/conversation/page-keys.ts";
import { useAskShown } from "../../../src/ui/frame.tsx";
import { useAsking } from "../../../src/ui/index.tsx";
import { drawn, surface } from "./drawn.ts";

/** A page that keeps what is done in it only as long as its document lives. */
const GUEST = `data:text/html,${encodeURIComponent("<p id=kept>fresh</p>")}`;

const page: Extract<AgentEntry, { kind: "page" }> = {
  kind: "page",
  id: "p",
  at: 1,
  turn: "t",
  title: "Counter",
  html: "<p>Counter</p>",
  height: 120,
  agent: { id: "claude", name: "Claude" },
};
const host = {
  pages: {
    show: async () => GUEST,
    drop: () => {},
    heights: () => () => {},
    wheels: () => () => {},
    escapes: () => () => {},
    look: "",
  },
} as unknown as ConversationHost;

let frame: (HTMLElement & { executeJavaScript(code: string): Promise<unknown> }) | undefined;
let loads = 0;

export async function drawPageView() {
  const place = document.body.appendChild(document.createElement("div"));
  flushSync(() =>
    createRoot(place).render(
      <section className="floating-window matter-glass parts-controls" aria-label="Page view">
        <ConversationHostContext.Provider value={host}>
          <PageView page={page} />
        </ConversationHostContext.Provider>
      </section>,
    ),
  );
  // Loaded once its control shows; from then on, any load is a second one.
  await surface(() => document.querySelector('button[aria-label="Open full size"]'));
  frame = document.querySelector("webview") as typeof frame;
  frame?.addEventListener("did-start-loading", () => {
    loads += 1;
  });
  await frame?.executeJavaScript('document.getElementById("kept").textContent = "done"');
}

/** A card that asks the person, drawn where they answer it: as a window's
 * conversation draws Matter's asks (`useAskShown`), or as a quark draws one
 * of its own (`useAsking`, from the kit). Its note field first. */
function Ask({ name, quarks }: { name: string; quarks: boolean }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  return quarks ? (
    <QuarkAsk name={name} card={card} setCard={setCard} />
  ) : (
    <MatterAsk name={name} card={card} setCard={setCard} />
  );
}

type AskProps = { name: string; card: HTMLElement | null; setCard(card: HTMLElement | null): void };

function MatterAsk(props: AskProps) {
  useAskShown({ kind: "confirmation", id: props.name }, props.card);
  return <AskCard {...props} />;
}

/** Placed before it shows, as Terminal places its card at the prompt: hidden
 * by a style for a frame, then shown. */
function QuarkAsk(props: AskProps) {
  useAsking(props.card);
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div style={{ visibility: placed ? "visible" : "hidden" }}>
      <AskCard {...props} />
    </div>
  );
}

function AskCard({ name, setCard }: AskProps) {
  return (
    <section ref={setCard} aria-label={name}>
      <input aria-label={`${name} note`} />
      <button type="button">Allow</button>
    </section>
  );
}

/** A card that asks arrives, beside the page. `late`: the frame's own focus,
 * which Electron runs in main, is asked for as it arrives, so it lands after
 * the page has given the keys to the card. */
export function askArrives(name: string, late: boolean) {
  const place = document.body.appendChild(document.createElement("div"));
  // The late one is a quark's own card.
  flushSync(() => createRoot(place).render(<Ask name={name} quarks={late} />));
  if (late) document.querySelector<HTMLElement>("webview")?.focus();
}

/** What a card holds now: what the person typed in its note, whether it has
 * the person's keys, and whether the page is opened. */
export function askState(name: string) {
  const note = document.querySelector<HTMLInputElement>(`input[aria-label="${name} note"]`);
  return {
    typed: note?.value ?? null,
    focused: document.hasFocus() && document.activeElement === note,
    open: document.querySelector("dialog")?.open ?? null,
  };
}

/** Once the page is back and the card has held the person's keys for as long
 * as the page holds them for it, whatever lands meanwhile; at most a few
 * seconds, so a card that never gets them fails the test, not the launch. */
export async function asked(name: string) {
  let since: number | undefined;
  const until = performance.now() + 5_000;
  await drawn(() => {
    const now = performance.now();
    const { focused, open } = askState(name);
    since = focused && !open ? (since ?? now) : undefined;
    return (since !== undefined && now - since >= KEYS_HELD_MS) || now > until ? true : undefined;
  });
  return askState(name);
}

/** A point inside the page's frame, for a real press in its guest. */
export function pageViewFramePoint() {
  const frame = document.querySelector("webview");
  if (!frame) throw new Error("No frame");
  const { left, top, width, height } = frame.getBoundingClientRect();
  return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
}

/** A control's centre, for a real press there. */
export function pageViewPoint(label: string) {
  const element = document.querySelector(`button[aria-label="${label}"]`);
  if (!element) throw new Error(`No ${label}`);
  const { left, top, width, height } = element.getBoundingClientRect();
  return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
}

/** Once the page is `open` or put back: whether it covers the window's whole
 * page, and its guest's loads and what it kept. */
export async function pageViewState(open: boolean) {
  const dialog = await drawn(() => {
    const found = document.querySelector("dialog");
    return found && found.open === open ? found : undefined;
  });
  const box = dialog.getBoundingClientRect();
  return {
    modal: dialog.matches(":modal"),
    covers: box.width === innerWidth && box.height === innerHeight,
    same: document.querySelector("webview") === frame,
    loads,
    // The frame there now: one loaded again keeps nothing.
    kept: await (document.querySelector("webview") as typeof frame)?.executeJavaScript(
      'document.getElementById("kept").textContent',
    ),
    focused: document.activeElement?.getAttribute("aria-label") ?? null,
  };
}

Object.assign(window, {
  askArrives,
  asked,
  askState,
  drawPageView,
  pageViewFramePoint,
  pageViewPoint,
  pageViewState,
});

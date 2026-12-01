import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { EarlierContext, type EarlierRead } from "../../../src/ui/conversation/earlier.ts";
import {
  type ConversationPlace,
  ConversationTranscript,
} from "../../../src/ui/conversation/Transcript.tsx";
import "../../../src/renderer/index.css";
import "./proof.css";

const element = document.getElementById("root");
if (!element) throw new Error("No root");
const root = createRoot(element);
const entries: AgentEntry[] = [];
const agent = { id: "a", name: "Assistant" };
function append(index: number) {
  const turn = `turn-${index}`;
  entries.push(
    {
      kind: "message",
      id: `message-${index}`,
      at: index * 100,
      text: `Question ${index}`,
      from: { kind: "person" },
      delivery: { state: "accepted", turn },
    },
    { kind: "start", id: `start-${index}`, at: index * 100 + 1, turn },
    {
      kind: "reply",
      id: `reply-${index}`,
      at: index * 100 + 2,
      turn,
      agent,
      text: `Answer ${index}.\n\n${"A paragraph that wraps in a narrow conversation. ".repeat(12)}`,
    },
    { kind: "turn", id: turn, at: index * 100 + 3, outcome: "completed" },
  );
}
const frame = () => new Promise(requestAnimationFrame);
// Two paints let ResizeObserver's layout writes and their scroll events settle.
const laidOut = async () => {
  await frame();
  await frame();
};
const place: ConversationPlace = { folds: new Map() };
const leftAt = () => place.scroll?.row;
let hidden = false;
let expandedDock = true;
/** Drawn as the phone kept it, read-only, before its live read. */
let kept = false;
/** What is before the entries held, and how it is read. */
let earlier: EarlierRead | undefined;
let active: Parameters<typeof ConversationTranscript>[0]["active"];
function render() {
  flushSync(() =>
    root.render(
      <main>
        <section hidden={hidden} className={expandedDock ? "expanded-dock" : undefined}>
          <EarlierContext.Provider value={earlier}>
            <ConversationTranscript
              kept={kept}
              entries={[...entries]}
              name="Assistant"
              where={place}
              {...(active ? { active } : {})}
              onOpenLink={() => {}}
              onOpenAttachment={() => {}}
            />
          </EarlierContext.Provider>
        </section>
        <aside>Another window</aside>
      </main>,
    ),
  );
}
function log() {
  const found = document.querySelector<HTMLElement>('[role="log"][aria-label="Conversation"]');
  if (!found) throw new Error("No conversation");
  return found;
}
function words(text: string) {
  const nodes = document.createTreeWalker(log(), NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    if (!node.textContent?.startsWith(text)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  }
  throw new Error(`Missing ${text}`);
}
function snapshot(text: string) {
  const box = log().getBoundingClientRect();
  const row = words(text);
  return {
    top: row.top,
    bottom: row.bottom,
    visible: row.bottom > box.top && row.top < box.bottom - 120,
    scroll: log().scrollTop,
    height: log().scrollHeight,
  };
}
/** Reads up to where what is held begins, which asks for the part before it,
 * and on while that is on its way: where words in view are as it comes. */
async function readUp(part: AgentEntry[], text: string) {
  flushSync(() => root.render(null));
  place.scroll = undefined;
  let come: (() => void) | undefined;
  let asked = 0;
  earlier = {
    older: new Set(),
    subagents: false,
    loading: false,
    load: () => {
      asked += 1;
      if (earlier) earlier = { ...earlier, loading: true };
      queueMicrotask(render);
      return new Promise((resolve) => {
        come = () => {
          entries.unshift(...part);
          earlier = undefined;
          render();
          resolve(true);
        };
      });
    },
  };
  render();
  await laidOut();
  const up = async (top: number) => {
    log().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    log().scrollTop = top;
    await laidOut();
  };
  await up(300);
  await up(120);
  // Wheeled on at the top, where nothing is left to scroll.
  log().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
  const before = words(text).top;
  const keys = [...log().querySelectorAll("[data-row]")].map((row) => row.getAttribute("data-row"));
  come?.();
  await laidOut();
  await laidOut();
  const after = words(text).top;
  const drawn = log().textContent ?? "";
  await up(Math.max(0, log().scrollTop - 200));
  earlier = undefined;
  return { asked, before, after, first: keys[0], drewIt: drawn.includes("The first of all") };
}
/** Steps and words of one turn, as a long one at work holds them. */
function longTurn(from: number, to: number): AgentEntry[] {
  return Array.from({ length: to - from }, (_, n) => ({
    kind: "reply" as const,
    id: `said-${from + n}`,
    at: from + n,
    turn: "long",
    agent,
    text: `Said ${from + n}.\n\n${"Words of a turn that is still at work. ".repeat(9)}`,
  }));
}
async function proof() {
  for (let i = 0; i < 8; i++) append(i);
  render();
  await laidOut();
  const initial = snapshot("Answer 7.");
  hidden = true;
  render();
  await laidOut();
  const hiddenHeight = log().clientHeight;
  // An approval can go away while another window is in focus.
  expandedDock = false;
  append(8);
  render();
  await laidOut();
  hidden = false;
  render();
  await laidOut();
  const shown = snapshot("Answer 8.");

  // A reader who scrolled up owns that position through the same transition.
  log().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
  log().scrollTop = 250;
  await laidOut();
  const before = words("Question 1").top;
  const top = log().scrollTop;
  hidden = true;
  render();
  await laidOut();
  append(9);
  render();
  await laidOut();
  hidden = false;
  render();
  await laidOut();
  const reading = { before, after: words("Question 1").top, top, restored: log().scrollTop };

  // A quark may mount its conversation before its tab is shown.
  flushSync(() => root.render(null));
  place.scroll = undefined;
  hidden = true;
  render();
  append(10);
  render();
  await laidOut();
  hidden = false;
  render();
  await laidOut();
  const mountedHidden = snapshot("Answer 10.");
  flushSync(() => root.render(null));
  entries.splice(0);
  append(11);
  render();
  await laidOut();
  const shortThread = snapshot("Answer 11.");

  // What the phone kept, read at its middle, gives way to the live read of
  // the same rows in another part of the window: the place holds.
  flushSync(() => root.render(null));
  place.scroll = undefined;
  entries.splice(0);
  for (let i = 0; i < 8; i++) append(i);
  kept = true;
  render();
  await laidOut();
  log().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
  log().scrollTop = 250;
  await laidOut();
  const keptAt = words("Question 1").top;
  flushSync(() => root.render(null));
  kept = false;
  render();
  await laidOut();
  const keptToLive = { before: keptAt, after: words("Question 1").top };

  // The part before what is held comes as the person reads up: whole turns,
  // then one whose window cut a turn at work in two, drawn again as one row.
  entries.splice(0);
  append(20);
  const said = entries[2];
  if (said?.kind === "reply") entries[2] = { ...said, text: `The first of all. ${said.text}` };
  for (let i = 21; i < 24; i++) append(i);
  const part = entries.splice(0);
  for (let i = 24; i < 30; i++) append(i);
  const turns = await readUp(part, "Question 25");
  entries.splice(0);
  active = { agent, turn: "long", waiting: false };
  const opening: AgentEntry[] = [
    {
      kind: "message",
      id: "opens",
      at: 0,
      text: "The first of all",
      from: { kind: "person" },
      delivery: { state: "accepted", turn: "long" },
    },
    { kind: "start", id: "opens-start", at: 0, turn: "long" },
  ];
  entries.push(...longTurn(8, 20));
  const inOneTurn = await readUp([...opening, ...longTurn(0, 8)], "Said 9.");
  // A part that is itself inside that turn: the one row grows upwards.
  entries.splice(0);
  entries.push(...longTurn(8, 20));
  const inside = longTurn(0, 8);
  const start = inside[0];
  if (start?.kind === "reply") inside[0] = { ...start, text: `The first of all. ${start.text}` };
  const insideTurn = await readUp(inside, "Said 9.");
  // Opened on what the phone kept, at the middle of it; the live read holds
  // less of it, with that row or without.
  active = undefined;
  const reopened = async (liveFrom: number, to = 64, keptFrom = 40) => {
    flushSync(() => root.render(null));
    entries.splice(0);
    for (let i = keptFrom; i < to; i++) append(i);
    place.scroll = { row: "message-52", above: 0 };
    kept = true;
    render();
    await laidOut();
    const before = keptFrom > 52 ? log().getBoundingClientRect().top : words("Question 52").top;
    const anchor = leftAt();
    entries.splice(0);
    for (let i = liveFrom; i < to; i++) append(i);
    kept = false;
    earlier = {
      older: new Set(),
      subagents: false,
      loading: false,
      load: () => new Promise(() => {}),
    };
    render();
    // As rows come into sight and take their own height, a glide follows the end.
    for (let frames = 0; frames < 60; frames++) await frame();
    const found = (log().textContent ?? "").includes("Question 52");
    const bottom = log().scrollHeight - log().clientHeight - log().scrollTop;
    const result = { before, after: found ? words("Question 52").top : null, bottom, anchor };
    earlier = undefined;
    return result;
  };
  const reopenedHeld = await reopened(50);
  const reopenedLong = await reopened(50, 90);
  const reopenedGone = await reopened(56);
  // The phone's copy lacks the row: the live read holds it, or doesn't.
  const lackedHeld = await reopened(50, 64, 58);
  const lackedLong = await reopened(50, 90, 80);
  const lackedGone = await reopened(56, 64, 58);
  flushSync(() => root.render(null));
  place.scroll = undefined;
  render();
  for (let frames = 0; frames < 60; frames++) await frame();
  const fresh = log().scrollHeight - log().clientHeight - log().scrollTop;
  // Read at a row that is no record's, a turn's that is starting, over what
  // waits, as news comes.
  flushSync(() => root.render(null));
  place.scroll = undefined;
  entries.splice(0);
  for (let i = 90; i < 96; i++) append(i);
  const waits = (n: number): AgentEntry => ({
    kind: "message",
    id: `waits-${n}`,
    at: 100_000 + n,
    text: `Waits ${n}. ${"Words that wait their turn. ".repeat(60)}`,
    from: { kind: "person" },
    delivery: { state: "queued", position: n } as never,
  });
  for (let n = 0; n < 6; n++) entries.push(waits(n));
  active = { agent, turn: "next", waiting: false, starting: "starting" };
  render();
  await laidOut();
  const starts = log().querySelector<HTMLElement>('[data-row="starting:next"]');
  if (!starts) throw new Error("No starting row");
  log().dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
  log().scrollTop += starts.getBoundingClientRect().top - log().getBoundingClientRect().top + 2;
  await laidOut();
  const atStart = { row: leftAt(), before: words("Waits 0.").top, after: 0 };
  for (let n = 6; n < 9; n++) {
    entries.push(waits(n));
    render();
    await laidOut();
  }
  for (let frames = 0; frames < 60; frames++) await frame();
  atStart.after = words("Waits 0.").top;
  root.unmount();
  return {
    atStart,
    reopenedHeld,
    reopenedLong,
    reopenedGone,
    lackedHeld,
    lackedLong,
    lackedGone,
    fresh,
    initial,
    hiddenHeight,
    shown,
    reading,
    mountedHidden,
    shortThread,
    keptToLive,
    turns,
    inOneTurn,
    insideTurn,
  };
}
Object.assign(window, { proof: proof() });

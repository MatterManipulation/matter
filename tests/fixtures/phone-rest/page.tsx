import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import { runFind } from "../../../src/ui/conversation/find-owner.ts";
import type { MessageDraft } from "../../../src/ui/conversation/message-draft.ts";
import type { ConversationRequest } from "../../../src/ui/conversation/types.ts";
import { type WindowFrame, WindowFrameContext } from "../../../src/ui/frame.tsx";
import { SidebarLayout, useSidebar } from "../../../src/ui/sidebar.tsx";
import { atRest } from "../at-rest.ts";
import "../../../src/renderer/index.css";

const entries: AgentEntry[] = Array.from({ length: 12 }, (_, index) => [
  {
    kind: "message" as const,
    id: `m${index}`,
    at: index,
    from: { kind: "person" as const },
    text: `Question ${index}`,
    delivery: { state: "accepted" as const, turn: `t${index}` },
    ...(index === 10 && {
      context: [
        { kind: "text" as const, title: "Quote", text: "A long passage ".repeat(20), source: "r9" },
        { kind: "file" as const, path: `/home/me/${"a-long-name-".repeat(12)}.txt` },
      ],
    }),
  },
  {
    kind: "reply" as const,
    id: `r${index}`,
    at: index,
    turn: `t${index}`,
    agent: { id: "a", name: "Agent" },
    // A heading of an answer's takes the focus of Find and of its own links.
    text: `${index === 0 ? "## Rivers\n\n" : ""}Answer ${index}. ${"Words enough to wrap on a phone's width. ".repeat(index === 11 ? 60 : 6)}`,
  },
]).flat();
const card: ConversationRequest = {
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id: "a",
    askedAt: 1,
    title: "git push",
    toolKind: "execute",
    input: "git push",
    options: [
      { id: "once", name: "Allow once", kind: "allow_once" },
      { id: "no", name: "Decline", kind: "reject_once" },
    ],
  },
};

const question: ConversationRequest = {
  owner: { kind: "matter" },
  kind: "question",
  question: {
    id: "q",
    askedAt: 1,
    message: "",
    fields: [
      {
        key: "q0",
        title: "River Choice",
        description: "Which river would you like to explore or write about next?",
        required: true,
        kind: "choice",
        options: ["Amazon", "Nile", "Danube"].map((name) => ({
          value: name,
          title: name,
          description: "The world's largest river by water volume, flowing through South America",
        })),
        own: true,
      },
    ],
  },
};

type Set = {
  question?: boolean;
  /** The head over the conversation: a window's row and its quark's own. */
  head?: number;
  text?: string;
  blocked?: boolean;
  running?: boolean;
  card?: boolean;
  list?: boolean;
};
/** The list, whose row of the thread already open changes no place. */
function Threads() {
  const { picked } = useSidebar();
  return (
    <nav aria-label="Threads">
      <button type="button" onClick={picked}>
        This thread
      </button>
    </nav>
  );
}

let sends = 0;
let change: (next: Set) => void = () => {};
function Page() {
  const [shown, setShown] = useState<Set>({});
  const [draft, setDraft] = useState<MessageDraft>({ text: "", chips: [] });
  const [list, setList] = useState(false);
  change = (next) => {
    setShown((now) => ({ ...now, ...next }));
    if (next.text !== undefined) setDraft({ text: next.text, chips: [] });
    if (next.list !== undefined) setList(next.list);
  };
  const panel = {
    collapsed: false,
    width: undefined,
    resize: () => {},
    present: () => () => {},
  };
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    compact: true,
    command: () => () => {},
    sidebar: {
      ...panel,
      collapsed: !list,
      narrow: () => () => {},
      drawerOpen: list,
      close: () => setList(false),
    },
    endPanel: panel,
    showActions: () => () => {},
    dialogs: null,
    showAsk: () => () => {},
  };
  return (
    <div
      className="app-root"
      data-compact=""
      style={{ boxSizing: "border-box", paddingTop: shown.head }}
    >
      <WindowFrameContext.Provider value={frame}>
        <SidebarLayout sidebar={<Threads />}>
          <AgentConversationView
            label="Conversation"
            allowedActions={false}
            transcript={{
              entries,
              name: "Agent",
              requests: shown.card ? [card] : shown.question ? [question] : [],
              onOpenLink() {},
              onOpenAttachment() {},
            }}
            composer={{
              conversation: "phone-rest",
              draft,
              onDraftChange: setDraft,
              availability: shown.blocked
                ? { kind: "blocked", placeholder: "Choose its permissions below" }
                : { kind: "ready" },
              running: shown.running === true,
              attachments: { items: [], addFiles() {}, remove() {} },
              async onSend() {
                sends += 1;
              },
              // The turn ends at the press, as one that was ending anyway.
              async onStop() {
                change({ running: false });
              },
              bar: {
                start: (
                  <span className="conversation-choice conversation-picker">
                    <button
                      type="button"
                      className="conversation-switch conversation-picker-toggle"
                      aria-label="Agent and model"
                    >
                      A
                    </button>
                  </span>
                ),
                end: <button type="button">Usage</button>,
              },
            }}
          />
        </SidebarLayout>
      </WindowFrameContext.Provider>
    </div>
  );
}

const find = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`No ${selector}`);
  return found;
};
const named = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.getAttribute("aria-label") === name || each.textContent === name,
  );
/** Whether the control named `name` is drawn. */
const drawn = (name: string) => named(name)?.checkVisibility() === true;
/** The question's options in view, the last by the part of it that shows. */
function optionsInView() {
  const body = document.querySelector(".conversation-pending-body");
  if (!body) return 0;
  const shown = [...body.querySelectorAll<HTMLElement>("[data-question-row]")];
  const boxTop = find(".conversation-composer").getBoundingClientRect().top;
  let total = 0;
  for (const each of shown) {
    const row = each.getBoundingClientRect();
    let bottom = Math.min(row.bottom, boxTop);
    for (let at = each.parentElement; at; at = at.parentElement)
      if (getComputedStyle(at).overflowY !== "visible")
        bottom = Math.min(bottom, at.getBoundingClientRect().bottom);
    total += Math.max(0, bottom - row.top) / row.height;
  }
  return Math.round(total * 100) / 100;
}
// Thin glass, as Settings → Appearance sets it.
document.documentElement.toggleAttribute("data-glass", true);
document.documentElement.style.setProperty("--matter-glass-density", "40%");
function measure() {
  const box = find(".conversation-composer").getBoundingClientRect();
  const log = find('[role="log"]');
  const rows = [...document.querySelectorAll<HTMLElement>("[data-row]")];
  const last = rows.at(-1)?.getBoundingClientRect();
  const read = rows.find((row) => row.textContent?.startsWith("Answer 1."));
  return {
    open: drawn("Add to the message"),
    usage: drawn("Usage"),
    send: drawn("Send"),
    stop: drawn("Stop"),
    boxHeight: Math.round(box.height),
    boxGlass: getComputedStyle(find(".conversation-composer")).backdropFilter,
    /** Whether something behind the box shows through it. */
    boxClear: /\/ 0?\.\d+\)$|rgba\(.*, 0(\.\d+)?\)$/.test(
      getComputedStyle(find(".conversation-composer")).backgroundColor,
    ),
    clears: getComputedStyle(log).scrollPaddingBottom,
    dock: find(".conversation-dock").offsetHeight,
    boxBottom: Math.round(window.innerHeight - box.bottom),
    field: {
      width: Math.round(find(".conversation-composer textarea").getBoundingClientRect().width),
      scroll: find(".conversation-composer textarea").scrollTop,
    },
    lastTop: Math.round(last?.top ?? 0),
    glyphLeft: Math.round(named("Agent and model")?.getBoundingClientRect().left ?? 0),
    actRight: Math.round(
      (drawn("Stop") ? named("Stop") : named("Send"))?.getBoundingClientRect().right ?? 0,
    ),
    menuRows: [...document.querySelectorAll(".conversation-command")].map((row) =>
      Math.round(row.getBoundingClientRect().height),
    ),
    sends,
    /** How much of the question's options shows, in options. */
    options: optionsInView(),
    latest: named("Scroll to end") !== undefined,
    focused: document.activeElement === find(".conversation-composer textarea"),
    /** The air between the last row and the box's dock. */
    gap: Math.round(find(".conversation-dock").getBoundingClientRect().top - (last?.bottom ?? 0)),
    room: find(".conversation-room").offsetHeight,
    atEnd: log.scrollHeight - log.clientHeight - log.scrollTop <= 2,
    readTop: read && Math.round(read.getBoundingClientRect().top),
    listWidth: Math.round(find(".matter-sidebar").getBoundingClientRect().width),
    listShown: find(".matter-sidebar").checkVisibility({ visibilityProperty: true }),
    listOver: Boolean(
      document
        .elementFromPoint(window.innerWidth - 4, window.innerHeight / 2)
        ?.closest(".matter-sidebar"),
    ),
  };
}
/** A sent message's quote and file, in a column `width` wide (its own where none). */
async function carried(width?: number) {
  const pane = find(".conversation");
  pane.style.width = width ? `${width}px` : "";
  for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
  const row = find(".conversation-user:has(.conversation-quote-source)").getBoundingClientRect();
  const chips = [
    ...document.querySelectorAll<HTMLElement>(".conversation-user .conversation-attachment"),
  ];
  const said = {
    chips: chips.map((chip) => {
      const box = chip.getBoundingClientRect();
      const words = chip.querySelector<HTMLElement>("button, span");
      return {
        inside: box.left >= row.left - 0.5 && box.right <= row.right + 0.5,
        wide: box.width,
        ends: Math.round(row.right - box.right),
        cut: !!words && words.scrollWidth > words.clientWidth,
        dots: words && getComputedStyle(words).textOverflow,
      };
    }),
  };
  pane.style.width = "";
  return said;
}
/** Goes through what Find finds of `word`: how far each match stands under Find's bar, and over the end of the ink. */
async function matches(word: string) {
  const top = () => find(`[data-row="${read}"]`).getBoundingClientRect().top;
  const log = find('[role="log"]').getBoundingClientRect();
  const read = [...document.querySelectorAll<HTMLElement>("[data-row]")].find(
    (row) => row.getBoundingClientRect().bottom > log.top + 60,
  )?.dataset.row;
  const was = top();
  runFind(find(".conversation"));
  const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  await drawn();
  const opened = top() - was;
  const field = find(".conversation-find-field") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, word);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await drawn();
  const count = Number(find(".conversation-find-count").textContent?.split(" of ")[1]);
  const said: { under: number; over: number }[] = [];
  for (let at = 0; at < count; at++) {
    const [range] = CSS.highlights.get("conversation-found-current") ?? [];
    const match = (range as Range).getBoundingClientRect();
    // "Scroll to end" has the last 44 px over the box, and the words fade out over the 28 above it.
    const ink = find(".conversation-dock").getBoundingClientRect().top - 72;
    said.push({
      under: match.top - find(".conversation-find").getBoundingClientRect().bottom,
      over: ink - match.bottom,
    });
    // Closed at the last one: at the first there is nothing over it to give the room back to.
    if (at < count - 1) named("Next match")?.click();
    await drawn();
  }
  const before = top();
  named("Close find")?.click();
  await drawn();
  return { said, opened, closed: top() - before };
}
Object.assign(window, {
  atRest,
  measure,
  carried,
  matches,
  set: (next: Set) => change(next),
  at: (selector: string) => {
    const box = find(selector).getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  },
  readBack: () => {
    const log = find('[role="log"]');
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -300, bubbles: true }));
    log.scrollTop = 250;
  },
  toEnd: () => named("Scroll to end")?.click(),
});
createRoot(find("#root")).render(<Page />);

// Matter's page with a conversation whose subagents work, wait and have ended.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import type { QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import type { ConversationRequest } from "../../../src/ui/conversation/types.ts";
import { computer, views } from "../../spans-fixture.tsx";
import { HERE, quarkWindow } from "../../window-fixture.ts";
import { answerable, atRest } from "../at-rest.ts";
import "../../../src/renderer/index.css";

type Tool = Extract<AgentEntry, { kind: "tool" }>;
const START = Date.now();
const subagent = (
  id: string,
  description: string,
  minutes: number,
  more: Partial<NonNullable<Tool["subagent"]>> = {},
): Tool => ({
  kind: "tool",
  id,
  at: START - minutes * 60_000,
  turn: "t",
  title: "Task",
  status: more.state === undefined || more.state === "running" ? "in_progress" : "completed",
  subagent: { description, state: "running", ...more },
});
const ended = (id: string, name: string, state: "done" | "failed" | "stopped", at: number): Tool =>
  subagent(id, name, 30, {
    state,
    endedAt: START - at * 60_000,
    runs: { engine: "claude" },
    ...(state === "failed" ? { summary: "The tests failed" } : {}),
  });
const WORKING = [
  subagent("icon", "A computer has an icon", 104, {
    summary: "Run affected suites",
    runs: { engine: "claude" },
  }),
  subagent("pass", "Phone pass, round one", 44, {
    summary: "Run a command",
    runs: { engine: "claude" },
  }),
  subagent("words", "Plain, true words", 33, {
    summary: "Running a command",
    runs: { engine: "antigravity" },
  }),
  subagent("s23", "The person’s S23: why it takes so long to open a thread", 14, {
    summary: "Working",
    runs: { engine: "codex" },
  }),
];
const ENDED = [
  ended("failed1", "Read the missing file", "failed", 2),
  ended("failed2", "Build the docs", "failed", 3),
  ended("failed3", "Review the diff", "failed", 4),
  ...Array.from({ length: 4 }, (_, at) => ended(`s${at}`, `Stopped work ${at}`, "stopped", 5 + at)),
  ...Array.from({ length: 9 }, (_, at) => ended(`d${at}`, `Finished work ${at}`, "done", 10 + at)),
];
const COMMAND: Tool = {
  kind: "tool",
  id: "command",
  at: START - 10_000,
  turn: "t",
  title: "pnpm test",
  toolKind: "execute",
  status: "pending",
  parent: "words",
  input: "for f in tests/*.ts; do\n  pnpm vitest run $f\ndone\npnpm typecheck\npnpm check",
};
const ASK: ConversationRequest = {
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id: "a",
    askedAt: 1,
    call: "command",
    title: "git push",
    options: [
      { id: "y", name: "Allow once", kind: "allow_once" },
      { id: "n", name: "Decline", kind: "reject_once" },
    ],
  },
};
/** An answer long enough to scroll the conversation. */
const answer = (id: string, at: number): AgentEntry => ({
  kind: "reply",
  id,
  at,
  turn: "t",
  text: "The tables are built from the river data, one per basin, and each is checked against its source before it is written. ".repeat(
    6,
  ),
});
const said: AgentEntry[] = [
  {
    kind: "message",
    id: "m",
    at: 1,
    from: { kind: "person" },
    text: "When you wait for subagents and I send a message it doesn’t steer you directly, like elsewhere",
    delivery: { state: "accepted", turn: "t" },
  },
];
type Shown = {
  /** How many work, of `WORKING`. */
  working: number;
  ended?: boolean;
  asks?: boolean;
};
let change: (next: Shown) => void = () => {};
/** Each size's own drawing, in which nothing has been opened yet. */
let drawing = 0;
function Conversation() {
  const [shown, setShown] = useState<Shown>({ working: 4, ended: true });
  change = setShown;
  const works = WORKING.slice(0, shown.working);
  const entries: AgentEntry[] = [
    ...said,
    answer("r1", 2),
    answer("r2", 3),
    answer("r3", 4),
    ...(shown.ended ? ENDED : []),
    ...works,
    ...(shown.asks ? [COMMAND] : []),
  ];
  return (
    <AgentConversationView
      key={drawing}
      label="Conversation"
      allowedActions={false}
      transcript={{
        entries,
        name: "Agent",
        owner: { kind: "matter" },
        onOpenLink() {},
        onOpenAttachment() {},
        requests: shown.asks ? [ASK] : [],
      }}
      composer={{
        conversation: "subagents",
        draft: { text: "", chips: [] },
        availability: { kind: "ready" },
        running: true,
        onDraftChange() {},
        async onSend() {},
        async onStop() {},
      }}
    />
  );
}
const board = (): QuarkUiModule => ({
  default: defineUi({ views, components: { home: Conversation, item: Conversation } }),
});
const mac = computer(HERE, "mac", []);
localStorage.clear();
saveArea(started([quarkWindow("board", 1, HERE)]));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp bridge={mac.matter} agentBridge={mac.agent} loadQuark={async () => board()} />,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const box = (element: Element | null | undefined) => {
  if (!element) return undefined;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
/** The line, folded or the open list's head. */
const LINE = ".conversation-now-subagents > button[aria-expanded], .conversation-now-row button";
const press = async (selector = LINE) => {
  const at = find(selector)?.getBoundingClientRect();
  if (!at) throw new Error(`Nothing at ${selector}`);
  // Hit-tested: what lies over it would take the press.
  const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
  if (!(hit instanceof HTMLElement || hit instanceof SVGElement))
    throw new Error(
      `Nothing hit at ${selector} ${JSON.stringify(at)} in ${innerWidth}x${innerHeight}`,
    );
  hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await atRest();
};
/** A finger down `by` from `selector`'s middle. */
const swipe = async (selector: string, by: number) => {
  const at = find(selector)?.getBoundingClientRect();
  if (!at) throw new Error(`Nothing at ${selector}`);
  const x = at.left + at.width / 2;
  const y = at.top + at.height / 2;
  const target = document.elementFromPoint(x, y);
  if (!target) throw new Error("Nothing hit");
  const touch = (type: string, clientY: number) => {
    const touches = [new Touch({ identifier: 1, target, clientX: x, clientY })];
    target.dispatchEvent(new TouchEvent(type, { bubbles: true, touches }));
  };
  touch("touchstart", y);
  touch("touchmove", y + by / 2);
  touch("touchmove", y + by);
  target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, touches: [] }));
  await atRest();
};
function read() {
  const card = find(".conversation-now-subagents");
  const line = find(LINE);
  return {
    page: { width: innerWidth, height: innerHeight },
    card: box(card),
    composer: box(find(".conversation-composer")),
    line: {
      open: line?.getAttribute("aria-expanded"),
      overflows: !!line && line.scrollWidth > line.clientWidth + 1,
    },
    sideways: document.documentElement.scrollWidth > innerWidth,
  };
}

/** Where the conversation rests: the room left under it, how far its end is
 * under the view, and where the last answer ends over the strip. */
const rest = () => {
  const log = find('[role="log"]');
  const rows = all('[role="log"] [data-row]');
  const last = rows[rows.length - 1]?.getBoundingClientRect().bottom ?? Number.NaN;
  return {
    room: find(".conversation-room")?.offsetHeight,
    under: log ? Math.round(log.scrollHeight - log.clientHeight - log.scrollTop) : undefined,
    above: Math.round((find(".conversation-now")?.getBoundingClientRect().top ?? 0) - last),
    at: log ? Math.round(log.scrollTop) : undefined,
    scrolls: !!log && log.scrollHeight > log.clientHeight + 400,
  };
};
/** The list opened and folded by a press, then by a swipe, then a subagent
 * ending while it is open. */
const folds = async () => {
  const before = rest();
  await press();
  await press();
  const pressed = rest();
  await press();
  const open = rest();
  await swipe(".conversation-now-line", 90);
  const swiped = rest();
  await press();
  change({ working: 2, ended: true });
  await atRest();
  const ended = rest();
  await press();
  change({ working: 4, ended: true });
  await atRest();
  return { before, pressed, open, swiped, ended };
};
/** As with the keyboard up, the list open and one asking: what asks, its buttons, the list. */
const keyboard = async () => {
  // The box opened, as a finger's press opens it, which brings the keyboard up.
  find(".conversation-composer .matter-field")?.click();
  find(".conversation-composer .matter-field")?.focus();
  change({ working: 4, ended: true, asks: true });
  await atRest();
  if (find(".conversation-now-line")?.getAttribute("aria-expanded") === "false")
    find(".conversation-now-line")?.click();
  await atRest();
  await answerable(".conversation-pending button");
  const pending = find(".conversation-pending");
  return {
    open: find(".conversation-now-line")?.getAttribute("aria-expanded"),
    composer: box(find(".conversation-composer")),
    card: box(find(".conversation-now-subagents")),
    line: box(find(".conversation-now-line")),
    pending: box(pending),
    buttons: all(".conversation-pending button")
      .filter((each) => /Allow|Decline/.test(each.textContent ?? ""))
      .map((each) => {
        const at = each.getBoundingClientRect();
        const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
        return { words: each.textContent, reached: hit !== null && each.contains(hit) };
      }),
  };
};

Object.assign(window, {
  scenes: async () => {
    while (!find(".conversation-now")) await frame();
    await atRest();
    return { compact: find(".app-root")?.hasAttribute("data-compact") };
  },
  wants: [
    [360, 780],
    [320, 640],
    [412, 915],
    [780, 360],
    [360, 400],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    drawing += 1;
    if (width === 360 && height === 400) return keyboard();
    change({ working: 4, ended: true });
    await atRest();
    const rests = await folds();
    const log = find('[role="log"]');
    // The person's own wheel, up.
    log?.dispatchEvent(new WheelEvent("wheel", { deltaY: -500, bubbles: true, cancelable: true }));
    if (log) log.scrollTop -= 500;
    await atRest();
    const readUp = await folds();
    drawing += 1;
    change({ working: 4 });
    await atRest();
    const folded = read();
    change({ working: 4, ended: true });
    await atRest();
    await press();
    const unfolded = read();
    await press('button[aria-label="Ended subagents"]');
    const working = read();
    const swiped = [];
    for (const from of [
      ".conversation-now-line",
      ".conversation-now-handle",
      ".conversation-now-list",
    ]) {
      await swipe(from, 90);
      swiped.push(read().line);
      await press();
      swiped.push(read().line);
    }
    await press(".conversation-now-handle");
    const pressed = read().line;
    return {
      rests,
      readUp,
      folded,
      unfolded,
      working,
      swiped,
      pressed,
    };
  },
});

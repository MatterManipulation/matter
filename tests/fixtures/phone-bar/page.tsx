// Matter's whole page in the hand: a window for each way a bar is filled, a
// conversation, and home with more of everything than fits.
import { SearchField, WindowDock } from "@matter/ui";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { QuarkAgentActivity } from "../../../src/agent/bridge.ts";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import type { AgentStanding } from "../../../src/sdk/agent-state.ts";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import type { ConversationRequest } from "../../../src/ui/conversation/types.ts";
import { agentBridge, desktopBridge, heldAs } from "../../bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "../../one-screen.ts";
import { quarkOf, quarkWindow, stateOf, WITH_WINDOW } from "../../window-fixture.ts";
import { all, box, find, frame } from "../phone-page/drawn.tsx";
import "../../../src/renderer/index.css";

const noop = () => {};
/** A page that scrolls, over the bar. */
const Page = ({ children }: { children?: ReactNode }) => (
  <>
    <div data-scrolls="" style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "0 16px" }}>
      {Array.from({ length: 30 }, (_, at) => `Line ${at + 1}`).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
    {children}
  </>
);
function Search() {
  const [query, setQuery] = useState("");
  return <SearchField label="Search threads" value={query} onValue={setQuery} />;
}
const entries: AgentEntry[] = Array.from({ length: 12 }, (_, at) => [
  {
    kind: "message" as const,
    id: `m${at}`,
    at,
    from: { kind: "person" as const },
    text: `Question ${at}`,
    delivery: { state: "accepted" as const, turn: `t${at}` },
  },
  {
    kind: "reply" as const,
    id: `r${at}`,
    at,
    turn: `t${at}`,
    text: `Answer ${at}, in a few words.`,
  },
]).flat();
const REQUEST = {
  owner: { kind: "matter" },
  kind: "approval",
  approval: {
    id: "push",
    askedAt: 1,
    title: "git push",
    toolKind: "execute",
    input: "git push",
    options: [
      { id: "allow", name: "Allow", kind: "allow_once" },
      { id: "decline", name: "Decline", kind: "reject_once" },
    ],
  },
} satisfies ConversationRequest;
/** A conversation, its box ready or saying why it takes no words, a card over it or none. */
const conversation = (blocked: boolean, asks: boolean) =>
  function Conversation() {
    return (
      <AgentConversationView
        label="Conversation"
        allowedActions={false}
        transcript={{
          entries,
          name: "Agent",
          onOpenLink: noop,
          onOpenAttachment: noop,
          requests: asks ? [REQUEST] : [],
        }}
        composer={{
          conversation: `phone-bar ${blocked}`,
          draft: { text: "", chips: [] },
          availability: blocked
            ? { kind: "blocked", placeholder: "Sign in to Claude on studio to go on here." }
            : { kind: "ready" },
          running: false,
          onDraftChange: noop,
          async onSend() {},
        }}
      />
    );
  };
const PAGES = {
  both: () => (
    <Page>
      <WindowDock label="Threads" lead={{ label: "New thread", icon: "add", onSelect: noop }}>
        <Search />
      </WindowDock>
    </Page>
  ),
  field: () => (
    <Page>
      <WindowDock label="Search settings">
        <Search />
      </WindowDock>
    </Page>
  ),
  act: () => (
    <Page>
      <WindowDock label="Changes" lead={{ label: "Commit and push", onSelect: noop }} />
    </Page>
  ),
  off: () => (
    <Page>
      <WindowDock
        label="Changes"
        lead={{ label: "Commit and push", disabled: "Nothing to commit yet", onSelect: noop }}
      />
    </Page>
  ),
  neither: () => <Page />,
  talk: conversation(false, false),
  blocked: conversation(true, false),
  asks: conversation(false, true),
};
type PageName = keyof typeof PAGES;

const EXTRA = "Projects Slides Draw Screens PDF Terminal Browser Jira Devices Write".split(" ");
const quark = (id: string, title: string) =>
  quarkOf(
    id,
    { ...WITH_WINDOW, title, views: ONE_SCREEN_VIEWS },
    { run: 1, rendererUrl: `app://matter/quarks/${id}/ui.js` },
  );
const quarks = [
  ...Object.keys(PAGES).map((name) => quark(name, name)),
  ...EXTRA.map((name) => quark(name.toLowerCase(), name)),
];
const TITLES = [
  "Move sign-in to passkeys on every platform we ship",
  "Which currencies should prices show?",
  "Upgrade the image library",
  "Speed up the search index",
  "Harbour, spring launch",
];
const agents = (["approval", "input", "failed", "working"] as const).flatMap(
  (state: AgentStanding, group) =>
    TITLES.slice(0, state === "working" ? 5 : 2).map(
      (name, at): QuarkAgentActivity => ({
        owner: {
          kind: "quark",
          installation: "both",
          key: `${state}${at}`,
          record: `${state}${at}`,
        },
        quark: { id: "both", title: "Code" },
        name,
        engine: "codex",
        activity: { state, since: Date.now() - (group * 9 + at + 2) * 60_000 },
      }),
    ),
);

/** Two more computers, each with one thing under way. */
const elsewhere = (["laptop", "server"] as const).map((icon, at) =>
  heldAs(
    desktopBridge({
      computer: { id: `00000000-0000-4000-8000-0000000000a${at}`, name: `${icon} upstairs`, icon },
      state: async () => stateOf(quark("jira", "Jira")),
    }),
    agentBridge({
      quarkActivity: {
        snapshot: async () => agents.filter(({ name }) => name === TITLES[at]).slice(0, 1),
        subscribe: () => noop,
      },
    }),
  ),
);

const insets = { top: 26, right: 0, bottom: 48, left: 0 };
/** A page this short has the keyboard up, which is over the system's bar. */
const KEYBOARD_UP = 600;
const inset = (page: { width: number; height: number }) => {
  const now =
    page.width > page.height
      ? { top: 24, right: 48, bottom: 0, left: 0 }
      : { ...insets, bottom: page.height < KEYBOARD_UP ? 0 : insets.bottom };
  for (const [side, px] of Object.entries(now))
    document.documentElement.style.setProperty(`--matter-inset-${side}`, `${px}px`);
  return now;
};
inset({ width: innerWidth, height: innerHeight });
localStorage.clear();
saveArea(started(Object.keys(PAGES).map((name) => quarkWindow(name))));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp
    bridge={desktopBridge({
      platform: "linux",
      inApp: false,
      state: async () => stateOf(...quarks),
    })}
    agentBridge={agentBridge({
      quarkActivity: { snapshot: async () => agents, subscribe: () => noop },
    })}
    elsewhere={elsewhere}
    loadQuark={async (url) => ({
      default: oneScreen({ View: PAGES[url.split("/").at(-2) as PageName] ?? PAGES.neither }),
    })}
  />,
);

const settle = async () => {
  await new Promise((done) => setTimeout(done, 250));
  await frame();
};
const mark = () => find(".nucleus-mark");
/** Opens a window by its tile, among all of them. */
async function open(name: PageName) {
  if (!find(".hand-home")) mark()?.click();
  await settle();
  find(".hand-home-all")?.click();
  await settle();
  all('[role="dialog"][aria-label="All quarks"] .nucleus-tile')
    .find((tile) => tile.textContent === name)
    ?.click();
  await settle();
}
const within = (name: PageName, selector: string) =>
  find(`[data-window-id="quark:${name}"] ${selector}`);
const measure = (name: PageName) => ({
  mark: box(find(".nucleus")),
  marks: all(".nucleus canvas").length,
  markShows: find(".nucleus")?.checkVisibility({ visibilityProperty: true }) ?? false,
  field: box(within(name, ".matter-dock-field")),
  act: box(within(name, ".matter-dock-lead > button")),
  scrolls: box(within(name, "[data-scrolls]")),
  fades: within(name, "[data-over-dock]") !== null,
  composer: box(within(name, ".conversation-composer")),
  card: box(within(name, ".conversation-pending")),
});
const read = async (name: PageName) => {
  await open(name);
  return measure(name);
};

/** What home's search finds for `words`, best first, then with a keyboard
 * `keyboard` high half up and up, then home as it was. */
async function search(words: string, keyboard = 0) {
  const input = find(".nucleus-home-dock input");
  if (!(input instanceof HTMLInputElement)) throw new Error("No search at home");
  const type = async (text: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  };
  input.focus();
  await type(words);
  const found = {
    list: box(find(".palette-list")),
    rows: all(".palette-list .palette-row").map(box),
    field: box(find(".palette-dock")),
    homeShows: find(".hand-home")?.checkVisibility({ visibilityProperty: true }) ?? false,
  };
  const at = () => ({ list: box(find(".palette-list")), field: box(find(".palette-dock")) });
  let risen: Record<"halfUp" | "up", ReturnType<typeof at>> | undefined;
  if (keyboard) {
    const page = innerHeight;
    const ms = 60_000;
    window.matterKeyboard?.([0, keyboard], page, ms, Date.now() - ms / 2);
    await frame();
    const halfUp = at();
    window.matterKeyboard?.([keyboard], page);
    await frame();
    risen = { halfUp, up: at() };
    window.matterKeyboard?.([0], page);
  }
  await type("");
  input.blur();
  return {
    ...found,
    risen,
    homeAfter: find(".hand-home")?.checkVisibility({ visibilityProperty: true }),
  };
}

Object.assign(window, {
  open,
  scenes: async () => {
    while (!find(".floating-window")) await frame();
    await settle();
    const page = { width: innerWidth, height: innerHeight };
    const bars: Partial<Record<PageName, ReturnType<typeof measure>>> = {};
    for (const name of ["both", "field", "act", "neither", "talk", "blocked", "asks"] as const)
      bars[name] = await read(name);
    await open("off");
    within("off", ".matter-dock-lead > button")?.click();
    await settle();
    const said = { words: within("off", ".matter-dock-said")?.textContent, ...measure("off") };
    await open("both");
    within("both", "input")?.focus();
    await settle();
    const typing = measure("both");
    within("both", "input")?.blur();
    await open("talk");
    within("talk", ".conversation-composer textarea")?.focus();
    await settle();
    const writing = measure("talk");
    mark()?.click();
    await settle();
    const home = {
      mark: box(find(".nucleus")),
      field: box(find(".nucleus-home-dock > .palette-dock")),
      tiles: all(".hand-home .nucleus-tile").map((tile) => box(tile)),
      activity: box(find(".hand-home-activity")),
      heading: box(find(".hand-home-sum")),
      dots: box(find(".hand-home-own")),
      search: await search("s", 300),
    };
    return { page, insets, bars, said, typing, writing, home };
  },
  wants: [
    [800, 360],
    [360, 464],
    [800, 156],
  ],
  sized: async (width: number, height: number) => {
    while (innerWidth !== width || innerHeight !== height) await frame();
    const now = inset({ width, height });
    await settle();
    if (!find(".hand-home")) mark()?.click();
    await settle();
    const home = {
      mark: box(find(".nucleus")),
      tiles: all(".hand-home .nucleus-tile").map(box),
      search: await search("s"),
    };
    return { page: { width, height }, insets: now, home, both: await read("both") };
  },
});

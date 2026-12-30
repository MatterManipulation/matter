// A quark's window in the hand with two heavy pages: a list of 40 rows, and a
// conversation of 200 turns, with an end panel beside it.
import { SidebarLayout, useSidebar } from "@matter/ui";
import { memo } from "react";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import type { LayoutProps } from "../../../src/sdk/ui.ts";
import { useNavigate } from "../../../src/sdk/window/everywhere.tsx";
import { AgentConversationView } from "../../../src/ui/conversation/AgentConversationView.tsx";
import type { views } from "../../spans-fixture.tsx";
import { all, box, drawBoard, find, frame } from "../phone-page/drawn.tsx";
import "../../../src/renderer/index.css";

const TURNS = 200;
const entries: AgentEntry[] = Array.from({ length: TURNS }, (_, index) => [
  {
    kind: "message" as const,
    id: `m${index}`,
    at: index,
    from: { kind: "person" as const },
    text: `Question ${index}`,
    delivery: { state: "accepted" as const, turn: `t${index}` },
  },
  {
    kind: "reply" as const,
    id: `r${index}`,
    at: index,
    turn: `t${index}`,
    agent: { id: "a", name: "Agent" },
    text: `Answer ${index}.\n\n- ${"Words enough to wrap on a phone. ".repeat(4)}\n- \`code ${index}\`\n\n${"More of it, said again at some length. ".repeat(6)}`,
  },
]).flat();
const transcript = { entries, name: "Agent", requests: [], onOpenLink() {}, onOpenAttachment() {} };
const composer = {
  conversation: "hand-pages",
  draft: { text: "", chips: [] },
  onDraftChange() {},
  availability: { kind: "ready" as const },
  running: false,
  attachments: { items: [], addFiles() {}, remove() {} },
  async onSend() {},
  async onStop() {},
};
const Conversation = memo(function Conversation() {
  return (
    <AgentConversationView
      label="Conversation"
      allowedActions={false}
      transcript={transcript}
      composer={composer}
    />
  );
});

function Rows({ at }: { at: string | undefined }) {
  const navigate = useNavigate<typeof views>();
  const { picked } = useSidebar();
  return (
    <nav aria-label="Threads">
      {Array.from({ length: 40 }, (_, index) => `row ${index}`).map((id) => (
        <button
          type="button"
          key={id}
          aria-current={id === at ? "page" : undefined}
          style={{ display: "block", width: "100%", height: 64, padding: "0 16px", border: 0 }}
          onClick={() => {
            navigate("item", { id });
            picked();
          }}
        >
          <strong>{id}</strong> <small>A repository, and what it is at</small>
        </button>
      ))}
    </nav>
  );
}
function Layout({ place, children }: LayoutProps<typeof views>) {
  return (
    <SidebarLayout
      sidebar={<Rows at={place.view === "item" ? place.params.id : undefined} />}
      endPanel={<p>Changes</p>}
      endPanelLabel="Changes"
    >
      {children}
    </SidebarLayout>
  );
}
drawBoard(() => <Conversation />, Layout);

const scroller = () => find(".matter-sidebar-inner");
const log = () => find('[role="log"]');
let times: number[] = [];
let watching = false;
Object.assign(window, {
  ready: async () => {
    while (!find('[data-window-id="quark:board"] .matter-sidebar .hand-head')) await frame();
    for (let at = 0; at < 20; at += 1) await frame();
  },
  /** The pages still, and where everything of them is. */
  read: async () => {
    while (find("[data-page-moving]")) await frame();
    for (let at = 0; at < 3; at += 1) await frame();
    const pages = {
      list: find(".matter-sidebar"),
      item: find(".matter-sidebar-main"),
      end: find(".matter-end-panel"),
    };
    const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return {
      shown: Object.entries(pages).flatMap(([name, page]) => (page?.inert ? [] : [name])),
      under: Object.entries(pages).flatMap(([name, page]) =>
        page?.contains(middle) ? [name] : [],
      ),
      skipped: Object.entries(pages).flatMap(([name, page]) =>
        page && getComputedStyle(page).contentVisibility === "hidden" ? [name] : [],
      ),
      styled: all(".matter-page, .matter-page > *, .matter-end-panel").some((each) =>
        each.getAttribute("style"),
      ),
      list: scroller()?.scrollTop,
      log: Math.round(log()?.scrollTop ?? -1),
      turns: all('[role="log"] .conversation-content > *').length,
      left: Math.round(
        (log()?.scrollHeight ?? 0) - (log()?.scrollTop ?? 0) - (log()?.clientHeight ?? 0),
      ),
      focus: document.activeElement?.textContent?.slice(0, 6),
      ring: document.activeElement?.matches(":focus-visible"),
      heads: all(".hand-head").map(box),
      scrolled: all(".hand-head").map((each) => each.hasAttribute("data-scrolled")),
      titles: all(".hand-head-title").map((each) => {
        const { fontSize, fontWeight } = getComputedStyle(each);
        return [each.textContent, fontSize, fontWeight];
      }),
      chevron: box(find(".matter-sidebar-main .hand-head-control")),
      begins: [box(scroller())?.top, box(log())?.top],
    };
  },
  /** The pages as they are this moment, moving. */
  now: () => {
    const item = box(find(".matter-sidebar-main"))?.left ?? 0;
    const list = box(find(".matter-sidebar"));
    return {
      moving: !!find("[data-page-moving]"),
      item: item / innerWidth,
      list: (list?.left ?? 0) / innerWidth,
      cut: (box(find(".matter-page"))?.right ?? 0) / innerWidth,
      dim: Number(getComputedStyle(find(".matter-sidebar") as HTMLElement).opacity),
    };
  },
  /** The item's page with its view over the whole of it (`useFullPage`), and bare. */
  full: async () => {
    const page = find(".matter-sidebar-main") as HTMLElement;
    // A conversation's own box hides the foot any other view has.
    const foot = find(".matter-sidebar-main > .matter-dock-foot") as HTMLElement;
    foot.style.display = "block";
    const look = async () => {
      await new Promise((done) => setTimeout(done, 300));
      const seen = (part: string) => {
        const each = find(`.matter-sidebar-main > ${part}`) as HTMLElement;
        return { ...box(each), shown: getComputedStyle(each).visibility === "visible" };
      };
      return {
        head: seen(".matter-page-head"),
        view: seen(":not(.matter-page-head, .matter-dock-foot)"),
        foot: seen(".matter-dock-foot"),
        room: getComputedStyle(page).getPropertyValue("--matter-head-room"),
      };
    };
    const before = await look();
    page.dataset.full = "";
    const full = await look();
    page.dataset.bare = "";
    const bare = await look();
    delete page.dataset.full;
    delete page.dataset.bare;
    foot.style.display = "";
    return { before, full, bare };
  },
  /** The message box in the focus, as a tap there leaves it. */
  write: () => find(".matter-sidebar-main .conversation-composer-words textarea")?.focus(),
  scrollTo: (list: number, conversation: number) => {
    scroller()?.scrollTo({ top: list });
    log()?.scrollTo({ top: conversation });
  },
  /** Counts each frame's time from here, until `frames` answers them. */
  watch: () => {
    times = [];
    watching = true;
    let last = performance.now();
    const next = () => {
      const now = performance.now();
      times.push(now - last);
      last = now;
      if (watching) requestAnimationFrame(next);
    };
    requestAnimationFrame(next);
  },
  frames: () => {
    watching = false;
    const [, ...counted] = times;
    const sorted = [...counted].sort((a, b) => a - b);
    const at = (share: number) =>
      Math.round((sorted[Math.floor(sorted.length * share)] ?? 0) * 10) / 10;
    return {
      count: counted.length,
      first: Math.round(counted[0] ?? 0),
      median: at(0.5),
      p95: at(0.95),
      most: Math.round(sorted.at(-1) ?? 0),
    };
  },
});

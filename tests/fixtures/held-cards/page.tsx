// Held items in a conversation as Matter's page draws them, with its real
// CSS: a sent message's chips and the message box's, a chip in every state,
// one shown beside, an open card and a waiting open card. The window
// (main.ts) reaches for them with a real pointer and the keyboard; a
// reviewer photographs it.
import { createRoot } from "react-dom/client";
import type { AgentEntry } from "../../../src/sdk/agent-entries.ts";
import type { ToolCard } from "../../../src/sdk/cards.ts";
import { type GluonRef, gluonKey } from "../../../src/sdk/gluons.ts";
import { ChipRow } from "../../../src/ui/conversation/draft-attachments.tsx";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { CardRow } from "../../../src/ui/conversation/ToolRows.tsx";
import { ConversationTranscript } from "../../../src/ui/conversation/Transcript.tsx";
import type { QuarkTools } from "../../../src/ui/conversation/tool-steps.ts";
import { BesideContext } from "../../../src/ui/gluons/beside.ts";
import { GluonRows } from "../../../src/ui/gluons/GluonRows.tsx";
import { type GluonHost, GluonHostContext } from "../../../src/ui/gluons/host.ts";
import { LargeContext } from "../../../src/ui/gluons/large.ts";
import type { GluonShowing } from "../../../src/ui/gluons/showing.ts";
import { Icon } from "../../../src/ui/icons.tsx";
import { Button } from "../../../src/ui/primitives.tsx";
import "../../../src/renderer/index.css";

const svgUrl = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#000" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`)}`;
const CODE_ICON = svgUrl('<polyline points="5 4 2 8 5 12"/><polyline points="11 4 14 8 11 12"/>');
const SCREENS_ICON = svgUrl(
  '<rect x="2" y="2.5" width="12" height="9" rx="1.5"/><line x1="5.5" y1="13.5" x2="10.5" y2="13.5"/>',
);

const CODE_QUARK = { id: "code", installation: "i-code", title: "Code" };
const SCREENS_QUARK = { id: "screens", installation: "i-screens", title: "Screens" };

const held = (id: string, title: string, quark = CODE_QUARK): GluonRef => ({
  quark,
  kind: quark.id === "screens" ? "screen" : "thread-gluon",
  id,
  title,
});
/** Each item by what its owner says of it now. */
const said: Record<string, GluonShowing> = {
  done: { state: "live", title: "Particle masses", status: "particles · Done", needsYou: false },
  quiet: { state: "live", title: "Lattice notes", needsYou: false },
  asks: { state: "live", title: "Matter for Desktop", needsYou: true },
  review: {
    state: "live",
    title: "Onboarding spacing",
    status: "Two changes to keep",
    needsYou: true,
  },
  beside: { state: "live", title: "Chat — Active", status: "Screens", needsYou: false },
  opening: { state: "opening" },
  waiting: { state: "waiting", text: "Code is starting…" },
  failed: {
    state: "failed",
    message: "Code couldn't say",
    guidance: "Try again in a moment.",
  },
  unwatched: { state: "unwatched", message: "Matter couldn't watch it" },
  down: { state: "down", text: "Code stopped" },
  gone: { state: "gone" },
  removed: { state: "removed" },
  off: { state: "off" },
  screenOne: {
    state: "live",
    title: "Matter for Desktop · Chat — Active",
    status: "Version 50",
    needsYou: false,
  },
  screenLong: {
    state: "live",
    title: "Matter for Desktop · Settings and appearance review walkthrough for dark themes",
    status: "Version 50 · Ready to share",
    needsYou: false,
  },
  screenPairA: {
    state: "live",
    title: "Chat — Active",
    status: "Version 50",
    needsYou: false,
  },
  screenPairB: {
    state: "live",
    title: "Onboarding — Welcome",
    status: "Version 12",
    needsYou: false,
  },
  screenWaits: {
    state: "live",
    title: "Onboarding spacing",
    status: "Two changes to keep",
    needsYou: true,
  },
  screenFailed: {
    state: "failed",
    message: "Screens couldn't say",
    guidance: "Try again in a moment.",
  },
  screenOpen: {
    state: "live",
    title: "Matter for Desktop · Chat — Active",
    status: "Version 51",
    needsYou: false,
  },
};
/** The title each was held under, which shows until its owner says one. */
const titles: Record<string, string> = {
  done: "Particle masses",
  quiet: "Lattice notes",
  asks: "Matter for Desktop",
  review: "Onboarding spacing",
  beside: "Chat — Active",
  opening: "Release checklist",
  waiting: "Nightly build",
  failed: "Deploy preview",
  unwatched: "Flaky test",
  down: "Search index",
  gone: "Old onboarding",
  removed: "Old thread",
  off: "Sketches",
  screenOne: "Matter for Desktop · Chat — Active",
  screenLong: "Matter for Desktop · Settings and appearance review walkthrough for dark themes",
  screenPairA: "Chat — Active",
  screenPairB: "Onboarding — Welcome",
  screenWaits: "Onboarding spacing",
  screenFailed: "Deploy preview",
  screenOpen: "Matter for Desktop · Chat — Active",
};
const item = (id: string, quark = CODE_QUARK) => held(id, titles[id] ?? id, quark);
const sent = [item("done"), item("asks"), item("removed")];
const every = Object.keys(said)
  .filter((id) => !id.startsWith("screen"))
  .map((id) => item(id));
const shownBeside = gluonKey(item("beside"));
const pressed = { beside: [] as string[], large: [] as string[], opened: [] as string[] };
Object.assign(window, { pressed });
const host: GluonHost = {
  iconOf: (quark) => (quark.installation === SCREENS_QUARK.installation ? SCREENS_ICON : CODE_ICON),
  onIcons: () => () => {},
  watch(gluon, listener) {
    listener(said[gluon.id] ?? { state: "gone" });
    return () => {};
  },
  search: () => {},
  // An owner's box as Matter's slot draws it: what the owner adds under the name.
  Box: ({ gluon }) => (
    <div className="quark-slot-view">
      <div className="quark-slot-content">
        <p>What {gluon.title} shows, drawn by its owner.</p>
        <p>A second line, so the box has some height.</p>
      </div>
    </div>
  ),
  open: (gluon) => void pressed.opened.push(gluon.id),
  turnOn: async () => {},
  retry: async () => {},
};
const quarkTools: QuarkTools = (name) =>
  name === "matter_screens_show"
    ? {
        title: "Show a design",
        quark: SCREENS_QUARK.title,
        installation: SCREENS_QUARK.installation,
        icon: SCREENS_ICON,
      }
    : undefined;
/** A call's card row, its card's way out at the row's end, as Matter's page draws it. */
const conversation = {
  quarks: {
    tool: quarkTools,
    icon: () => undefined,
    senderIcon: () => undefined,
  },
  card: () => <p>The card</p>,
  cardOpener: () => (
    <Button
      size="xs"
      className="conversation-tool-open"
      aria-label="Open in Terminal"
      icon={<Icon name="ownWindow" />}
    />
  ),
} as unknown as ConversationHost;
const claude = { id: "claude", name: "Claude" };
const stepEntries: AgentEntry[] = [
  {
    kind: "message",
    id: "u1",
    at: 1,
    from: { kind: "person" },
    text: "Show me the earlier designs.",
    delivery: { state: "accepted", turn: "t1" },
  },
  {
    kind: "tool",
    id: "s-one",
    at: 2,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Shown v50",
    gluons: [item("screenOne", SCREENS_QUARK)],
  },
  {
    kind: "tool",
    id: "s-long",
    at: 3,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Shown walkthrough",
    gluons: [item("screenLong", SCREENS_QUARK)],
  },
  {
    kind: "tool",
    id: "s-two",
    at: 4,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Shown pair",
    gluons: [item("screenPairA", SCREENS_QUARK), item("screenPairB", SCREENS_QUARK)],
  },
  {
    kind: "tool",
    id: "s-waits",
    at: 5,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Waiting on review",
    gluons: [item("screenWaits", SCREENS_QUARK)],
  },
  {
    kind: "tool",
    id: "s-failed",
    at: 6,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Failed to describe",
    gluons: [item("screenFailed", SCREENS_QUARK)],
  },
  {
    kind: "tool",
    id: "s-other",
    at: 7,
    turn: "t1",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Referenced Code thread",
    gluons: [item("done", CODE_QUARK)],
  },
  {
    kind: "reply",
    id: "r1",
    at: 8,
    turn: "t1",
    text: "Those are the earlier screens.",
    agent: claude,
  },
  { kind: "turn", id: "t1", at: 9, outcome: "completed" },
  {
    kind: "message",
    id: "u2",
    at: 10,
    from: { kind: "person" },
    text: "Show the latest version.",
    delivery: { state: "accepted", turn: "t2" },
  },
  { kind: "reply", id: "r2", at: 11, turn: "t2", text: "Here is version 51.", agent: claude },
  {
    kind: "tool",
    id: "s-latest",
    at: 12,
    turn: "t2",
    title: "Show a design",
    status: "completed",
    mcp: { server: "matter", tool: "matter_screens_show" },
    output: "Shown v51",
    gluons: [item("screenOpen", SCREENS_QUARK)],
  },
  { kind: "turn", id: "t2", at: 13, outcome: "completed" },
] as AgentEntry[];
const card: ToolCard = {
  quark: { id: "terminal", title: "Terminal" },
  view: "propose",
  revision: "r1",
  caller: { kind: "matter-agent", address: "matter" } as ToolCard["caller"],
  call: "call-propose",
};
const row = (dir: "ltr" | "rtl") => (
  <div className="matter-conversation" dir={dir} data-row={dir} style={{ width: 320 }}>
    <CardRow
      row={{
        kind: "card",
        id: `c-${dir}`,
        at: 1,
        turn: null,
        owner: { id: "terminal", title: "Terminal" },
        tool: "propose_a_command_in_the_particles_terminal_for_the_person_to_run",
        card,
      }}
    />
  </div>
);
const boxed = item("quiet");
const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
const sceneOnly = new URLSearchParams(window.location.search).get("scene");
createRoot(root).render(
  <GluonHostContext.Provider value={host}>
    <BesideContext.Provider
      value={{ shown: shownBeside, open: (gluon) => void pressed.beside.push(gluon.id) }}
    >
      <LargeContext.Provider
        value={{ shown: undefined, open: (gluon) => void pressed.large.push(gluon.id) }}
      >
        <ConversationHostContext.Provider value={conversation}>
          {sceneOnly === "steps" ? (
            <div className="matter-conversation" data-step-scenes="" style={{ padding: 16 }}>
              <ConversationTranscript
                entries={stepEntries}
                requests={[]}
                name="Claude"
                owner={{ kind: "matter" }}
                onOpenLink={() => {}}
                onOpenAttachment={() => {}}
              />
            </div>
          ) : (
            <div className="matter-conversation" style={{ width: 700, padding: 40 }}>
              <button type="button">Before the items</button>
              {/* Room for all three on one line, and too little for two. */}
              <div className="conversation-user-held" style={{ width: "max-content" }}>
                <GluonRows gluons={sent} label="Sent" />
              </div>
              <div className="conversation-user-held" style={{ width: 260, marginTop: 16 }}>
                <GluonRows gluons={sent} label="Sent, narrow" />
              </div>
              <div className="conversation-held" style={{ marginTop: 32 }}>
                <GluonRows gluons={every} label="States" />
              </div>
              <div className="conversation-held" style={{ marginTop: 32 }}>
                <GluonRows gluons={[item("done"), item("quiet")]} label="Open" previews />
              </div>
              <div className="conversation-held" style={{ marginTop: 32 }}>
                <GluonRows gluons={[item("review")]} label="Waiting" previews />
              </div>
              <div style={{ marginTop: 32 }}>
                <ChipRow
                  chips={[{ kind: "gluon", id: gluonKey(boxed) }]}
                  files={[]}
                  gluons={[boxed]}
                  onRemove={() => {}}
                />
              </div>
              {row("ltr")}
              {row("rtl")}
              <div data-step-scenes="" style={{ marginTop: 32 }}>
                <ConversationTranscript
                  entries={stepEntries}
                  requests={[]}
                  name="Claude"
                  owner={{ kind: "matter" }}
                  onOpenLink={() => {}}
                  onOpenAttachment={() => {}}
                />
              </div>
            </div>
          )}
        </ConversationHostContext.Provider>
      </LargeContext.Provider>
    </BesideContext.Provider>
  </GluonHostContext.Provider>,
);

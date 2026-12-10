// Held items in a conversation as Matter's page draws them, with its real
// CSS: a sent message's chips and the message box's, a chip in every state,
// one shown beside, an open card and a waiting open card. The window
// (main.ts) reaches for them with a real pointer and the keyboard; a
// reviewer photographs it.
import { createRoot } from "react-dom/client";
import type { ToolCard } from "../../../src/sdk/cards.ts";
import { type GluonRef, gluonKey } from "../../../src/sdk/gluons.ts";
import { ChipRow } from "../../../src/ui/conversation/draft-attachments.tsx";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { CardRow } from "../../../src/ui/conversation/ToolRows.tsx";
import { BesideContext } from "../../../src/ui/gluons/beside.ts";
import { GluonRows } from "../../../src/ui/gluons/GluonRows.tsx";
import { type GluonHost, GluonHostContext } from "../../../src/ui/gluons/host.ts";
import { LargeContext } from "../../../src/ui/gluons/large.ts";
import type { GluonShowing } from "../../../src/ui/gluons/showing.ts";
import { Icon } from "../../../src/ui/icons.tsx";
import { Button } from "../../../src/ui/primitives.tsx";
import "../../../src/renderer/index.css";

const held = (id: string, title: string): GluonRef => ({
  quark: { id: "code", installation: "i-code", title: "Code" },
  kind: "thread-gluon",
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
};
const item = (id: string) => held(id, titles[id] ?? id);
const sent = [item("done"), item("asks"), item("removed")];
const every = Object.keys(said).map(item);
const shownBeside = gluonKey(item("beside"));
const pressed = { beside: [] as string[], large: [] as string[], opened: [] as string[] };
Object.assign(window, { pressed });
const host: GluonHost = {
  iconOf: () => "",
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
/** A call's card row, its card's way out at the row's end, as Matter's page draws it. */
const conversation = {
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
createRoot(root).render(
  <GluonHostContext.Provider value={host}>
    <BesideContext.Provider
      value={{ shown: shownBeside, open: (gluon) => void pressed.beside.push(gluon.id) }}
    >
      <LargeContext.Provider
        value={{ shown: undefined, open: (gluon) => void pressed.large.push(gluon.id) }}
      >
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
          <ConversationHostContext.Provider value={conversation}>
            {row("ltr")}
            {row("rtl")}
          </ConversationHostContext.Provider>
        </div>
      </LargeContext.Provider>
    </BesideContext.Provider>
  </GluonHostContext.Provider>,
);

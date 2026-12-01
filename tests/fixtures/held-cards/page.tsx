// A sent message's held items and a reply's, as Matter's page draws them,
// with its real CSS: the window (main.ts) reaches for them with a real
// pointer and the keyboard.
import { createRoot } from "react-dom/client";
import type { ToolCard } from "../../../src/sdk/cards.ts";
import type { GluonRef } from "../../../src/sdk/gluons.ts";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { CardRow } from "../../../src/ui/conversation/ToolRows.tsx";
import { BesideContext } from "../../../src/ui/gluons/beside.ts";
import { GluonRows } from "../../../src/ui/gluons/GluonRows.tsx";
import { type GluonHost, GluonHostContext } from "../../../src/ui/gluons/host.ts";
import { Icon } from "../../../src/ui/icons.tsx";
import { Button } from "../../../src/ui/primitives.tsx";
import "../../../src/renderer/index.css";

const held = (id: string, title: string): GluonRef => ({
  quark: { id: "code", installation: "i-code", title: "Code" },
  kind: "thread-gluon",
  id,
  title,
});
const items = [
  held("t1", "Particle masses"),
  held("t2", "Lattice notes"),
  held("t3", "Old thread"),
];
const statuses: Record<string, string> = { t1: "particles · Done" };
const pressed = { beside: [] as string[], opened: [] as string[] };
Object.assign(window, { pressed });
const host: GluonHost = {
  iconOf: () => "",
  onIcons: () => () => {},
  watch(gluon, listener) {
    // An item whose quark is gone: its card says why and offers no way in.
    if (gluon.id === "t3") {
      listener({ state: "removed" });
      return () => {};
    }
    const status = statuses[gluon.id];
    listener({ state: "live", title: gluon.title, ...(status ? { status } : {}), needsYou: false });
    return () => {};
  },
  search: () => {},
  Box: () => null,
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
const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
createRoot(root).render(
  <GluonHostContext.Provider value={host}>
    <BesideContext.Provider
      value={{ shown: undefined, open: (gluon) => void pressed.beside.push(gluon.id) }}
    >
      <div className="matter-conversation" style={{ width: 700, padding: 40 }}>
        <button type="button">Before the items</button>
        <div className="conversation-user-held">
          <GluonRows gluons={items} label="Sent" />
        </div>
        <div className="conversation-held" style={{ marginTop: 40 }}>
          <GluonRows gluons={[items[0] as GluonRef]} label="Reply" />
        </div>
        <ConversationHostContext.Provider value={conversation}>
          {row("ltr")}
          {row("rtl")}
        </ConversationHostContext.Provider>
      </div>
    </BesideContext.Provider>
  </GluonHostContext.Provider>,
);

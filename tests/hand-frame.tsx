import { ComputerAwayContext, WindowFrameContext } from "@matter/ui/host";
import { type ReactNode, useState } from "react";
import type { Connection } from "../src/renderer/connections.ts";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { DockSide } from "../src/ui/dock-foot.tsx";
import type { WindowFrame } from "../src/ui/frame.tsx";

const quiet = {
  collapsed: false,
  width: undefined,
  resize: () => {},
  present: () => () => {},
};
/** A window of a phone, in the hand or narrow under a mouse, its dock at its foot. */
export function HandFrame({ hand, children }: { hand: boolean; children: ReactNode }) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    compact: true,
    hand,
    command: () => () => {},
    sidebar: quiet,
    endPanel: quiet,
    showActions: () => () => {},
    dialogs: body && layer ? { body, layer } : null,
    showAsk: () => () => {},
  };
  return (
    <WindowFrameContext.Provider value={frame}>
      <div ref={setBody}>
        <DockSide compact>{children}</DockSide>
      </div>
      <div ref={setLayer} />
    </WindowFrameContext.Provider>
  );
}

/** What a computer's parts are drawn in: its connection, whether it is away, and its conversation's host. */
export const handScope = (connection: Connection, part: ReactNode) => (
  <ConnectionContext.Provider value={connection}>
    <ComputerAwayContext value={connection.state.kind === "away"}>
      <ConversationHostContext.Provider
        value={
          {
            connection: {
              agent: connection.agent,
              base: connection.base,
              confirmations: undefined,
            },
          } as ConversationHost
        }
      >
        {part}
      </ConversationHostContext.Provider>
    </ComputerAwayContext>
  </ConnectionContext.Provider>
);

import { useAtomValue } from "@effect/atom-react/Hooks";
import { ListState, useInHand } from "@matter/ui";
import type { ReactNode } from "react";
import { AwayWindow, NoComputerWindow } from "./AwayWindow.tsx";
import { type Connection, connectionOf } from "./connections.ts";
import { MarketplaceWindow } from "./MarketplaceWindow.tsx";
import { OnTheComputer } from "./on-the-computer.tsx";
import { connectionsAtom } from "./shell/registry.tsx";
import { settingsComputerAtom } from "./shell/settings.ts";

/**
 * The Marketplace on a page with no computer of its own. In the hand it is
 * the one of the computer Settings is at (`settingsComputerAtom`), to look
 * through: installing is that computer's own window's, and each quark's page
 * says so. Anywhere else it says only where the Marketplace opens.
 */
export function MarketplaceAway({
  scope,
  onOpen,
  onAsk,
  openExternal,
}: {
  /** What a computer's parts are drawn in: its connection reaches them. */
  scope(connection: Connection, part: ReactNode): ReactNode;
  /** Opens a quark installed on `computer`. */
  onOpen(quark: string, computer: string): void;
  /** Opens Matter's conversation on `computer`, `draft` in its box. */
  onAsk(computer: string, draft: string): void;
  openExternal(url: string): void;
}) {
  const hand = useInHand();
  const on = useAtomValue(settingsComputerAtom);
  const held = useAtomValue(connectionsAtom);
  if (!hand)
    return (
      <ListState>
        <OnTheComputer act="Open the Marketplace" />
      </ListState>
    );
  if (on === null) return <NoComputerWindow />;
  const connection = connectionOf(held, on);
  if (!connection) return <AwayWindow computer={on} />;
  return scope(
    connection,
    <MarketplaceWindow
      key={on}
      marketplaces={connection.matter.marketplaces}
      quarks={connection.matter.quarks}
      platform={connection.matter.machine}
      looking
      onOpen={(quark) => onOpen(quark, on)}
      onAsk={(draft) => onAsk(on, draft)}
      openExternal={openExternal}
    />,
  );
}

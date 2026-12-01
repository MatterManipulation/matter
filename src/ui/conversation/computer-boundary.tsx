import { createContext, type ReactNode } from "react";
import { OpensFile } from "./host.ts";
import type { PendingAsk } from "./RequestCards.tsx";

/** What waits for the person anywhere in a tree, as its own conversation
 * holds it: every view of the tree, a helper's own included, shows it over
 * its box, so the mark's card is left for conversations not on screen. None
 * above a tree's first conversation, whose view holds it for those inside. */
export const TreeAsks = createContext<readonly PendingAsk[] | null>(null);

/**
 * A conversation of another computer's, drawn inside one of this computer's
 * (a helper started there, in its parent's column): what this computer's
 * conversation holds for those drawn inside it stops here. Its tree's asks
 * are that computer's tree's, which its first conversation there holds for
 * itself and the helpers inside it, so a card waiting here never shows or is
 * answered there; and a path in its answers opens by that computer's own
 * rule, never through the file opening of the quark whose window draws it
 * here. What the computer's own scope says (its host, its away line) comes
 * from `ConversationHost.onComputer`.
 */
export function ComputerBoundary({ children }: { children: ReactNode }) {
  return (
    <TreeAsks.Provider value={null}>
      <OpensFile.Provider value={undefined}>{children}</OpensFile.Provider>
    </TreeAsks.Provider>
  );
}

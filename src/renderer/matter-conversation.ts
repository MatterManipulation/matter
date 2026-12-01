import { type Connection, type Connections, connectionOf } from "./connections.ts";
import type { WindowArea } from "./window-area.ts";

/** Where Matter's own conversation window is: on a connected computer, on
 * one chosen for it that isn't connected now, or nowhere. */
export type MatterShown =
  | { readonly kind: "on"; readonly connection: Connection }
  | { readonly kind: "away"; readonly computer: string }
  | { readonly kind: "nowhere" };

/**
 * The computer whose Matter conversation the window shows: the one chosen
 * for it (`WindowArea.computers.conversation`), as chosen, waiting in its
 * place while it isn't connected, and away or live alike; with none chosen,
 * the page's own, else the first it holds, the page holding them in the
 * device's roster's order (`reachersAtom`), which doesn't move as they come
 * and go, and which the page then keeps for it (`useComputerParts`).
 */
export function matterShownOn(area: WindowArea, held: Connections): MatterShown {
  const chosen = area.computers.conversation;
  if (chosen !== undefined) {
    const connection = connectionOf(held, chosen);
    return connection ? { kind: "on", connection } : { kind: "away", computer: chosen };
  }
  const first = held.here ?? held.all[0];
  return first ? { kind: "on", connection: first } : { kind: "nowhere" };
}

/** The computer Matter's conversation opens on when asked with none: the
 * page's own while the conversation isn't open; while it is open, or on a
 * page with no computer of its own, the one it already shows. */
export function matterOpensOn(area: WindowArea, held: Connections): string | undefined {
  if (!area.open.includes("conversation") && held.here) return held.here.computer.id;
  const shown = matterShownOn(area, held);
  return shown.kind === "on"
    ? shown.connection.computer.id
    : shown.kind === "away"
      ? shown.computer
      : undefined;
}

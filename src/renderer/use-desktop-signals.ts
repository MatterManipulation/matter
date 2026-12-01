import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import type { AddAskSaid } from "../contract/computers.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { savedNotice } from "./FileSheet.tsx";
import { addAskedAtom } from "./shell/computers.ts";
import { askedLinkAtom } from "./shell/devices.ts";
import { type OpensOn, settingsTargetAtom } from "./shell/settings.ts";
import { playSound } from "./sounds.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useWindowArea } from "./use-window-area.ts";

/**
 * What the page's own computer's desktop tells it, as it says it: where a
 * saved copy went, a sound to play, a device paired, and an agent's ask to
 * pair a device or add a computer, which Settings → Connections shows.
 */
export function useDesktopSignals({
  registry,
  own,
  workspaceShows,
  windows: { open, minimized },
  opens: { showSettings },
  atHere,
}: {
  registry: AtomRegistry.AtomRegistry;
  /** The page's own computer's bridge, if it has one. */
  own: DesktopBridge | undefined;
  /** Whether the first open is over and the windows show. */
  workspaceShows: boolean;
  windows: ReturnType<typeof useWindowArea>;
  opens: ReturnType<typeof usePersonOpens>;
  atHere: OpensOn;
}): void {
  // Where a copy Matter's window saved went, as the shell says it.
  useEffect(() => own?.onSaved((saved) => savedNotice(saved, own.showInFolder)), [own]);
  // Matter's sounds, as main says to play them: only while Matter isn't in front.
  useEffect(() => own?.onSound(playSound), [own]);
  // Every page is told when a device pairs: the trace if it wasn't the person.
  // Settings → Connections on screen shows its new row already.
  const settingsAt = useAtomValue(settingsTargetAtom);
  const devicesOnScreen =
    "page" in settingsAt &&
    settingsAt.page === "connections" &&
    workspaceShows &&
    open.includes("settings") &&
    !minimized.includes("settings");
  const devicePaired = useEffectEvent((name: string) => {
    if (!devicesOnScreen) toast(`A device paired: ${name}`);
  });
  useEffect(() => own?.devices.onPaired(devicePaired), [own]);
  // Matter's agent asked the person to pair a device: Settings opens, or
  // goes, to Connections, which shows the link's sheet while Settings is at
  // this computer, which made it.
  const pairAsked = useEffectEvent((link: string) => {
    if (!own) return;
    registry.set(askedLinkAtom(own.computer.id), { link, asked: Date.now() });
    showSettings({ target: { page: "connections" }, on: atHere });
  });
  useEffect(() => own?.devices.onPairAsked(pairAsked), [own]);
  // An agent asked the person to add a computer: Settings opens, or goes,
  // to Connections, which shows Add a computer for that ask. Under the
  // first-open screens there is nowhere to show it yet, and the ask is told so.
  const setAddAsked = useAtomSet(addAskedAtom);
  const addAsked = useEffectEvent((said: AddAskSaid) => {
    if ("ended" in said)
      return setAddAsked((held) => (held?.ask === said.ended ? { ...held, live: false } : held));
    if (!workspaceShows)
      return void own?.computers.addDeclined(said.ask, "away").catch((cause: unknown) => {
        console.error(
          "Matter couldn't tell its server the window can't show Add a computer:",
          cause,
        );
      });
    setAddAsked({ ask: said.ask, live: true });
    showSettings({ target: { page: "connections" }, on: atHere });
  });
  useEffect(() => own?.computers.onAddAsked(addAsked), [own]);
}

import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useEffect } from "react";
import { toast } from "sonner";
import type { Device } from "./bridges.ts";
import { useComputerHubs } from "./ComputerScope.tsx";
import type { Connections } from "./connections.ts";
import { adoptedLookAtom, agentLooksAtom } from "./shell/appearance.ts";
import { ownNameAtom, reachersAtom } from "./shell/computers.ts";
import { keepingQuarksAtom } from "./shell/keep-quarks.ts";
import { pageRefreshAtom } from "./shell/page-refresh.ts";
import { waitingBackAtom } from "./shell/waiting-back.ts";

/**
 * What Matter's page keeps going for its life and says once as it opens:
 * each held computer's gluon hubs, the shell's atoms that hold its
 * connections, its look and its name, and the toasts for what didn't come
 * back. Its effects keep the order they had in `MatterWorkspace`.
 */
export function usePageLife({
  registry,
  held,
  device,
  closedAsFailing,
}: {
  registry: AtomRegistry.AtomRegistry;
  held: Connections;
  device: Device;
  /** The kept windows the page started with closed, as they failed twice in a row. */
  closedAsFailing: readonly string[];
}): void {
  useComputerHubs(held.all);
  // A connection to each computer on the device's roster: Matter's window's
  // and a phone's; a browser a computer serves reaches only that computer.
  useEffect(() => registry.mount(reachersAtom), [registry]);
  // On a phone, a computer that updated under the page: its app looks for the newer page.
  useEffect(() => registry.mount(pageRefreshAtom), [registry]);
  // What the device keeps of each computer's quarks, so its frame draws at
  // once the next time the page opens.
  useEffect(() => registry.mount(keepingQuarksAtom), [registry]);
  // A computer removed or ending this device's way in gives back what waited for it.
  useEffect(() => registry.mount(waitingBackAtom), [registry]);
  // A device that keeps its own look copies its first computer's, once.
  useEffect(() => registry.mount(adoptedLookAtom), [registry]);
  // A look an agent chose is said, with its Undo.
  useEffect(() => registry.mount(agentLooksAtom), [registry]);
  // A kept window closed as it failed twice in a row is said once, as the page opens.
  useEffect(() => {
    for (const name of closedAsFailing)
      toast.error(`${name} stopped working twice, so it starts closed.`, {
        id: `closed-as-failing-${name}`,
        description: "Open it again when you want it.",
      });
  }, [closedAsFailing]);
  // What the device's storage can't keep is said once, as the page opens.
  useEffect(() => {
    if (device.unkept)
      toast.error(device.unkept.message, {
        id: "page-unkept",
        ...(device.unkept.guidance ? { description: device.unkept.guidance } : {}),
      });
  }, [device]);
  // Every page names its own computer as it is renamed, a device's too.
  useEffect(() => registry.mount(ownNameAtom), [registry]);
}

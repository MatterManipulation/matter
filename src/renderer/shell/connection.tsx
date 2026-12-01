import { useAtomValue } from "@effect/atom-react/Hooks";
import { createContext, useContext } from "react";
import type { Device } from "../bridges.ts";
import type { Connection } from "../connections.ts";
import { connectionsAtom, deviceAtom } from "./registry.tsx";

/** The connection the parts under it are drawn for (`ComputerScope`): their
 * computer's facts and acts go through it. */
export const ConnectionContext = createContext<Connection | null>(null);

/** The connection a part is drawn for: its scope's, else the page's own
 * computer's; none on a page with no computer of its own outside any
 * computer's scope. */
export function useConnection(): Connection | null {
  const scoped = useContext(ConnectionContext);
  const { here } = useAtomValue(connectionsAtom);
  return scoped ?? here;
}

/** The ID no computer has: each computer's atom of it reads as one the page
 * holds no connection to. */
export const NOWHERE = "";

/** The ID of the computer a part is drawn for (`useConnection`), `NOWHERE` with none. */
export const useComputerId = (): string => useConnection()?.computer.id ?? NOWHERE;

/**
 * Whether the part is drawn for the computer the page's device is the app
 * window of (`Device.inApp` and that computer's connection is `here`): only
 * there do its own desktop's acts work, as applying an update or choosing a
 * folder. A browser on another device isn't, nor is another
 * computer's window in the app, nor a page with no computer of its own: a
 * control that acts only on its computer says so there in its place.
 */
export function useOnTheComputer(): boolean {
  const connection = useConnection();
  const { here } = useAtomValue(connectionsAtom);
  return onTheComputer(useAtomValue(deviceAtom), connection, here);
}

/** `useOnTheComputer`'s rule, for `connection` on a page whose own
 * computer's connection is `here`: what a card or gluon drawn for that
 * computer answers as `useHere` too. */
export const onTheComputer = (
  device: Pick<Device, "inApp"> | undefined,
  connection: Connection | null,
  here: Connection | null,
): boolean => Boolean(device?.inApp) && connection !== null && connection === here;

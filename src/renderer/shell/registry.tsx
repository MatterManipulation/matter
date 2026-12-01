import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ReactNode, useState } from "react";
import type { AgentBridge } from "../../agent/bridge.ts";
import type { DesktopBridge } from "../../sdk/desktop.ts";
import { type Device, deviceOf } from "../bridges.ts";
import {
  type Connection,
  type Connections,
  connectionOf,
  connections,
  NO_CONNECTIONS,
  ownConnection,
} from "../connections.ts";
import { brokenAtom } from "./main.ts";

/** The device the page shows on (`Device`), set as its registry is made:
 * what only it has, never a computer's fact. A page (or a test) with
 * another device holds its own. */
export const deviceAtom = Atom.keepAlive(Atom.make<Device | undefined>(undefined));

/** Every computer's connection the page holds (`Connections`): what draws
 * or acts for a computer's quark, card, agent or setting reaches that
 * computer through it. */
export const connectionsAtom = Atom.keepAlive(Atom.make<Connections>(NO_CONNECTIONS));

/** The connection of one computer, the same object until that computer's changes. */
export const connectionAtom = Atom.family((computer: string) =>
  Atom.map(connectionsAtom, (held) => connectionOf(held, computer)),
);

/** The bridges of one computer's connection, live or away: the same objects
 * until a new connection replaces them. A computer's facts are heard over
 * these, not the connection, so a connection that goes away leaves each as
 * it last said, and one that comes back is heard anew. */
export const matterBridgeAtom = Atom.family((computer: string) =>
  Atom.map(connectionAtom(computer), (connection) => connection?.matter),
);
export const agentBridgeAtom = Atom.family((computer: string) =>
  Atom.map(connectionAtom(computer), (connection) => connection?.agent),
);

/** `computer`'s Matter, while the page holds a connection to it, live or away. */
export const matterOn = (get: Atom.AtomContext, computer: string): DesktopBridge | undefined =>
  get(matterBridgeAtom(computer));

/** The app's own computer's Matter, on a page that has one (`Connections.here`):
 * for what only it does, such as dictation. */
export const hereOf = (get: Atom.AtomContext): Connection | null => get(connectionsAtom).here;

const NOTHING: readonly (readonly [Atom.Atom<unknown>, unknown])[] = [];

export function deviceOfPage(get: <A>(atom: Atom.Atom<A>) => A): Device {
  const device = get(deviceAtom);
  if (!device) throw new Error("Matter's shell reads its device only inside <ShellAtoms>");
  return device;
}

/** What a page is drawn for: a computer's own page (its window, or a
 * browser it serves), whose device comes over its bridge, with the other
 * computers it reaches; or a device with no computer of its own. */
export type PageOf =
  | {
      readonly bridge: DesktopBridge;
      /** Its agents; absent in a test of something else. */
      readonly agent?: AgentBridge | undefined;
      readonly elsewhere?: readonly Connection[];
    }
  | { readonly device: Device; readonly held?: Connections };

/** A page's device and the connections it starts with. */
export const pageStart = (page: PageOf): { device: Device; held: Connections } =>
  "device" in page
    ? { device: page.device, held: page.held ?? NO_CONNECTIONS }
    : {
        device: deviceOf(page.bridge, page.agent),
        held: connections(ownConnection(page.bridge, page.agent), page.elsewhere),
      };

/** What a computer's own page's registry starts with: its device, its own
 * computer's connection (`here`) and `elsewhere`. */
export const shellValues = (
  bridge: DesktopBridge,
  agent?: AgentBridge,
  elsewhere: readonly Connection[] = [],
): (readonly [Atom.Atom<unknown>, unknown])[] =>
  startValues(pageStart({ bridge, agent, elsewhere }));

const startValues = ({ device, held }: { device: Device; held: Connections }) => [
  [deviceAtom, device] as const,
  [connectionsAtom, held] as const,
];

/**
 * The shell's one registry, which every fact main pushes lives in: each fact
 * is one atom, heard over one subscription for as long as the page is, and
 * read by whoever needs it. Quark windows draw under registries of their own
 * (`bound`, `src/sdk/window/atoms.ts`), one per run.
 */
export function ShellAtoms({
  starting = NOTHING,
  children,
  ...page
}: PageOf & {
  /** What the page read before it drew, each for the atom that holds it. */
  starting?: Iterable<readonly [Atom.Atom<unknown>, unknown]>;
  children: ReactNode;
}) {
  // One registry for the page's life: a page's device never changes.
  const [registry] = useState(() =>
    AtomRegistry.make({ initialValues: [...startValues(pageStart(page)), ...starting] }),
  );
  return (
    <RegistryContext.Provider value={registry}>
      <Unbroken>{children}</Unbroken>
    </RegistryContext.Provider>
  );
}

/** The page while none of its streams has failed. One that has is a bug, and
 * is thrown here, in place of the page, to the boundary over it. */
function Unbroken({ children }: { children: ReactNode }) {
  const broken = useAtomValue(brokenAtom);
  if (broken) throw Cause.squash(broken);
  return children;
}

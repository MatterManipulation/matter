import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  ComputerAwayContext,
  type ComputerLog,
  ComputerLogContext,
  type ConversationHost,
  ConversationHostContext,
  GluonHostContext,
  WebPagesContext,
  type WindowFrame,
  WindowFrameContext,
  type WindowLocation,
} from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type { QuarkClient } from "../sdk/contracts.ts";
import { problemOf } from "../sdk/errors.ts";
import { anyAllowed, quarkActions } from "./AllowedActions.tsx";
import type { Device } from "./bridges.ts";
import type { Connection } from "./connections.ts";
import { useConversationHost } from "./conversation-host.tsx";
import { wentWrongOn } from "./failed-there.ts";
import { useGluonHost } from "./gluon-host.tsx";
import { LogSheet } from "./LogSheet.tsx";
import { webPagesNowhere } from "./on-the-computer.tsx";
import { PageGluons } from "./page-gluons.ts";
import type { Runtime } from "./quark-runtime.tsx";
import { SeenLeases, SeenOn } from "./SeenQuarks.tsx";
import { ConnectionContext, onTheComputer } from "./shell/connection.tsx";
import { computerStateAtom, quarksOfAtom } from "./shell/matter-state.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import { callQuarkTool, type SlotPlace, SlotPlaceContext } from "./ViewSlot.tsx";

/** What all one computer's windows share, for as long as its connection lasts. */
interface ComputerHub {
  /** The gluons drawn of its quarks, which its Matter watches as one set. */
  readonly gluons: PageGluons;
  /** Its quarks on screen, which it is told as one set. */
  readonly seen: SeenLeases;
}
/** By the connection's bridge, which outlives a rename of its computer. */
const hubs = new WeakMap<Connection["matter"], ComputerHub>();

/** The hub of `connection`: one for it, however many of its windows show. */
const hubOf = (connection: Connection): ComputerHub => {
  const known = hubs.get(connection.matter);
  if (known) return known;
  const made = {
    gluons: new PageGluons(connection.matter.gluons),
    seen: new SeenLeases((ids) => connection.matter.seen(ids)),
  };
  hubs.set(connection.matter, made);
  return made;
};

/** `connection`'s computer's count of its quarks on screen, which every one
 * of its windows holds a lease in. */
export const leasesOf = (connection: Connection): SeenLeases => hubOf(connection).seen;

/** Keeps the hub of each computer the page holds live: its gluons' changes
 * heard and the page's showing followed, for as long as it is held. */
export function useComputerHubs(held: readonly Connection[]) {
  // The same bridges, the same hubs: a computer renamed keeps its gluons watched.
  const last = useRef<readonly Connection[]>(held);
  if (
    last.current.length !== held.length ||
    last.current.some((each, at) => each.matter !== held[at]?.matter)
  )
    last.current = held;
  const bridges = last.current;
  useEffect(() => {
    const stops = bridges.map((connection) => {
      const { gluons, seen } = hubOf(connection);
      const unheard = gluons.connect();
      const unwatched = seen.watch();
      return () => {
        unheard();
        unwatched();
      };
    });
    return () => {
      for (const stop of stops) stop();
    };
  }, [bridges]);
}

/**
 * What everything drawn for one computer reaches that computer through: the
 * connection its parts read their computer's facts from (`useConnection`),
 * its conversations' host, the cards and gluons drawn in them, and the quarks
 * it tells it the person sees, all on `connection`. Each window, Matter's own
 * and a quark's, is drawn in its own computer's; another computer's than the
 * app's own (`here`) says its web surfaces show there.
 */
export function ComputerScope({
  device,
  connection,
  here,
  runtimes,
  client,
  open,
  onComputer,
  children,
}: {
  device: Device;
  connection: Connection;
  here: boolean;
  runtimes: Readonly<Record<string, Runtime>>;
  client(installation: string): QuarkClient;
  /** Takes the person to a quark's window on this computer, at `at` when given. */
  open(quark: string, computer: string, at?: WindowLocation): void;
  /** Draws a part for another computer in that computer's scope (`ConversationHost.onComputer`). */
  onComputer?: ConversationHost["onComputer"];
  children: ReactNode;
}) {
  const computer = connection.computer.id;
  const there = connection.matter;
  const quarks = useAtomValue(quarksOfAtom(computer));
  const state = useAtomValue(computerStateAtom(computer));
  const allowed = useMemo(
    () =>
      AsyncResult.isSuccess(state)
        ? anyAllowed(quarkActions(state.value.quarks, state.value.permissions.installations))
        : false,
    [state],
  );
  const own = useConversationHost({ device, connection, here, allowed });
  // Its conversations open what lives on another computer in that one's scope.
  const host = useMemo(() => (onComputer ? { ...own, onComputer } : own), [own, onComputer]);
  // What all this computer's windows share: one set of its gluons it watches
  // for this page, and one count of its quarks on screen (`useComputerHubs`).
  const { gluons, seen } = hubOf(connection);
  // Turns a quark on, as Settings → Quarks does, from where it says it is off.
  const turnOn = useCallback(
    async (quark: string) => {
      const result = await there.quarks
        .setEnabled(quark, true)
        .catch((cause: unknown) => ({ ok: false as const, problem: problemOf(cause) }));
      if (!result.ok) toast.error(result.problem.message);
    },
    [there],
  );
  // A call's card in a conversation, and a gluon wherever it is held, draws
  // with its quark on this computer as loaded now.
  const atIt = onTheComputer(device, connection, useAtomValue(connectionsAtom).here);
  const place = useMemo<SlotPlace>(
    () => ({
      quarks,
      runtimes,
      computer: connection.computer,
      here: atIt,
      client,
      open: (quark, at, on) => open(quark, on ?? computer, at),
      turnOn,
      callTool: (quark, run, name, input = {}, signal) =>
        callQuarkTool(there, quark, run, name, input, signal),
    }),
    [quarks, runtimes, connection.computer, atIt, client, open, computer, turnOn, there],
  );
  const gluonHost = useGluonHost({ bridge: there, gluons, quarks, place });
  // Where the person isn't at this computer, a failure nobody declared names
  // it, and its notice shows the end of Matter's log there.
  /** The log shown: a quark's own, by its ID, or Matter's (null). */
  const [logShown, setLogShown] = useState<{ quark: string | null }>();
  const name = connection.computer.name;
  const log = useMemo<ComputerLog | null>(
    () => (atIt ? null : { said: wentWrongOn(name), show: (quark) => setLogShown({ quark }) }),
    [atIt, name],
  );
  // Another computer's web surfaces are drawn by that computer's desktop.
  const ownPages = useContext(WebPagesContext);
  const elsewhere = useMemo(
    () => webPagesNowhere(`Web pages show in Matter on ${connection.computer.name}.`),
    [connection.computer.name],
  );
  const scoped = (
    <ConnectionContext.Provider value={connection}>
      {/* Away, its windows keep their last drawing, and wait to answer or send. */}
      <ComputerAwayContext value={connection.state.kind === "away"}>
        <ConversationHostContext.Provider value={host}>
          <SeenOn leases={seen}>
            <SlotPlaceContext.Provider value={place}>
              <GluonHostContext.Provider value={gluonHost}>
                <ComputerLogContext value={log}>{children}</ComputerLogContext>
              </GluonHostContext.Provider>
            </SlotPlaceContext.Provider>
          </SeenOn>
        </ConversationHostContext.Provider>
      </ComputerAwayContext>
    </ConnectionContext.Provider>
  );
  // One shape for every computer: what is drawn in it stays mounted as it changes computer.
  return (
    <WebPagesContext value={here ? ownPages : elsewhere}>
      {scoped}
      {logShown && !atIt && (
        <LogSheet
          connection={connection}
          quark={logShown.quark}
          onClose={() => setLogShown(undefined)}
        />
      )}
    </WebPagesContext>
  );
}

/**
 * A part another computer's scope draws inside one of this page's windows (a
 * helper started there, in its parent's column): the asks it draws there are
 * that computer's, so Matter's waiting card leaves them to it, as it does a
 * window's own (`ShownAsk.computer`, `cardItems`).
 */
export function AsksOn({ computer, children }: { computer: string; children: ReactNode }) {
  const frame = useContext(WindowFrameContext);
  const theirs = useMemo(
    (): WindowFrame | null =>
      frame && { ...frame, showAsk: (ask) => frame.showAsk({ ...ask, computer }) },
    [frame, computer],
  );
  return <WindowFrameContext value={theirs}>{children}</WindowFrameContext>;
}

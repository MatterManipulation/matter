import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type { QuarkPeers } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { problemOf } from "../sdk/errors.ts";
import { isMatterWindow } from "../sdk/windows.ts";
import { AwayHeaderBadge } from "./AwayWindow.tsx";
import type { Device } from "./bridges.ts";
import { AsksOn, ComputerScope, leasesOf } from "./ComputerScope.tsx";
import {
  type Connection,
  type Connections,
  connectionOf,
  isKept,
  type PlacedQuark,
} from "./connections.ts";
import { matterShownOn } from "./matter-conversation.ts";
import type { useQuarkRuntimes } from "./QuarkLoaders.tsx";
import { onlyAway, peerRuns, peersKey, quarkPeers } from "./quark-peers.ts";
import { showing } from "./quark-runtime.tsx";
import { addsAtom, computersAtom, onlineAtom, recordsAtom } from "./shell/computers.ts";
import type { usePersonOpens } from "./use-person-opens.ts";
import type { useWindowArea } from "./use-window-area.ts";
import { wayBackOf } from "./way-back.ts";
import type { WindowId } from "./window-area.ts";

type WindowArea = ReturnType<typeof useWindowArea>;

const NONE_UNSHOWN: readonly string[] = [];
const NO_CHANGES = () => () => {};

/**
 * The other computers the page reaches, as its windows meet them: which
 * computer Matter's conversation shows, which are away and were cleared so,
 * a part drawn in a computer's scope (`scopeOf`), each quark window's peers
 * on other computers (`QuarkPeers`) and the views that read everywhere, and
 * the computer whose away state a window's head shows.
 */
export function useComputerParts({
  registry,
  device,
  held,
  quarkRuntimes: { runtimes, everyQuark, clientOf },
  opens: { openOn },
  windows: { area, change: changeArea, locationOf, navigateOn, openOn: openPlaceOn },
}: {
  registry: AtomRegistry.AtomRegistry;
  device: Device;
  held: Connections;
  quarkRuntimes: ReturnType<typeof useQuarkRuntimes>;
  opens: ReturnType<typeof usePersonOpens>;
  windows: WindowArea;
}) {
  const here = held.here;
  /** Computers cleared while away: nothing of them is shown until they
   * answer again, so their windows say where they stand (`PhoneKept.unshown`). */
  const unshown = useSyncExternalStore(
    device.kept?.subscribe ?? NO_CHANGES,
    () => device.kept?.unshown() ?? NONE_UNSHOWN,
  );
  // Re-evaluate `awayComputerOf` whenever the kept store finishes loading or
  // pruning, even if `unshown` itself did not change.
  const [, setKeptRevision] = useState(0);
  useEffect(() => {
    return device.kept?.subscribe(() => setKeptRevision((n) => n + 1));
  }, [device.kept]);
  /** The computer whose conversation Matter's conversation window shows. */
  const matterShown = matterShownOn(area, held);
  /** Whether `connection`'s computer is away and was cleared so: its windows
   * say where it stands until it answers again. */
  const clearedAway = (connection: Connection) =>
    connection.state.kind === "away" && unshown.includes(connection.computer.id);
  // On a page with no computer of its own, the conversation keeps the
  // computer it first shows, once the roster says their order: one going
  // away, or another coming, moves it nowhere.
  const rosterRead = AsyncResult.isSuccess(useAtomValue(computersAtom));
  const pinFirst =
    matterShown.kind === "on" && !here && rosterRead ? matterShown.connection.computer.id : null;
  useEffect(() => {
    if (pinFirst === null) return;
    changeArea((now) =>
      now.computers.conversation !== undefined || !now.open.includes("conversation")
        ? now
        : { ...now, computers: { ...now.computers, conversation: pinFirst } },
    );
  }, [pinFirst, changeArea]);
  /** Start again for a quark of another computer, on that computer: its refusal said here. */
  const startAgainOn = (connection: Connection) => (quarkId: string) =>
    void connection.matter.quarks.startAgain(quarkId).then(
      (change) => {
        if (!change.ok) toast.error(change.problem.message);
      },
      (cause: unknown) => toast.error(problemOf(cause).message),
    );
  /** How many views of each window read everywhere now: such a window keeps
   * its code across computers, and its head says what it can't read. */
  const [reading, setReading] = useState<ReadonlyMap<WindowId, number>>(new Map());
  const adds = useAtomValue(addsAtom);
  const standing = {
    records: useAtomValue(recordsAtom),
    asking: { adds, online: useAtomValue(onlineAtom), link: adds === "link" },
  };
  /** Each window's peers (`QuarkPeers`): the same object while what they are made of is. */
  const peersMade = useRef(new Map<WindowId, { key: string; peers: QuarkPeers }>());
  const scopeNow = useRef<(connection: Connection, part: ReactNode) => ReactNode>(() => null);
  /** A part for another computer, drawn in its scope through this page's own
   * connection to it, its away line over it; or why it can't be. It changes
   * with the connections and the records it reads, so what it drew is
   * drawn again when a connection comes or goes. */
  const records = standing.records;
  const onComputer = useCallback(
    (
      computer: string,
      name: string,
      part: (above: ReactNode) => ReactNode,
    ): { readonly drawn: ReactNode } | { readonly cannot: string } => {
      const connection = connectionOf(held, computer);
      if (connection)
        // Matter's scope reads Matter's atoms, inside a quark's registry too.
        return {
          drawn: (
            <RegistryContext.Provider value={registry}>
              <AsksOn computer={computer}>
                {scopeNow.current(
                  connection,
                  part(<AwayHeaderBadge computer={computer} namesComputer={false} />),
                )}
              </AsksOn>
            </RegistryContext.Provider>
          ),
        };
      const reach = records.find((each) => each.computer.id === computer)?.reach;
      return {
        cannot:
          reach?.kind === "outdated"
            ? `${name} runs another version of Matter: once both run the same one, this opens here.`
            : `This page doesn't reach ${name}, so what is there can't open here.`,
      };
    },
    [registry, held, records],
  );
  const isHere = (connection: Connection) => Boolean(device.inApp) && connection === here;
  const peersOf = (
    id: WindowId,
    quark: PlacedQuark,
    connection: Connection,
    onScreen: boolean,
    unreached: QuarkPeers["unreached"],
  ): QuarkPeers => {
    const runs = peerRuns(
      quark,
      everyQuark,
      runtimes,
      held,
      (away) =>
        !clearedAway(away) &&
        onlyAway(records.find((each) => each.computer.id === away.computer.id)?.reach),
    );
    const key = JSON.stringify([
      connection.computer.id,
      quark.installation,
      connection.computer.name,
      connection.computer.icon,
      isHere(connection),
      peersKey(runs, onScreen, isHere, unreached),
    ]);
    const made = peersMade.current.get(id);
    if (made?.key === key) return made.peers;
    const peers = quarkPeers(
      { quark, connection },
      runs,
      {
        navigate: (computer, at) => navigateOn(id, computer, at),
        open: (computer, at, options) => openPlaceOn(id, computer, at, options),
        // Matter's scope reads Matter's atoms, inside a quark's registry too.
        scope: (connection, part) => (
          <RegistryContext.Provider value={registry}>
            {scopeNow.current(connection, part)}
          </RegistryContext.Provider>
        ),
        hold: (connection, quarkId) => leasesOf(connection).hold(quarkId),
        here: isHere,
        reading: () => {
          const count = (by: number) =>
            setReading((now) => {
              const next = new Map(now);
              const left = (now.get(id) ?? 0) + by;
              if (left > 0) next.set(id, left);
              else next.delete(id);
              return next;
            });
          count(1);
          return () => count(-1);
        },
        say: (words) => void toast(words),
      },
      onScreen,
      unreached,
    );
    peersMade.current.set(id, { key, peers });
    return peers;
  };
  /** Whether window `id` of `quark` says where its computer stands in its
   * view's place, as one cleared while away does: away, a window whose quark
   * can only wait to start (as its computer last said it) waits for nothing,
   * unless it came there from where it last drew, which it offers (`AwayPlace`). */
  const coldAway = (id: WindowId, quark: PlacedQuark, connection: Connection) =>
    clearedAway(connection) ||
    (connection.state.kind === "away" &&
      !wayBackOf(registry, id) &&
      showing(quark, runtimes[quark.installation], { mode: "view", window: id }).kind ===
        "loading");
  /** What a computer's window, its conversation, cards and gluons, reach it through. */
  const scopeOf = (connection: Connection, part: ReactNode) => (
    <ComputerScope
      device={device}
      connection={connection}
      here={connection === here}
      runtimes={runtimes}
      client={clientOf}
      open={openOn}
      onComputer={onComputer}
    >
      {part}
    </ComputerScope>
  );
  scopeNow.current = scopeOf;
  /** The computer whose away state the head of window `id` (of `framed`) shows, if any. */
  const awayComputerOf = (id: WindowId, framed: ReturnType<WindowArea["owner"]>) =>
    id === "conversation"
      ? (() => {
          if (matterShown.kind === "nowhere") return undefined;
          if (matterShown.kind === "away") {
            return device.kept?.of(matterShown.computer).read({ kind: "matter" })
              ? matterShown.computer
              : undefined;
          }
          if (matterShown.connection === here) return undefined;
          if (clearedAway(matterShown.connection)) {
            return device.kept?.of(matterShown.connection.computer.id).read({ kind: "matter" })
              ? matterShown.connection.computer.id
              : undefined;
          }
          return matterShown.connection.computer.id;
        })()
      : isMatterWindow(id)
        ? undefined
        : (() => {
            const computer = framed ? framed.computer : area.computers[id];
            if (!computer || computer === here?.computer.id) return undefined;
            const conn = connectionOf(held, computer);
            const showsColdAway =
              !framed || isKept(framed) || conn === undefined || coldAway(id, framed, conn);
            const loc = locationOf(id);
            if (showsColdAway && !(loc && device.kept?.inWindow(computer, id, loc)))
              return undefined;
            return computer;
          })();
  return {
    matterShown,
    clearedAway,
    coldAway,
    startAgainOn,
    reading,
    standing,
    isHere,
    peersOf,
    scopeOf,
    awayComputerOf,
  };
}

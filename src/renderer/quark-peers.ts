import type { QuarkPeer, QuarkPeers, WindowLocation } from "@matter/ui/host";
import type { ReactNode } from "react";
import type { Computer, Standing } from "../contract/computers.ts";
import { opensEmpty, viewsOf } from "../sdk/views.ts";
import type { Connection, Connections, PlacedQuark } from "./connections.ts";
import { connectionOf } from "./connections.ts";
import type { Runtime } from "./quark-runtime.tsx";
import { sameSource } from "./same-source.ts";
import type { RunPort } from "./window-port.ts";

/** A computer's installation of a quark, as a quark's window names it
 * (`QuarkPeer.on`): the same for the page's life, whatever its runs do, so
 * what an author keys by it names that computer's quark after it starts
 * again or its computer comes back. */
export const onOf = (computer: string, installation: string): string =>
  `${computer}/${installation}`;

/** Each port's and connection's number for this load of the page: what a
 * window's peers are made of changes with it, so a new run's port reaches the
 * window, and so does a computer's connection as it goes away, comes back on
 * a new one or takes another name or icon. */
const numbers = new WeakMap<RunPort | Connection, number>();
let minted = 0;
export const numberOf = (of: RunPort | Connection): number => {
  const known = numbers.get(of);
  if (known !== undefined) return known;
  minted += 1;
  numbers.set(of, minted);
  return minted;
};

/** One computer's run of a window's quark that the window may read. */
export interface PeerRun {
  readonly quark: PlacedQuark;
  readonly connection: Connection;
  readonly port: RunPort;
}

/** Whether a computer standing so is only away: what is at its address, when
 * it answers, is its own Matter on this one's release, which lets this device
 * in, as far as is known. */
export const onlyAway = (reach: Standing | undefined): boolean =>
  reach?.kind !== "outdated" && reach?.kind !== "another" && reach?.kind !== "unpaired";

/** The runs a window of `quark` may read: its own while its port stands
 * (its computer away too), and every other computer's quark of the same
 * source whose port stands, live, or away while `keeps` says its things stay,
 * in the page's order of computers (its own computer first, where it has
 * one), the same in every window: a window turning to another computer moves
 * no entry (`own` says which is the window's). */
export function peerRuns(
  quark: PlacedQuark,
  quarks: readonly PlacedQuark[],
  runtimes: Readonly<Record<string, Runtime>>,
  held: Connections,
  keeps: (away: Connection) => boolean,
): PeerRun[] {
  const runOf = (each: PlacedQuark): PeerRun[] => {
    const runtime = runtimes[each.installation];
    const connection = connectionOf(held, each.computer);
    const port = runtime?.phase === "ready" && !runtime.lost ? runtime.ui.port : undefined;
    // A run stays while its port stands, its computer away too: the same port
    // takes the new bridge on its return, and what it last read stays, as the
    // window's own view does.
    const stays = connection?.state.kind === "live" || each === quark;
    return connection && port && (stays || keeps(connection))
      ? [{ quark: each, connection, port }]
      : [];
  };
  return held.all.flatMap((connection) =>
    connection.computer.id === quark.computer
      ? runOf(quark)
      : quarks
          .filter((each) => each.computer === connection.computer.id && sameSource(quark, each))
          .flatMap(runOf),
  );
}

/** What the window's peers do on the page: Matter's, given once per window. */
export interface PeerActs {
  navigate(computer: string, at: WindowLocation): void;
  open(computer: string, at: WindowLocation, options?: { readonly mini?: boolean }): void;
  scope(connection: Connection, children: ReactNode): ReactNode;
  /** That computer's count of its quarks on screen. */
  hold(connection: Connection, quark: string): () => void;
  /** Whether the person looking is at that computer. */
  here(connection: Connection): boolean;
  /** A view of the window reads everywhere, until the answer is called. */
  reading(): () => void;
  say(words: string): void;
}

/** The window's peers (`QuarkPeers`) from its runs: what each run's `on`,
 * name and acts are, holding a run's lease only while the window shows. */
export function quarkPeers(
  owner: { readonly quark: PlacedQuark; readonly connection: Connection },
  runs: readonly PeerRun[],
  acts: PeerActs,
  onScreen: boolean,
  unreached: QuarkPeers["unreached"],
): QuarkPeers {
  return {
    unreached,
    owner: {
      on: onOf(owner.connection.computer.id, owner.quark.installation),
      computer: owner.connection.computer.id,
      name: owner.connection.computer.name,
      icon: owner.connection.computer.icon,
      installation: owner.quark.installation,
      here: acts.here(owner.connection),
    },
    opensEmpty: (view) => opensEmpty(viewsOf(owner.quark.manifest), view),
    all: runs.map(
      ({ quark, connection, port }): QuarkPeer => ({
        on: onOf(connection.computer.id, quark.installation),
        computer: connection.computer.id,
        name: connection.computer.name,
        icon: connection.computer.icon,
        installation: quark.installation,
        port,
        here: acts.here(connection),
        scope: (children) => acts.scope(connection, children),
        hold: () => {
          const pane = port.pane();
          const lease = onScreen ? acts.hold(connection, quark.manifest.id) : undefined;
          return () => {
            pane();
            lease?.();
          };
        },
        navigate: (at) => acts.navigate(connection.computer.id, at),
        open: (at, options) => acts.open(connection.computer.id, at, options),
      }),
    ),
    reading: acts.reading,
    say: acts.say,
  };
}

/** What a held thing (a card, a gluon) answers when it asks to move: it has no place. */
export const unplaced = () => {
  throw new Error("A card or a gluon has no place of its own: a gluon opens with its open prop");
};

/** What a held thing (a call's card, a gluon) is drawn with, wherever it is
 * held: its own computer as its owner, whether the person is at it (`here`),
 * and its own run alone, through the context the page and every quark share.
 * It has no place: its run's `navigate` and `open` refuse. */
export function heldPeers(
  computer: Pick<Computer, "id" | "name" | "icon">,
  installation: string,
  here: boolean,
  port: RunPort | undefined,
): QuarkPeers {
  return {
    owner: {
      on: onOf(computer.id, installation),
      computer: computer.id,
      name: computer.name,
      icon: computer.icon,
      installation,
      here,
    },
    all: port
      ? [
          {
            on: onOf(computer.id, installation),
            computer: computer.id,
            name: computer.name,
            icon: computer.icon,
            installation,
            port,
            here,
            scope: (children) => children,
            hold: () => () => {},
            navigate: unplaced,
            open: unplaced,
          },
        ]
      : [],
    unreached: [],
    opensEmpty: () => false,
    reading: () => () => {},
    say: () => {},
  };
}

/** What a window's peers are made of: the same key, the same peers. */
export const peersKey = (
  runs: readonly PeerRun[],
  onScreen: boolean,
  here: (connection: Connection) => boolean,
  unreached: QuarkPeers["unreached"],
): string =>
  JSON.stringify([
    onScreen,
    unreached,
    runs.map(({ quark, connection, port }) => [
      quark.installation,
      numberOf(connection),
      numberOf(port),
      here(connection),
    ]),
  ]);

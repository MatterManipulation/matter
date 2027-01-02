import type { AgentBridge } from "../agent/bridge.ts";
import type { Computer } from "../contract/computers.ts";
import type { MatterState, QuarkDescriptor, QuarkManifest } from "../sdk/contracts.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";

/** Where a connection stands: up (`live`), or `away`, its socket gone, its
 * bridges retired (each request refused at once, `notSent`) and what it last
 * said kept, so its windows stay drawn on it until it is back with a new
 * connection. The frame alone tells them apart, and says so. A computer that
 * never answered in this run of the page has no connection at all. */
type ConnectionState = { readonly kind: "live" } | { readonly kind: "away" };

/**
 * The page's connection to one computer's Matter: the computer, its two
 * bridges, and where its package files load from. What the page draws or
 * does for a quark, a window, a conversation or a card goes through the
 * connection its place belongs to, never another's bridge.
 */
export interface Connection {
  /** Who its computer said it is (`DesktopBridge.computer`). */
  readonly computer: Computer;
  readonly matter: DesktopBridge;
  /** Matter's agents on that computer; absent in a test of something else. */
  readonly agent: AgentBridge | undefined;
  /** The path its server's package addresses (`/quarks/…`) are served
   * under on this page: none for the page's own computer, its computer's
   * segment for another. Where its other files load from is its bridge's
   * `served`. */
  readonly base: string;
  readonly state: ConnectionState;
}

/**
 * Every connection the page holds, `here` among them when the page is this
 * app's own computer's. `here` is the one place the page says it has a
 * computer of its own: a page with none (the phone's) reaches only others,
 * and nothing else may assume one.
 */
export interface Connections {
  readonly here: Connection | null;
  /** `here` first, when there is one. */
  readonly all: readonly Connection[];
}

export const NO_CONNECTIONS: Connections = { here: null, all: [] };

/** The page's connections: `here`, its own computer's, then `elsewhere`. */
export const connections = (
  here: Connection | null,
  elsewhere: readonly Connection[] = [],
): Connections => ({ here, all: here ? [here, ...elsewhere] : [...elsewhere] });

/** The page's own computer's connection, on the page's own origin. */
export const ownConnection = (
  matter: DesktopBridge,
  agent: AgentBridge | undefined,
): Connection => ({
  computer: matter.computer,
  matter,
  agent,
  base: "",
  state: { kind: "live" },
});

/** A quark as the page holds it: as its computer's Matter describes it,
 * stamped with that computer, its package's addresses under the
 * connection's base. Its installation is unique across computers. */
export type PlacedQuark = QuarkDescriptor & { readonly computer: string };
export type PlacedState = Omit<MatterState, "quarks"> & { readonly quarks: PlacedQuark[] };

/** A quark as the device kept it (`kept-quarks.ts`), for the frame alone: what
 * it draws before the quark's computer says its quarks in this run of the
 * page, a tile and a window's frame. It holds no address its UI loads from,
 * only its icon's, so nothing of it runs or styles the page. */
export interface KeptQuark {
  readonly kept: true;
  readonly computer: string;
  readonly installation: string;
  readonly revision: string;
  readonly enabled: true;
  readonly iconUrl?: string;
  readonly manifest: Pick<QuarkManifest, "id" | "title" | "window" | "views"> & {
    readonly kit?: string;
  };
}

/** A quark as the frame draws it: as its computer said it in this run, or as kept. */
export type FramedQuark = PlacedQuark | KeptQuark;

/** Whether the frame draws `quark` only as the device kept it. */
export const isKept = (quark: FramedQuark): quark is KeptQuark => "kept" in quark;

const under = (base: string, url: string | undefined) =>
  url === undefined || base === "" ? url : `${base}${url}`;

/** One quark of `connection`'s, stamped (`PlacedQuark`). */
function placedQuark(connection: Connection, quark: QuarkDescriptor): PlacedQuark {
  const { base } = connection;
  const rendererUrl = under(base, quark.rendererUrl);
  const iconUrl = under(base, quark.iconUrl);
  return {
    ...quark,
    computer: connection.computer.id,
    ...(rendererUrl === undefined ? {} : { rendererUrl }),
    ...(iconUrl === undefined ? {} : { iconUrl }),
    ...(quark.styleUrls ? { styleUrls: quark.styleUrls.map((url) => `${base}${url}`) } : {}),
  };
}

/** `connection`'s state as its server sent it, each quark stamped: the one
 * place the page gives a quark its computer. */
export const placedState = (connection: Connection, state: MatterState): PlacedState => ({
  ...state,
  quarks: state.quarks.map((quark) => placedQuark(connection, quark)),
});

/** Matter's state with no computer to read it from: no quarks. */
export const NO_PLACED_STATE: PlacedState = {
  quarks: [],
  permissions: { installations: {}, seeWindows: false },
  hostStatus: "ready",
};

/** The connection of `computer`, while the page holds one. */
export const connectionOf = (held: Connections, computer: string): Connection | undefined =>
  held.all.find((each) => each.computer.id === computer);

/** Each quark once by its ID, the first computer's of those listed that has
 * it: `quarks` lists the page's own computer's first (`everyQuarkAtom`). */
export const oncePerQuark = <Q extends FramedQuark>(quarks: readonly Q[]): Q[] => {
  const seen = new Set<string>();
  return quarks.filter((quark) => {
    if (seen.has(quark.manifest.id)) return false;
    seen.add(quark.manifest.id);
    return true;
  });
};

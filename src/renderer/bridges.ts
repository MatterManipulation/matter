import type { Hand, Touch } from "@matter/ui/host";
import type { AgentBridge } from "../agent/bridge.ts";
import { bridge, type Transport } from "../contract/bridge.ts";
import type { PageBridge } from "../contract/channels.ts";
import type { DoorClient } from "../contract/door-client.ts";
import type { Appearance, AppearanceSnapshot, ThemeRecord } from "../sdk/appearance.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import type { Problem } from "../sdk/problems.ts";
import type { PhoneKept } from "./kept-conversations.ts";

/** What only the device the page shows on gives a connection's bridge, whatever computer it reaches. */
export type DeviceParts = Pick<
  DesktopBridge,
  "windowState" | "platform" | "pathOf" | "served" | "inApp" | "answerWindows"
>;

type ComputersBridge = DesktopBridge["computers"];

/** Matter's own updates as the page asks them (`PageBridge`): every page's
 * bridge is built from the wire's table (`bridgesOver`), which carries Check
 * for updates, though the kit's `DesktopBridge` the page is typed by doesn't. */
export type UpdatesBridge = PageBridge["updates"];
export const updatesOf = (matter: DesktopBridge): UpdatesBridge => matter.updates as UpdatesBridge;

/** A paired computer may still run a version from before connectors and plugins. */
export const integrationsOf = (matter: DesktopBridge): PageBridge["integrations"] | undefined =>
  (matter as Partial<PageBridge>).integrations;

/** Settings → About's reads on a computer's bridge (`PageBridge`). */
export type AboutBridge = PageBridge["about"];
export const aboutOf = (matter: DesktopBridge): AboutBridge => (matter as PageBridge).about;

/** Settings → Skills' requests on a computer's bridge (`PageBridge`). */
export const skillsOf = (matter: DesktopBridge): PageBridge["skills"] =>
  (matter as PageBridge).skills;

/** The look on a computer's bridge as the page has it (`PageBridge`): an
 * agent's changes heard, and the person's switch for them. */
export type LookBridge = PageBridge["appearance"];
export const lookOf = (matter: DesktopBridge): LookBridge => (matter as PageBridge).appearance;

/** How the device reaches other computers, and so how it adds one. */
export type Roster =
  /** Matter's window on a computer: adds one found on the person's
   * Tailscale network, or by its pairing link, and the code the person
   * compares there. */
  | ({ readonly kind: "link" } & Pick<
      ComputersBridge,
      | "snapshot"
      | "onChange"
      | "add"
      | "knock"
      | "knockAt"
      | "letIn"
      | "found"
      | "onFound"
      | "addShown"
      | "addClosed"
      | "addDeclined"
      | "remove"
      | "turn"
      | "ticket"
      | "behind"
      | "named"
      | "lost"
      | "update"
      | "pressFor"
    >)
  /** A phone: its app's own pairing screen adds one (`pair`), shown over the
   * page and answering as it closes, whether a computer was added or not. */
  | ({ readonly kind: "pairing" } & Pick<
      ComputersBridge,
      "snapshot" | "onChange" | "remove" | "ticket"
    > & {
        pair(): Promise<void>;
        /** Has its app look for the page its computers offer now: a
         * computer updated under the page. */
        refresh(): Promise<void>;
      })
  /** A browser a computer serves: it reaches that computer alone. */
  | { readonly kind: "none" };

/** A roster that reaches computers (`reach`). */
export type Reaches = Exclude<Roster, { kind: "none" }>;

/** How the device keeps its look. */
type DeviceLook =
  /** By its theme's ID, in its computer's home, painted from that computer's
   * themes: a computer's own window, or a browser it serves. */
  | ({ readonly keeps: "id" } & Omit<LookBridge, "setChangeLook">)
  /** With the chosen theme's palette, in the page's storage, painted with
   * every computer away: a phone. Its themes are Matter's own and the kept
   * one; a connected computer offers its quarks' while it is connected. */
  | {
      readonly keeps: "palette";
      readonly snapshot: AppearanceSnapshot;
      /** With the other mode's last theme (`Appearance.otherTheme`), where it is known. */
      save(
        appearance: Appearance,
        theme: ThemeRecord,
        other: ThemeRecord | undefined,
      ): Promise<void>;
      onChange(listener: (snapshot: AppearanceSnapshot) => void): () => void;
      /** Keeps a computer's look as the device's first, once: never over a
       * look kept already, or one that can't be read. */
      adopt(appearance: Appearance, theme: ThemeRecord): Promise<void>;
    };

/**
 * What only the device the page shows on has, whatever computers it reaches
 * (`deviceAtom`): what each connection's bridge is given (`DeviceParts`), the
 * look it is painted in, the view's preferences, opening a link, keeping its
 * drafts, and the roster of computers it reaches. No computer's fact, card,
 * quark, agent or setting is read through it: those are a connection's.
 */
export type Device = DeviceParts &
  Pick<DesktopBridge, "onWindowState" | "viewPreferences" | "openExternal"> & {
    readonly appearance: DeviceLook;
    readonly computers: Roster;
    /** Writes the page's storage to disk soon, where the device keeps it so. */
    keepDrafts(): Promise<void>;
    /** What the page's storage can't keep on this device, said once as the
     * page opens: none where it keeps what is written. */
    readonly unkept: Problem | null;
    /** Whether the device has a network now, and each change: a phone's
     * comes and goes; a computer's window is always online, as it reaches
     * its own computer whatever the network. */
    readonly network: {
      online(): boolean;
      onChange(listener: (online: boolean) => void): () => void;
    };
    /** One short answer in the hand: nothing where the device has none, as
     * a computer's window. Only `handOf` calls it (`touch.ts`). */
    haptic(touch: Touch): void;
    /** Hears whether Back would leave the app now, where the device's system
     * has a Back of its own that shows it: an Android phone's. */
    backLeaves?(leaves: boolean): void;
    /** Whether the page in front is bare (`useFullPage`), told as it changes: a
     * phone's app hides the system's bars with the page's own. */
    bare?(on: boolean): void;
    /** The system's share sheet, where the device has one: a phone's; a
     * computer's window shares by nothing. */
    readonly sharing: Hand["sharing"];
    /** What the device keeps of the conversations it draws, to show before
     * their computer answers: Matter's phone app alone keeps any. */
    readonly kept?: PhoneKept;
  };

/** A device whose roster reaches computers (`reach`). */
export type ReachingDevice = Device & { readonly computers: Reaches };

/** The device of a computer's own window or a browser on another device:
 * its parts come over the connection to the computer it opened. Only
 * Matter's window keeps a roster: a browser reaches its computer alone. */
export const deviceOf = (matter: DesktopBridge, agent: AgentBridge | undefined): Device => ({
  windowState: matter.windowState,
  onWindowState: matter.onWindowState,
  platform: matter.platform,
  pathOf: matter.pathOf,
  served: matter.served,
  inApp: matter.inApp,
  answerWindows: matter.answerWindows,
  appearance: {
    keeps: "id",
    get snapshot() {
      return matter.appearance.snapshot;
    },
    save: (appearance) => matter.appearance.save(appearance),
    onChange: (listener) => matter.appearance.onChange(listener),
    onAgentChange: (listener) => lookOf(matter).onAgentChange(listener),
  },
  viewPreferences: matter.viewPreferences,
  openExternal: matter.openExternal,
  computers: matter.inApp ? { kind: "link", ...matter.computers } : { kind: "none" },
  keepDrafts: agent ? () => agent.keepDrafts() : async () => {},
  // A computer's storage failing is said where it fails, as its windows' save is.
  unkept: null,
  network: ALWAYS_ONLINE,
  haptic: () => {},
  sharing: { kind: "none" },
});

/** A computer's window's network: always there, never told a change. */
const ALWAYS_ONLINE: Device["network"] = { online: () => true, onChange: () => () => {} };

/** Each request over `client`, its failure reworded by `failed` when given. */
export const overSocket = (
  client: DoorClient,
  reads: Readonly<Record<string, unknown>>,
  failed?: (cause: unknown) => unknown,
): Transport => ({
  request: failed
    ? (channel, args, signal) =>
        client.call(channel, args, signal).catch((cause: unknown) => {
          throw failed(cause);
        })
    : client.call,
  read: (channel) => reads[channel],
  listen: client.listen,
});

/** A connection's two bridges, as its server's snapshot shapes them, with
 * what only the device gives (`device`). */
export function bridgesOver(
  shape: Parameters<typeof bridge>[0],
  transport: Transport,
  device: DeviceParts,
): { matter: DesktopBridge; agent: AgentBridge } {
  const matter: DesktopBridge = {
    ...(bridge(shape, "matter", transport) as Omit<DesktopBridge, keyof DeviceParts>),
    ...device,
  };
  const agent = bridge(shape, "matterAgent", transport) as unknown as AgentBridge;
  return { matter, agent };
}

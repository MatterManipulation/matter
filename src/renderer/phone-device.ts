import type { Shared, Touch } from "@matter/ui/host";
import type {
  ComputersView,
  ComputerTicket,
  ReachedComputer,
  Removed,
} from "../contract/computers.ts";
import type { Served } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { IPC_FAILURE, type IpcFailure } from "../sdk/ipc-failure.ts";
import type { Device } from "./bridges.ts";
import type { PhoneKept } from "./kept-conversations.ts";
import { keptLook, keptView, type PageStorage } from "./phone-kept.ts";

/**
 * What a phone app's native half gives Matter's page, as
 * `context/specs/phone-bridge.md` holds it: the page owns every word, so a
 * failure rejects with a code alone (`{ code, computer? }`). The page's start
 * asks whether it is there and hands it on; nothing but `phoneDevice` reads
 * what it gives.
 */
export interface MatterDevice {
  readonly kind: "phone";
  readonly platform: "android" | "ios";
  /** The app's own addresses for a computer's files and app documents; a
   * computer's are these with `/computers/<id>` added. */
  readonly served: Served;
  readonly computers: {
    snapshot(): Promise<ComputersView>;
    onChange(listener: (snapshot: ComputersView) => void): () => void;
    /** Removes it here at once, then answers what it said of this phone's
     * pairing there (`{ there }`); an app older than that answers nothing. */
    remove(id: string): Promise<unknown>;
    ticket(id: string): Promise<ComputerTicket>;
    /** Opens the app's own pairing screen over the page; answers as it closes. */
    pair(): Promise<void>;
    /** Looks for the page its computers offer now: answers once it has
     * looked, and loads the page itself where it took another. */
    refresh(): Promise<void>;
  };
  /** http, https and mailto only: false for another, and where nothing opens it. */
  openExternal(url: string): Promise<boolean>;
  /** Whether the phone has any network now, and each change: on an iPhone,
   * also told online again as it goes to another kind of link. */
  readonly network: {
    online(): boolean;
    onChange(listener: (online: boolean) => void): () => void;
  };
  /** One short answer in the hand; the shell drops one less than a tenth of a second after another. */
  haptic(kind: Touch): void;
  /** The system's share sheet: whether it opened. */
  share(what: Shared): Promise<boolean>;
  /** Whether Back would leave the app now, told as it changes: Android then
   * shows its own way home. An app older than that has none, nor an iPhone's. */
  backLeaves?(leaves: boolean): void;
  /** Hides the system's bars while a view has its whole page bare. The insets
   * the page is told stay as they are with the bars there. */
  bare?(on: boolean): void;
}

declare global {
  interface Window {
    /** A phone app's native half, present only in its web view. */
    matterDevice?: MatterDevice;
  }
}

/** What the bridge rejects with: a code, and the computer it is about. */
interface BridgeFailure {
  readonly code: string;
  readonly computer?: string;
}

const isBridgeFailure = (cause: unknown): cause is BridgeFailure =>
  typeof cause === "object" &&
  cause !== null &&
  typeof (cause as Record<string, unknown>).code === "string";

/** The words of each failure the bridge names, `name` being the computer's. */
const WORDS: Readonly<Record<string, (name: string) => Omit<IpcFailure, typeof IPC_FAILURE>>> = {
  COMPUTER_UNREACHABLE: (name) => ({
    message: `Matter couldn't reach ${name}.`,
    guidance: `Check that Tailscale is on here, and that Matter runs on ${name} with Remote access on.`,
  }),
  COMPUTER_ANSWERED_WRONG: (name) => ({
    message: `${name} didn't answer as Matter does.`,
    guidance: `Look at Settings → Connections on ${name}, then try again.`,
  }),
  COMPUTER_NOT_ADDED: () => ({ message: "That computer isn't on this phone." }),
  COMPUTER_UNPAIRED: (name) => ({
    message: `${name} no longer lets this phone in.`,
    guidance: `Pair it again with the code from ${name}'s Settings → Connections.`,
  }),
  COMPUTER_NOT_THE_SAME: (name) => ({
    message: `Another computer answers where ${name} did.`,
    guidance: "Remove it here, then pair it again.",
  }),
  COMPUTERS_UNREADABLE: () => ({
    message: "This phone can't read the computers it reaches.",
    guidance: "Close Matter and open it again. If it still can't, pair your computers again.",
  }),
  HOME_FILE_WRITE_FAILED: () => ({
    message: "This phone couldn't keep its computers.",
    guidance: "Check that the phone has free space, then try again.",
  }),
  PHONE_LINK_CANNOT_OPEN: () => ({ message: "That link can't open on this phone." }),
};

/**
 * The page's own failure for what the bridge rejected with (the one owner
 * of the mapping from its codes): each code its words, the computer named as
 * the roster names it (`nameOf`). A code it doesn't know is the app's, said
 * plainly; anything else is a bug of the bridge's, said the same way.
 */
function phoneFailure(
  cause: unknown,
  nameOf: (id: string) => string | undefined = () => undefined,
): IpcFailure {
  const code = isBridgeFailure(cause) ? cause.code : "PHONE_FAILED";
  const computer = isBridgeFailure(cause) ? cause.computer : undefined;
  const name = (computer && (nameOf(computer) ?? computer)) || "That computer";
  const words = WORDS[code]?.(name) ?? {
    message: "Matter's app on this phone couldn't do that.",
    guidance: "Close Matter and open it again.",
  };
  return { [IPC_FAILURE]: true, code, ...words };
}

/** What the app says Remove's computer answered; anything else, an older
 * app's nothing too, is unconfirmed: never a word it can't have heard. */
const removedThere = (said: unknown): Removed => {
  const there =
    typeof said === "object" && said !== null ? (said as { there?: unknown }).there : undefined;
  return there === "unpaired" || there === "already" ? { there } : { there: "unconfirmed" };
};

/**
 * The device of a phone's page: what its app's native half gives (`bridge`),
 * and the look and the view's preferences kept in the page's own `storage`.
 * A phone runs no Matter, so it has none of a computer's window: one window
 * state, never full screen; no path for a dropped file; links open through
 * the app; it adds a computer through the app's pairing screen; it answers
 * no agent's window request, which is a computer's own window's. Its system
 * names its command key as Node would (`DesktopBridge.platform`): an
 * iPhone's is a Mac's ⌘, as a browser on one is named (`browserStart`).
 */
export function phoneDevice(
  bridge: MatterDevice,
  storage: PageStorage,
  unkept: IpcFailure | null = null,
  kept?: PhoneKept,
): Device {
  /** The roster as last read, for the names its failures say. */
  let roster: readonly ReachedComputer[] = [];
  const read = (view: ComputersView): ComputersView => {
    if (!view.ok) return { ok: false, problem: phoneFailure(view.problem) };
    roster = view.computers;
    return view;
  };
  const failed = (cause: unknown): never => {
    throw phoneFailure(cause, (id) => roster.find((each) => each.id === id)?.name);
  };
  const { computers } = bridge;
  return {
    windowState: { fullScreen: false },
    onWindowState: () => () => {},
    platform: bridge.platform === "ios" ? "darwin" : "android",
    pathOf: () => null,
    served: bridge.served,
    inApp: false,
    answerWindows: () => () => {},
    appearance: keptLook(storage),
    viewPreferences: keptView(storage),
    openExternal: async (url) => {
      const opened = await bridge.openExternal(url).catch(failed);
      if (!opened) failed({ code: "PHONE_LINK_CANNOT_OPEN" });
    },
    computers: {
      kind: "pairing",
      snapshot: () => computers.snapshot().then(read, failed),
      onChange: (listener) => computers.onChange((view) => listener(read(view))),
      remove: (id) => computers.remove(id).then(removedThere, failed),
      ticket: (id) => computers.ticket(id).catch(failed),
      pair: () => computers.pair().catch(failed),
      refresh: () => computers.refresh().catch(failed),
    },
    // The web view keeps the page's storage itself.
    keepDrafts: async () => {},
    unkept: unkept && problemOf(unkept),
    network: bridge.network,
    haptic: (touch) => bridge.haptic(touch),
    ...(bridge.backLeaves ? { backLeaves: (leaves) => bridge.backLeaves?.(leaves) } : {}),
    ...(bridge.bare ? { bare: (on) => bridge.bare?.(on) } : {}),
    sharing: { kind: "sheet", share: (what) => bridge.share(what).catch(failed) },
    ...(kept ? { kept } : {}),
  };
}

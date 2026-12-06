import type { Appearance, AppearanceSnapshot } from "./appearance.ts";
import type { ConfirmationRequest, ConfirmationResolution } from "./confirmations.js";
import type { FilePickerRequest, MatterState, SaveFileRequest } from "./contracts.ts";
import type { ConversationAddress, QuarkConversationTarget } from "./conversations.ts";
import type { DevicesReach, DevicesView } from "./devices.ts";
import type { DictationKeyChoice, DictationState, RecordingFailure } from "./dictation.ts";
import type { Problem, WireFailure } from "./errors.ts";
import type { FolderAsk, FolderListing } from "./folders.ts";
import type { GluonAddress, GluonChange, GluonSearch, GluonSearchReply } from "./gluons.ts";
import type { ToolImage } from "./images.ts";
import type { JsonValue } from "./json.ts";
import type { LiveUpdate } from "./live-frame.ts";
import type { MarketplacePage, MarketplacesSnapshot } from "./marketplace.ts";
import type { NotificationsView, UnseenNotification } from "./notifications.ts";
import type { Onboarding } from "./onboarding.ts";
import type { PageTheme } from "./pages.ts";
import type { PaletteBridge } from "./palette.ts";
import type { Person } from "./person.ts";
import type {
  AgentPreferences,
  AgentPreferencesSnapshot,
  ViewPreferences,
  ViewPreferencesSnapshot,
} from "./preferences.ts";
import type { QuarkPlatform } from "./quark-platforms.ts";
import type { PagePress } from "./shortcuts.ts";
import type { UpdateReady, UpdatesView } from "./updates.ts";
import type { ShellRequest, WindowReply } from "./windows.ts";

/** One call of a quark's method: its service, by its route (`<quark>.<name>`),
 * and its input, which main checks against what the method declares. */
export interface MethodCall {
  service: string;
  member: string;
  input?: JsonValue;
}
/** A call from Matter's page on a quark's behalf: the method, and the quark's
 * run its caller saw (a window's port, a card, a command), which main refuses
 * the call for once the quark has started again. */
type PageCall = MethodCall & { run: number };
/** A call's answer as it crosses a process; a coded failure keeps its code,
 * guidance and detail. */
type ServiceReply = { ok: true; value?: JsonValue } | { ok: false; error: WireFailure };
/** Whether main opened a subscription under the name the window gave it, or
 * why it didn't. */
export type WatchReply = { ok: true } | { ok: false; error: WireFailure };
/** One quark on the Quarks page. `icon` is its SVG glyph as a data URL. */
export interface QuarkSummary {
  id: string;
  title: string;
  version: string;
  summary: string;
  icon?: string;
  /** The systems it runs on; every one when absent. */
  platforms?: QuarkPlatform[];
  /** The kit its source is written for, as its quark.json says (`kitStanding`). */
  kit?: string;
}
/** A conversation as the window opens it: Matter's agent's, or a quark's in its window. */
export type ShownConversation = { kind: "matter" } | QuarkConversationTarget;

/** A turn that ended, as its card says it: who worked, how its answer starts
 * or why it stopped, and the conversation Open opens. */
export interface FinishedCard {
  id: string;
  from: string;
  line: string;
  conversation: ShownConversation;
}

/** A Git source as a person writes it: `ref` defaults to the default branch, `path` to the root. */
export interface GitSourceView {
  url: string;
  ref?: string;
  path?: string;
  list?: { url: string; ref?: string };
}
type GitSourceFieldsView =
  | {
      url: string;
      ref: string;
      path?: string;
      list?: undefined;
      commit: string;
      tree: string;
    }
  | {
      url: string;
      ref?: undefined;
      path?: string;
      list: { url: string; ref?: string };
      commit: string;
      tree: string;
    };
/** Where an installed quark came from. `link` opens its commit on the Git
 * host; `matter`: it comes with Matter, and updates with it. A folder's
 * `upstream` is the Git source it was changed from, at that version. */
export type QuarkSourceView =
  | {
      kind: "folder";
      path: string;
      upstream?: GitSourceFieldsView & {
        version: string;
        title: string;
      };
    }
  | { kind: "matter" }
  | ({ kind: "git"; link?: string } & GitSourceFieldsView);
export interface InstalledQuarkSummary extends QuarkSummary {
  installation: string;
  enabled: boolean;
  problem?: string;
  /** The package's hash: changes name it, so a change made meanwhile is refused. */
  revision: string;
  source: QuarkSourceView;
  /** Its ref points at a newer commit. */
  update?: { commit: string };
  /** A changed quark's original has an update, which Matter's agent brings in. */
  upstreamUpdate?: { commit: string; version: string };
  /** Resolving its ref again failed. */
  updateProblem?: Problem;
  /** Its update is written for a newer kit than this Matter's: it keeps
   * running as it is until Matter is updated. */
  updateNeedsNewerMatter?: true;
  /** Its data folder's path, which Settings shows in the file manager. */
  dataFolder?: string;
}
export interface QuarksSnapshot {
  installed: InstalledQuarkSummary[];
  /** Why some or all quarks could not be read. */
  problem?: string;
  /** The installs building now, whoever started them. */
  building: QuarkBuilding[];
  /** Each install that failed, by whoever started it, until its quark builds again. */
  failed: QuarkInstallFailure[];
  /** Updates taken together that haven't ended, by quark, building or waiting their turn. */
  waiting?: string[];
  kit?: KitStatus;
  workshopProblem?: Problem;
  /** Why quarks Matter comes with couldn't be installed or updated. */
  preinstalledProblems?: Problem[];
}
export type KitStatus =
  | { status: "preparing" }
  | { status: "ready" }
  | { status: "failed"; problem: Problem };
/** An install in progress, and its step. Installing the built package can't
 * be cancelled; the steps before it can. */
export interface QuarkBuilding {
  /** This install's own ID, which cancelling it names. */
  id: string;
  /** The quark's ID. */
  quark: string;
  title: string;
  /** A quark new here, an update of the one installed, or the one installed built again. */
  kind: "install" | "update" | "rebuild";
  /** Who started it: the person, in a window that shows it (Settings → Quarks
   * or the Marketplace); the person, taking updates together, which no one
   * window shows; an agent; or Matter, building again what an older kit built. */
  by: "person" | "updates" | "agent" | "matter";
  step: "packages" | "building" | "installing";
}
/** An install that failed: what it was, who started it, and why. */
export interface QuarkInstallFailure {
  /** This failure's own ID, which tells it from an earlier one. */
  id: string;
  quark: string;
  title: string;
  kind: QuarkBuilding["kind"];
  /** Who started it: the person's shows where they started it, the rest on
   * the install card. */
  by: QuarkBuilding["by"];
  /** The source that failed, so a notice belongs only to that source's tile. */
  source: QuarkSourceView;
  /** What it means to the person, in their words, never a tool's: the
   * one line they read, a sentence without its full stop. */
  reason: string;
  /** The coded failure, with what the tools said, for agents. */
  problem: Problem;
}
export type QuarkChange = { ok: true; quarks: QuarksSnapshot } | { ok: false; problem: Problem };
/** What changes when an installed quark takes the reviewed package. */
export interface UpdateDiff {
  version: { from: string; to: string };
  permissionsAdded: { id: string; title: string }[];
  permissionsRemoved: { id: string; title: string }[];
  /** The diff between the two commits on the Git host. */
  diff?: string;
}
/**
 * A quark fetched from Git at an exact commit, waiting for the person's OK:
 * what its quark.json states. Nothing of it has run; accepting builds that
 * commit and installs it. `update`: it comes from the installed quark's own
 * source. `taken`: the ID is installed from another source, which it names,
 * and it cannot be accepted until that one is removed.
 */
export interface QuarkReview {
  id: string;
  kind: "install" | "update";
  /** The commit's quark files, written out for an agent to read until the
   * review closes. Installing builds the commit, never these files. */
  folder: string;
  quark: QuarkSummary;
  source: Extract<QuarkSourceView, { kind: "git" }>;
  permissions: { id: string; title: string }[];
  current?: { version: string; source: QuarkSourceView };
  changes?: UpdateDiff;
  taken?: Problem;
  /** No quark of its ID is installed, and a removed one left data under that
   * ID, which this one uses. */
  kept?: { id: string };
  /** It replaces the person's changed version of it, at that version, whose
   * data stays and whose allowed actions start off. */
  returning?: { version: string };
}
export type QuarkReviewResult = { ok: true; review: QuarkReview } | { ok: false; problem: Problem };
type MarketplaceChange =
  | { ok: true; marketplaces: MarketplacesSnapshot }
  | { ok: false; problem: Problem };
/** One outside agent's way to add Matter: the command (or, for any MCP
 * client, the configuration) that starts the home's `matter mcp`. */
export interface ConnectCommand {
  client: string;
  text: string;
}
/** Where Matter's page reaches what Matter serves beside the page itself:
 * files from the disk (`fileUrl`, `disk.ts`) and MCP Apps' documents
 * (`appDocumentUrl`, `src/contract/app-frames.ts`), each with no trailing
 * slash. Its page's start says where (`src/contract/start.ts`). */
export interface Served {
  readonly files: string;
  readonly apps: string;
}

/** Whether a connection's page shows (`visible`) and has the person's focus. */
export interface Presence {
  visible: boolean;
  focused: boolean;
}

export interface DesktopBridge {
  /** Opens Matter's secret card; no saved value reaches the window. */
  requestSettingSecret(
    identity: { id: string; installation: string; revision: string },
    key: string,
  ): Promise<import("./secret-requests.ts").SecretAskReply>;
  /** The system of the device the page shows on, as Node's `process.platform`
   * names it: which key is the command key. */
  platform: NodeJS.Platform;
  /** The system of the machine Matter runs on, where quarks run and its
   * folders are, as Node names it. */
  machine: NodeJS.Platform;
  /** Whether the page is in Matter's app window, whose own buttons share
   * its title row: never in a browser. */
  inApp: boolean;
  /** Where the page reaches files from the disk and MCP Apps' documents. */
  served: Served;
  /** Native full screen, where a Mac hides its traffic lights. */
  windowState: { fullScreen: boolean };
  onWindowState(listener: (state: DesktopBridge["windowState"]) => void): () => void;
  /** Where a copy Matter's window saved went, in the person's Downloads
   * folder, or that it failed: told to Matter's window alone. */
  onSaved(listener: (saved: PageSaved) => void): () => void;
  /** Matter's own log on this computer: its newest lines, as a failure nobody
   * declared left them, within a bound. */
  matterLog: { read(): Promise<string[]> };
  /** Each quark's own log: its last lines, and each line as it is written. */
  quarkLogs: {
    read(quarkId: string): Promise<string[]>;
    subscribe(listener: (quarkId: string, line: string) => void): () => void;
    /** Adds what a quark's UI threw as Matter drew it to that quark's log. */
    write(quarkId: string, line: string): Promise<void>;
  };
  /** The requests waiting for the person, oldest first, and their answers. */
  confirmations: {
    snapshot(): Promise<ConfirmationRequest[]>;
    subscribe(listener: (requests: ConfirmationRequest[]) => void): () => void;
    resolve(input: ConfirmationResolution): Promise<{ ok: boolean; problem?: Problem }>;
  };
  /** Main brought the window forward on what waits for the person (a
   * notification was clicked), at that request when it named one. */
  onShowWaiting(listener: (id: string | null) => void): () => void;
  /** Main brought the window forward on a conversation whose turn ended (its
   * notification was clicked): Matter's agent's, or a quark's, in its window. */
  onShowConversation(listener: (conversation: ShownConversation) => void): () => void;
  /** A turn ended while Matter is in front, and the person chose a card for
   * other conversations: the window shows one unless that conversation is in front. */
  onFinished(listener: (turn: FinishedCard) => void): () => void;
  /** Plays one of Matter's sounds, as the person chose, while Matter isn't in front. */
  onSound(listener: (sound: "finished" | "needs") => void): () => void;
  /** What quarks told the person that they haven't seen, and each quark's answer. */
  notifications: {
    snapshot(): Promise<NotificationsView>;
    subscribe(listener: (view: NotificationsView) => void): () => void;
    /** The quark whose window is in front, or none: its notifications are seen while Matter is. */
    inFront(quarkId: string | null): Promise<void>;
    /** The person acted on this notification. */
    seen(id: string): Promise<void>;
    /** Lets a quark notify the person, or stops it. */
    allow(installation: string, allowed: boolean): Promise<void>;
    /** A notification arrived while Matter's window is in front: the window shows it on a card. */
    onShow(listener: (unseen: UnseenNotification) => void): () => void;
  };
  /** Gluons, as Matter's page shows and finds them. */
  gluons: {
    /** One page of a running quark's gluons, its recent ones without a
     * query; an abort of `signal` stops it (`ABORTED`), and a newer search of
     * the same quark, from anywhere, replaces it (`GLUON_SEARCH_SUPERSEDED`). */
    search(quarkId: string, request: GluonSearch, signal: AbortSignal): Promise<GluonSearchReply>;
    /** The gluons the page shows, in place of those it named before: main
     * watches each for it while it does. */
    watch(gluons: GluonAddress[]): Promise<void>;
    /** Has the owner of a gluon the page shows, which failed to describe
     * it, describe it again: the person's Try again. */
    retry(gluon: GluonAddress): Promise<void>;
    /** Each watched gluon's state, once watched and as it changes. */
    onChange(listener: (changes: GluonChange[]) => void): () => void;
  };
  /** The palette's index, as quarks publish it (`quark.palette`). */
  palette: PaletteBridge;
  state(): Promise<MatterState>;
  subscribe(listener: (state: MatterState) => void): () => void;
  /** Calls a quark's method; an abort of `signal` stops it, which answers
   * that it was stopped (`ABORTED`). */
  call(quarkId: string, call: PageCall, signal: AbortSignal): Promise<ServiceReply>;
  /** Follows a state member of a quark's service as `watch`, the window's
   * own name for the subscription: its frames, then that it is lost, if it
   * is, reach `subscribeServices` under that name until `unwatch`, and may
   * come before this answers. `run` is the quark's run the window is bound
   * to: main refuses once the quark has started again. `input` is a state
   * with an input's, checked by main as a call's. */
  watch(
    quarkId: string,
    service: string,
    member: string,
    watch: string,
    run: number,
    input?: JsonValue,
  ): Promise<WatchReply>;
  unwatch(quarkId: string, watch: string): Promise<void>;
  subscribeServices(listener: (event: LiveUpdate) => void): () => void;
  /** One folder of this computer, for Matter's own chooser (`listFolder`). */
  folders: { list(ask: FolderAsk): Promise<FolderListing> };
  /** A file dropped or pasted on a quark's window elsewhere, kept on this
   * computer as a new copy (`placeFile`), whose path it answers. */
  files: { receive(file: { name: string; bytes: Uint8Array }): Promise<{ path: string }> };
  pickDirectory(title?: string): Promise<string | null>;
  pickFile(request?: FilePickerRequest): Promise<string | null>;
  pickSaveFile(request?: SaveFileRequest): Promise<string | null>;
  pathOf(file: File): string | null;
  openPath(path: string): Promise<void>;
  /** Web pages quarks draw (`WebSurface`, `src/shell/web-surfaces.ts`), as
   * Matter's page shows them (`src/renderer/web-pages-engine.ts`). */
  web: {
    /** The shortcuts of Matter's that work inside a page, as Matter writes
     * them ("Mod+K"): main takes their keys from every page. */
    shortcuts(keys: readonly string[]): Promise<void>;
    /** The person pressed one of those in a surface's page, named by its
     * handle, or in a page an agent showed (`pages`), named by its URL. */
    onShortcut(listener: (handle: string, press: PagePress) => void): () => void;
    /** Whether a place asks for a surface's page (`WebSurfaceState.shown`). */
    shown(input: { handle: string; shown: boolean }): Promise<void>;
    /** The person's own input on a covered surface: its revision moves on. */
    take(input: { handle: string; kind: "mouseDown" | "mouseWheel" | "keyDown" }): Promise<void>;
    /** The person types into a covered surface's page an agent's input focused:
     * its `WebSurface` takes Matter's focus back. */
    onFocusBack(listener: (handle: string) => void): () => void;
    /** A surface's page started, or stopped, being recorded (`Web.record`):
     * Matter shows the person it is. */
    onRecording(listener: (handle: string, recording: boolean) => void): () => void;
  };
  /** Pages agents show (`matter_html_render`), which main serves for frames of
   * Matter's page in a session of their own (`src/shell/pages.ts`). */
  pages: {
    /** The URL main serves the page under, with the theme, until it is dropped
     * or Matter's page loads again. */
    show(page: { html: string; theme: PageTheme }): Promise<string>;
    drop(url: string): Promise<void>;
    /** Each served page's height, in CSS pixels, as it lays out in its frame. */
    onHeight(listener: (url: string, height: number) => void): () => void;
    /** Each wheel over a served page, which names no direction. */
    onWheel(listener: (url: string) => void): () => void;
    /** Each Escape pressed in a served page, which the page hears too. */
    onEscape(listener: (url: string) => void): () => void;
  };
  /** Views of another computer's `localhost` (`LoopbackView`), which main
   * draws in a session of their own per computer (`src/shell/loopback-views.ts`). */
  loopback: {
    /** A view of computer `computer`'s loopback shows on this page: the
     * partition its `<webview>` takes, once its session reaches that
     * computer, until `hide` or this page's connection ends. */
    show(computer: string): Promise<string>;
    /** Rejects with why a page at `url` there can't load now, by that
     * computer's name and the address. */
    check(computer: string, url: string): Promise<void>;
    hide(computer: string): Promise<void>;
    /** Carries port `port` of computer `computer`'s own loopback here, which
     * the run of quark `installation` there offers (`useLoopbackPort`): the
     * port of 127.0.0.1 it is at, until `unforward`, or until it or this
     * page's connection ends. */
    forward(
      computer: string,
      installation: string,
      port: number,
    ): Promise<{ id: string; port: number }>;
    /** Resolves once forward `id` was let go; rejects with why it ended by itself. */
    forwardEnds(id: string): Promise<void>;
    unforward(id: string): Promise<void>;
  };
  /** A picture a conversation draws, read by main: an answer's local image
   * (`src`: a `file:` address, an absolute path, or one relative to the
   * folder of the conversation `owner` names), or a call's picture, the copy
   * Matter keeps with that conversation (`image`); nothing when it isn't an
   * image file Matter shows. */
  readImage(
    request:
      | { src: string; owner?: ConversationAddress }
      | { image: ToolImage; owner: ConversationAddress },
  ): Promise<{ type: string; bytes: Uint8Array } | undefined>;
  /** Runs the shell code of a block the person pressed Run on, in the folder
   * of the conversation `owner` names, through the one running quark that
   * serves Matter's `Shell` hook; rejects with why when it didn't run. */
  runShell(code: string, owner: ConversationAddress): Promise<void>;
  showInFolder(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  /** How each outside agent adds Matter, as a command to copy. */
  connectCommands(): Promise<ConnectCommand[]>;
  /** The quarks one of whose windows is on screen, by ID: their paced checks
   * run while they are. Sent whenever that changes; none while Matter is hidden. */
  seen(quarkIds: string[]): Promise<void>;
  /** Whether this client's page shows and has the person's focus, said as it
   * changes. Matter's window needn't: its presence is its window's. */
  presence(presence: Presence): Promise<void>;
  /** Turns an agent permission a running quark declares on or off, at once. */
  setPermission(
    installation: string,
    revision: string,
    id: string,
    allowed: boolean,
  ): Promise<void>;
  /** Installs, updates and removes quarks; changes apply when the quarks restart. */
  quarks: {
    snapshot(): Promise<QuarksSnapshot>;
    /** Every change after it is made, whoever asked: the page, or Matter's agent,
     * and each step of an install while it builds. */
    subscribe(listener: (quarks: QuarksSnapshot) => void): () => void;
    /** Cancels the install `id` names, if it is still the one building and can be. */
    cancelInstall(id: string): Promise<void>;
    /** Checks installed Git quarks for updates now; every window hears what it found. */
    refresh(): Promise<QuarksSnapshot>;
    /** Asks for a quark's source folder in a native picker; null when cancelled. */
    installFolder(): Promise<QuarkChange | null>;
    setEnabled(id: string, enabled: boolean): Promise<QuarkChange>;
    /** Restarts every quark, on the set as installed now; the window stays. */
    restart(): Promise<QuarkChange>;
    /** Starts one failed quark again, by its ID, and answers once it is ready
     * or failed; every other quark stays as it is. */
    startAgain(quarkId: string): Promise<QuarkChange>;
    /** Fetches the newest commit of the Git source an installed quark records,
     * for review; nothing runs or installs yet. Each review is closed by its own card. */
    prepareUpdate(quarkId: string): Promise<QuarkReviewResult>;
    /** Builds the reviewed commit and installs it. */
    accept(review: string): Promise<QuarkChange>;
    /** Takes these reviews together, and answers as they start: Matter's mark
     * shows them building, and any that failed. */
    acceptUpdates(reviews: string[]): Promise<QuarkChange>;
    discard(review: string): Promise<void>;
    /** Removes exactly the installation shown, and its data folder with `delete`. */
    remove(
      target: Pick<InstalledQuarkSummary, "id" | "installation" | "revision">,
      options: { data: "keep" | "delete" },
    ): Promise<QuarkChange>;
  };
  /** The Marketplace window's requests. Installing a listed quark goes
   * through its review, accepted with `quarks.accept`. */
  marketplaces: {
    snapshot(): Promise<MarketplacesSnapshot>;
    /** Every change: a read starting or ending, a marketplace added or
     * removed, whoever asked. */
    subscribe(listener: (state: MarketplacesSnapshot) => void): () => void;
    /** Reads the marketplaces not read yet, or `url` alone, anew with `again`. */
    read(options?: { url?: string; again?: boolean }): Promise<void>;
    add(source: { url: string; ref?: string }): Promise<MarketplaceChange>;
    remove(url: string): Promise<MarketplaceChange>;
    /** A listed quark's README and screenshots, at the commit last read,
     * by where it installs from: a repository and a folder in it. */
    page(
      url: string,
      path?: string,
    ): Promise<{ ok: true; page: MarketplacePage } | { ok: false; problem: Problem }>;
    /** Fetches a listed quark's commit for review, closing the review open
     * before; nothing runs or installs yet. */
    prepare(source: GitSourceView): Promise<QuarkReviewResult>;
  };
  appearance: {
    /** Read once at startup, before the first paint. */
    snapshot: AppearanceSnapshot;
    save(appearance: Appearance): Promise<void>;
    /** The saved look, themes and notices whenever the look or catalogue changes. */
    onChange(listener: (snapshot: AppearanceSnapshot) => void): () => void;
    /** The look from before each change an agent made, after the change is told. */
    onAgentChange(listener: (before: Appearance) => void): () => void;
    /** Turns "Change Matter's look" on or off. */
    setChangeLook(allowed: boolean): Promise<void>;
  };
  /** Where the first open is, and the keys already shown. */
  onboarding: {
    /** Read once at startup, before the first paint. */
    snapshot: Onboarding;
    save(onboarding: Onboarding): Promise<void>;
    /** The first-open progress each time it is saved. */
    onChange(listener: (onboarding: Onboarding) => void): () => void;
  };
  /** Who the person said they are, which every agent hears. */
  person: {
    /** Read once at startup, before the first paint. */
    snapshot: Person;
    save(person: Person): Promise<Person>;
    /** The personal details each time they are saved. */
    onChange(listener: (person: Person) => void): () => void;
  };
  /** The devices the person paired with Matter, and the link that pairs the next. */
  devices: {
    /** The devices now, asked as Settings → Connections opens. */
    snapshot(): Promise<DevicesView>;
    /** Whether devices can reach Matter, read from Tailscale now. */
    reach(): Promise<DevicesReach>;
    /** The paired device this page is on: null in Matter's window. */
    here: string | null;
    /** The devices each time one pairs or is unpaired, or one's first page
     * opens or its last closes. */
    onChange(listener: (view: DevicesView) => void): () => void;
    /** A device paired, by its name. */
    onPaired(listener: (name: string) => void): () => void;
    /** A device opened the link, which is spent: the person answers its card. */
    onLinkSpent(listener: () => void): () => void;
    /** Whether devices can reach Matter, after each turn of Serve's forward,
     * the switch's or an agent's at the person's yes. */
    onTurned(listener: (reach: DevicesReach) => void): () => void;
    /** A link Matter's agent asked the person to pair a device with, made
     * for Matter's window: its sheet shows the code alone, and closing it
     * ends the link. Only Matter's window hears it. */
    onPairAsked(listener: (link: string) => void): () => void;
    /** A new pairing link, in place of the last, anyone's: it works once,
     * within five minutes. While it shows here, no agent sees Matter's windows. */
    link(): Promise<string>;
    /** Turns Tailscale Serve's forward of Matter on or off, and keeps it so
     * for Matter's next starts, then answers
     * whether devices can reach Matter, as Tailscale says it now. */
    serve(on: boolean): Promise<DevicesReach>;
    /** The link this page asked for no longer shows, as its sheet closes; it
     * still works, but one an agent asked for ends. A newer one stays as it is. */
    hideLink(): Promise<void>;
    /** This page shows the pairing sheet `id` names (`true`), any computer's
     * link or an agent's ask, from before its link is drawn, or it has left
     * the page (`false`): asked of the page's own computer, whose windows no
     * agent sees meanwhile. */
    sheet(id: string, shows: boolean): Promise<void>;
    /** Ends the person's link at once, whichever page made it. */
    endLink(): Promise<void>;
    /** How long the person's link still works, in milliseconds, by main's
     * clock; null while there is none. An agent's is no person's. */
    linkLeft(): Promise<number | null>;
    /** `linkLeft` each time a link is made, used, replaced or ended. */
    onLink(listener: (left: number | null) => void): () => void;
    unpair(id: string): Promise<void>;
    /** Unpairs the devices `ids` that are still paired, never the one this
     * page is on: how many went. */
    unpairOthers(ids: readonly string[]): Promise<number>;
    /** Gives a device the name the person chose. */
    rename(id: string, name: string): Promise<void>;
  };
  /** The view's preferences (Settings → General and Chat), only those the
   * person changed: how they read and drive Matter on the device in front of them. */
  viewPreferences: {
    /** Read once at startup, before the first paint. */
    snapshot: ViewPreferencesSnapshot;
    /** Refused while they can't be read. */
    save(preferences: ViewPreferences): Promise<void>;
    /** Writes the defaults over preferences that can't be read, as the person chose. */
    restoreDefaults(): Promise<ViewPreferencesSnapshot>;
    /** The kept preferences after a save or Restore defaults. */
    onChange(listener: (snapshot: ViewPreferencesSnapshot) => void): () => void;
  };
  /** The computer's agents' preferences (Settings → Agent and the pickers'
   * stars and last models), only those the person changed: its agents read them. */
  agentPreferences: {
    /** Read once at startup, before the first paint. */
    snapshot: AgentPreferencesSnapshot;
    /** Refused while they can't be read. */
    save(preferences: AgentPreferences): Promise<void>;
    /** Writes the defaults over preferences that can't be read, as the person chose. */
    restoreDefaults(): Promise<AgentPreferencesSnapshot>;
    /** The kept preferences after a save or Restore defaults. */
    onChange(listener: (snapshot: AgentPreferencesSnapshot) => void): () => void;
  };
  /** Dictation into the focused field, which main runs: the window draws its
   * card, records while a take listens, and makes the person's choices. */
  dictation: {
    snapshot(): Promise<DictationState>;
    subscribe(listener: (state: DictationState) => void): () => void;
    download(): Promise<void>;
    cancelDownload(): Promise<void>;
    removeModel(): Promise<void>;
    setKey(key: DictationKeyChoice): Promise<void>;
    /** The card's Not now and ×. */
    dismiss(): Promise<void>;
    /** The message box's mic: listens hands-free in the focused field, or
     * writes the take that listens. */
    toggle(): Promise<void>;
    /** The system's microphone settings, where Matter is allowed it. */
    openMicrophoneSettings(): Promise<void>;
    /** What the window recorded for `take`, 16 kHz mono, once it stopped. */
    recorded(take: string, pcm: Float32Array): Promise<void>;
    recordingFailed(take: string, why: RecordingFailure): Promise<void>;
    /** The last seconds `take` recorded, while it listens, for the card's words so far. */
    preview(take: string, pcm: Float32Array): Promise<void>;
  };
  /** Matter's own updates, which main checks and downloads. */
  updates: {
    snapshot(): Promise<UpdatesView>;
    subscribe(listener: (view: UpdatesView) => void): () => void;
    /** Takes the update the person saw, `ready` as the view showed it.
     * Restart is unconditional: Matter starts again, into the newest version
     * it has. Install closes Matter and opens the new app's installer, refused,
     * UPDATE_CHANGED, when that installer isn't the one ready. */
    apply(shown: UpdateReady): Promise<void>;
    /** Opens the site's download page, for a Matter this app can't run. */
    download(): Promise<void>;
  };
  /** Answers agents' window requests, which the server asks only Matter's
   * window, each once: one answerer at a time, until the answer to this
   * stops it. */
  answerWindows(answer: (request: ShellRequest) => Promise<WindowReply>): () => void;
  windows: {
    /** Turns "Let agents see Matter's windows" on or off. */
    setSeeWindows(allowed: boolean): Promise<void>;
  };
}
declare global {
  interface Window {
    matter: DesktopBridge;
  }
}

/** A copy Matter's window saved: its name in the folder and its path, or the
 * name it was given and that it failed. */
export type PageSaved =
  | { readonly name: string; readonly path: string }
  | { readonly name: string; readonly failed: true };

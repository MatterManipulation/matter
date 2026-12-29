import { createElement } from "react";
import type { AgentBridge } from "../src/agent/bridge.ts";
import { asksOf, publicEntries, publicState, settledOf } from "../src/agent/public-agent.ts";
import { type AgentView, type Entry, isQueued, keepEntry } from "../src/agent/view.ts";
import type { PageBridge } from "../src/contract/channels.ts";
import { APP_SERVED } from "../src/contract/start.ts";
import type { AboutBridge, UpdatesBridge } from "../src/renderer/bridges.ts";
import type { Connection } from "../src/renderer/connections.ts";
import type {
  AgentControlResult,
  AgentWindowRequest,
  ConversationNews,
  ConversationRead,
} from "../src/sdk/agent-controls.ts";
import type { AgentEntry } from "../src/sdk/agent-entries.ts";
import type { AgentState } from "../src/sdk/agent-state.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { failureOf, problemOf } from "../src/sdk/errors.ts";
import type { GluonRef } from "../src/sdk/gluons.ts";
import { IPC_FAILURE, type IpcFailure } from "../src/sdk/ipc-failure.ts";
import { ONBOARDED } from "../src/sdk/onboarding.ts";
import type { ConversationHost, EngineRead } from "../src/ui/conversation/host.ts";
import { EMPTY_DRAFT } from "../src/ui/conversation/message-draft.ts";
import type { GluonHost, GluonShowing } from "../src/ui/gluons/host.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { HERE } from "./window-fixture.ts";

const nothing = () => () => {};
/** Devices reach Matter, on a fixture's name. */
const ON = {
  kind: "address",
  address: "https://computer.example.ts.net:4000",
  command: "tailscale serve --https=4000 --set-path=/ off",
} as const;

/** What a request rejects with when main refuses it: its failure as data, as
 * the preload hands it to the page (`IpcFailure`). */
export const refused = (message: string): IpcFailure => ({ [IPC_FAILURE]: true, message });
const none = { ok: false as const, problem: { message: "No quarks here" } };
const empty = { installed: [], building: [], failed: [] };

const noMarketplaceChanges: DesktopBridge["marketplaces"] = {
  snapshot: async () => ({ marketplaces: [] }),
  subscribe: nothing,
  read: async () => {},
  add: async () => none,
  remove: async () => none,
  page: async () => none,
  prepare: async () => none,
};

/** Quark changes main refuses, one and all: a window that makes none. */
export const noQuarkChanges: DesktopBridge["quarks"] = {
  snapshot: async () => empty,
  subscribe: nothing,
  cancelInstall: async () => {},
  refresh: async () => empty,
  installFolder: async () => null,
  setEnabled: async () => none,
  restart: async () => none,
  startAgain: async () => none,
  prepareUpdate: async () => none,
  accept: async () => none,
  discard: async () => {},
  remove: async () => none,
};

/** Dictation with no model and nothing on its card, changing nothing. */
export const quietDictation: DesktopBridge["dictation"] = {
  snapshot: async () => ({
    card: { kind: "none" },
    model: { kind: "absent" },
    key: { choice: "either" },
    available: true,
  }),
  subscribe: nothing,
  download: async () => {},
  cancelDownload: async () => {},
  removeModel: async () => {},
  setKey: async () => {},
  dismiss: async () => {},
  toggle: async () => {},
  openMicrophoneSettings: async () => {},
  recorded: async () => {},
  recordingFailed: async () => {},
  preview: async () => {},
};

/** A setting as main keeps it: what a save keeps is told to the page, as
 * main tells every page what it kept. */
function keeping<T>() {
  const hearing = new Set<(kept: T) => void>();
  return {
    kept: (value: T) => {
      for (const listener of hearing) listener(value);
    },
    onChange: (listener: (kept: T) => void) => {
      hearing.add(listener);
      return () => void hearing.delete(listener);
    },
  };
}

type Settings = Pick<PageBridge, "appearance"> &
  Pick<DesktopBridge, "onboarding" | "person" | "viewPreferences" | "agentPreferences">;
type BridgeOverrides = Partial<Omit<DesktopBridge, keyof Settings>> & {
  [K in keyof Settings]?: Partial<Settings[K]>;
} & {
  about?: Partial<AboutBridge>;
};

/** Matter's window bridge with every channel quiet: what a test overrides is
 * what it is about. */
export function desktopBridge({
  appearance,
  onboarding,
  person,
  viewPreferences,
  agentPreferences,
  about,
  ...overrides
}: BridgeOverrides = {}): DesktopBridge {
  const looks = keeping<DesktopBridge["appearance"]["snapshot"]>();
  const look = appearance?.snapshot ?? appearanceSnapshot();
  const progress = keeping<DesktopBridge["onboarding"]["snapshot"]>();
  const said = keeping<DesktopBridge["person"]["snapshot"]>();
  const viewed = keeping<DesktopBridge["viewPreferences"]["snapshot"]>();
  const chosen = keeping<DesktopBridge["agentPreferences"]["snapshot"]>();
  return {
    requestSettingSecret: async () => ({ ok: true, set: "key" }),
    platform: process.platform,
    machine: process.platform,
    inApp: true,
    served: APP_SERVED,
    windowState: { fullScreen: false },
    onWindowState: nothing,
    onSaved: nothing,
    quarkLogs: { read: async () => [], subscribe: nothing, write: async () => {} },
    confirmations: {
      snapshot: async () => [],
      subscribe: nothing,
      resolve: async () => ({ ok: false }),
    },
    onShowWaiting: nothing,
    onShowConversation: nothing,
    onFinished: nothing,
    onSound: nothing,
    notifications: {
      snapshot: async () => ({ unseen: [], allowed: {} }),
      subscribe: nothing,
      inFront: async () => {},
      seen: async () => {},
      allow: async () => {},
      onShow: nothing,
    },
    state: async () => ({
      quarks: [],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
    gluons: {
      search: async () => ({ ok: false, problem: { message: "offline" } }),
      watch: async () => {},
      retry: async () => {},
      onChange: nothing,
    },
    subscribe: nothing,
    call: async () => ({ ok: false, error: { message: "offline" } }),
    watch: async () => ({ ok: false, error: { message: "offline" } }),
    unwatch: async () => {},
    subscribeServices: nothing,
    folders: {
      list: async () => ({ path: "/", parent: null, home: "/", separator: "/", entries: [] }),
    },
    files: { receive: async ({ name }) => ({ path: `/received/${name}` }) },
    pickDirectory: async () => null,
    pickFile: async () => null,
    pickSaveFile: async () => null,
    pathOf: () => null,
    dictation: quietDictation,
    openPath: async () => {},
    readImage: async () => undefined,
    runShell: async () => {},
    web: {
      shortcuts: async () => {},
      onShortcut: nothing,
      shown: async () => {},
      take: async () => {},
      onFocusBack: nothing,
      onRecording: nothing,
    },
    loopback: {
      show: async () => {
        throw new Error("No views here");
      },
      check: async () => {},
      hide: async () => {},
      forward: async () => {
        throw new Error("No forwards here");
      },
      forwardEnds: () => new Promise(() => {}),
      unforward: async () => {},
    },
    pages: {
      show: async () => {
        throw new Error("No pages here");
      },
      drop: async () => {},
      onHeight: nothing,
      onWheel: nothing,
      onEscape: nothing,
    },
    showInFolder: async () => {},
    matterLog: { read: async () => [] },
    openExternal: async () => {},
    connectCommands: async () => [],
    seen: async () => {},
    presence: async () => {},
    setPermission: async () => {},
    quarks: { ...noQuarkChanges },
    marketplaces: noMarketplaceChanges,
    // A save a test gives is still told to the page once it resolves, as main
    // tells every page what it kept; one that rejects keeps nothing.
    appearance: {
      snapshot: look,
      onChange: looks.onChange,
      onAgentChange: nothing,
      setChangeLook: async () => {},
      ...appearance,
      save: async (next) => {
        await appearance?.save?.(next);
        looks.kept({ ...look, appearance: next });
      },
    },
    onboarding: {
      snapshot: ONBOARDED,
      onChange: progress.onChange,
      ...onboarding,
      save: async (next) => {
        await onboarding?.save?.(next);
        progress.kept(next);
      },
    },
    person: {
      snapshot: {},
      onChange: said.onChange,
      ...person,
      save: async (next) => {
        const kept = (await person?.save?.(next)) ?? next;
        said.kept(kept);
        return kept;
      },
    },
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      onChange: viewed.onChange,
      ...viewPreferences,
      save: async (next) => {
        await viewPreferences?.save?.(next);
        viewed.kept({ ok: true, preferences: next });
      },
      restoreDefaults: async () => {
        const restored = (await viewPreferences?.restoreDefaults?.()) ?? {
          ok: true as const,
          preferences: {},
        };
        viewed.kept(restored);
        return restored;
      },
    },
    agentPreferences: {
      snapshot: { ok: true, preferences: {} },
      onChange: chosen.onChange,
      ...agentPreferences,
      save: async (next) => {
        await agentPreferences?.save?.(next);
        chosen.kept({ ok: true, preferences: next });
      },
      restoreDefaults: async () => {
        const restored = (await agentPreferences?.restoreDefaults?.()) ?? {
          ok: true as const,
          preferences: {},
        };
        chosen.kept(restored);
        return restored;
      },
    },
    devices: {
      snapshot: async () => ({ ok: true, devices: [] }),
      reach: async () => ON,
      here: null,
      onChange: nothing,
      onPaired: nothing,
      onLinkSpent: nothing,
      onTurned: nothing,
      onPairAsked: nothing,
      link: async () => "https://computer.example.ts.net:4000/pair#token",
      serve: async () => ON,
      hideLink: async () => {},
      sheet: async () => {},
      endLink: async () => {},
      linkLeft: async () => null,
      onLink: () => () => {},
      unpair: async () => {},
      rename: async () => {},
    },
    computer: { id: HERE, name: "computer", icon: "desktop" },
    onComputer: nothing,
    computers: {
      snapshot: async () => ({ ok: true, computers: [] }),
      onChange: nothing,
      add: async () => {
        throw new Error("No computers here");
      },
      knock: async () => {
        throw new Error("No computers here");
      },
      knockAt: async () => {
        throw new Error("No computers here");
      },
      letIn: async () => {
        throw new Error("No computers here");
      },
      found: async () => ({ kind: "found", computers: [] }),
      onFound: nothing,
      onAddAsked: nothing,
      addShown: async () => {},
      addClosed: async () => {},
      addDeclined: async () => {},
      remove: async () => ({ there: "unpaired" }),
      turn: async () => {},
      ticket: async () => {
        throw new Error("No computers here");
      },
      behind: async () => null,
      named: async () => {},
      lost: async () => {},
      pressFor: async () => ({ kind: "current" }),
      update: async () => {
        throw new Error("No computers here");
      },
      rename: async (name) => ({ id: HERE, name, icon: "desktop" }),
      icon: async (icon) => ({ id: HERE, name: "computer", icon }),
    },
    updates: {
      snapshot: async () => ({ version: "2026.11.01.10", status: { kind: "off" } }),
      subscribe: nothing,
      applyReviewed: async () => true,
      download: async () => {},
      restart: async () => true,
      check: async () => ({
        matter: { version: "2026.11.01.10", status: { kind: "off" } },
        quarks: { installed: [], building: [], failed: [] },
        agent: null,
      }),
    } satisfies UpdatesBridge as UpdatesBridge,
    about: {
      commands: async () => ({
        binDir: "/home/user/.matter/bin",
        platform: process.platform,
        commands: [
          { name: "matter", status: "onPath", path: "/home/user/.matter/bin/matter" },
          { name: "matter-quark", status: "onPath", path: "/home/user/.matter/bin/matter-quark" },
        ],
      }),
      licences: async () => ({
        matterLicence: "MIT License\n\nCopyright (c) 2026 Matter contributors",
        packages: [],
      }),
      licenceText: async (id) => `Licence text for ${id}`,
      ...about,
    } satisfies AboutBridge,
    answerWindows: () => () => {},
    windows: { setSeeWindows: async () => {} },
    palette: noPalette,
    ...overrides,
  } as DesktopBridge;
}

/** No schedules, and none set. */
export const noSchedules: AgentBridge["schedules"] = {
  snapshot: async () => ({ schedules: [] }),
  subscribe: nothing,
  add: async () => ({ ok: false, problem: { message: "No schedules here" } }),
  update: async () => ({ ok: false, problem: { message: "No schedules here" } }),
  remove: async () => ({ ok: false, problem: { message: "No schedules here" } }),
  runNow: async () => ({ ok: false, problem: { message: "No schedules here" } }),
  continueAt: async () => ({ ok: false, problem: { message: "No schedules here" } }),
};

/** No forks, side questions or files, and drafts kept only in the window's
 * storage: a test of something else. */
export const noBranching: Pick<AgentBridge, "fork" | "side" | "files" | "keepDrafts"> = {
  keepDrafts: async () => {},
  fork: async () => ({ ok: false, problem: { message: "No forks here" } }),
  side: {
    open: async () => ({ ok: false, problem: { message: "No side questions here" } }),
    close: async () => ({ ok: true }),
  },
  files: {
    open: async () => ({ ok: false, problem: { message: "No files here" } }),
    find: async () => ({ ok: false, problem: { message: "No files here" } }),
  },
};

/** No palette entries, and none run. */
const noPalette: DesktopBridge["palette"] = {
  snapshot: async () => [],
  subscribe: nothing,
  run: async () => ({ ok: false, problem: { message: "No palette here" } }),
};

/** Nothing Stop gave back to take. */
export const noTakeBack: AgentBridge["takeBack"] = async () => ({
  ok: false,
  problem: { code: "MESSAGE_NOT_RETURNING", message: "Nothing to take back" },
});

/** No message of the person's to copy back. */
export const noCopyBack: AgentBridge["copyBack"] = async () => ({
  ok: false,
  problem: { code: "MESSAGE_NOT_FOUND", message: "Nothing to copy back" },
});

/** The agent's bridge with nothing to say: it takes requests, keeps no
 * attachments and opens none. */
export function agentBridge(overrides: Partial<AgentBridge> = {}): AgentBridge {
  return {
    request: async () => ({ ok: true }),
    options: async () => ({ ok: true, options: { options: [] } }),
    subscribe: nothing,
    view: async () => null,
    attach: async (source) => ({
      ok: false,
      name: source.name,
      message: "Not here",
    }),
    openAttachment: async () => ({ ok: true }),
    takeBack: noTakeBack,
    copyBack: noCopyBack,
    quarkAgents: { snapshot: async () => [], subscribe: nothing },
    quarkActivity: { snapshot: async () => [], subscribe: nothing },
    conversation: noConversation,
    act: async () => ({ ok: true }),
    draftTarget: async () => ({ kind: "matter" }),
    schedules: noSchedules,
    ...noBranching,
    apps: {
      open: async () => {
        throw new Error("No apps here");
      },
      show: async () => {
        throw new Error("No pages here");
      },
      call: async () => {
        throw new Error("No apps here");
      },
      close: async () => {},
      allowed: async () => [],
      onAllowed: () => () => {},
      revoke: async () => ({ ok: true }),
    },
    ...overrides,
  };
}

/** Another computer as the page holds it, live unless `state` says: `matter`
 * on the computer that bridge says it is. */
export const heldAs = (
  matter: DesktopBridge,
  agent?: AgentBridge,
  state: Connection["state"] = { kind: "live" },
): Connection => ({
  computer: matter.computer,
  matter,
  agent,
  base: `/computers/${matter.computer.id}`,
  state,
});

/** An agent at rest, on Claude, with nothing waiting. */
export const agentState = (more: Partial<AgentState> = {}): AgentState => ({
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
  ...more,
});
/** What an agent said in the turn `t1`. */
export const replied = (id: string, text: string): AgentEntry => ({
  kind: "reply",
  id,
  at: 1,
  turn: "t1",
  text,
});

/** No conversation to read: a test of something else. */
export const noConversation: AgentBridge["conversation"] = {
  snapshot: async () => ({ ok: false, problem: { message: "No conversation here" } }),
  earlier: async () => ({ ok: false, problem: { message: "No conversation here" } }),
  entries: async () => ({ ok: false, problem: { message: "No conversation here" } }),
  request: async () => ({ ok: false, problem: { message: "No conversation here" } }),
  news: () => () => {},
};

/**
 * Matter's agent's conversation as main serves it, from what the test says the
 * agent process reports: its view and its records. Each report reads whole, as
 * news of an agent opened again does: the store's numbering is
 * `agent-conversation.test.tsx`'s, and a message's place the journal's. A record
 * of words the window sent carries the ID the window minted for them, as the
 * journal's does, whatever ID the test gave it.
 */
export function matterConversation() {
  const journal = new Map<string, Entry>();
  let view: AgentView | null = null;
  let seq = 0;
  const listeners = new Set<(news: ConversationNews) => void>();
  const asked: AgentWindowRequest[] = [];
  const address = { kind: "matter" } as const;
  const minted = new Map<string, string>();
  const asSent = <E extends Entry>(entry: E): E =>
    entry.kind === "user" && minted.has(entry.text)
      ? { ...entry, id: minted.get(entry.text) as string }
      : entry;
  const read = (): ConversationRead => {
    const session = view?.session;
    if (!session)
      return { ok: false, problem: { code: "AGENT_NO_ENGINE", message: "No engine yet" } };
    const queued = session.queued.map(asSent);
    const entries = [...[...journal.values()].filter((entry) => !isQueued(entry)), ...queued];
    return {
      ok: true,
      address,
      snapshot: {
        seq,
        state: publicState(session, settledOf(session, entries), view?.engineChoice),
        entries: publicEntries(entries),
        feed: "f",
        last: 0,
        older: {},
      },
      asks: asksOf(session),
    };
  };
  const tell = () => {
    seq += 1;
    const now = read();
    if (!now.ok || !now.snapshot) return;
    for (const listener of listeners)
      listener({ type: "reopened", address, snapshot: now.snapshot, asks: now.asks });
  };
  const conversation: {
    asked: AgentWindowRequest[];
    answer(request: AgentWindowRequest): Promise<AgentControlResult>;
    group: AgentBridge["conversation"];
    view(next: AgentView | null): void;
    entries(entries: readonly Entry[], reset?: boolean): void;
  } = {
    asked,
    /** How main answers what the window asks; the test may change it. */
    answer: async () => ({ ok: true }),
    group: {
      snapshot: async () => read(),
      earlier: noConversation.earlier,
      entries: noConversation.entries,
      request: (_to, request) => {
        asked.push(request);
        if (request.op === "send") minted.set(request.text, request.id);
        return conversation.answer(request);
      },
      news: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    /** The agent process reports its view. */
    view(next: AgentView | null) {
      view = next;
      tell();
    },
    /** The agent process reports records: `reset` for the conversation whole. */
    entries(entries: readonly Entry[], reset = false) {
      if (reset) journal.clear();
      for (const entry of entries) keepEntry(journal, asSent(entry));
      tell();
    },
  };
  return conversation;
}

/** A box with nothing in it, over a conversation at rest. */
export const idleComposer = {
  conversation: "c",
  draft: EMPTY_DRAFT,
  onDraftChange: () => {},
  onSend: async () => {},
  running: false,
  onStop: async () => {},
  availability: { kind: "ready" as const },
};

/** What Matter's page gives the conversations it draws: nothing to offer
 * unless given. Its engines' reads are kept as the page keeps them: the
 * latest answer, and a failure beside the choices read before. */
export function conversationHost(host: Partial<ConversationHost> = {}): ConversationHost {
  const read = host.engineOptions ?? (async () => ({ options: [] }));
  const reads = new Map<AgentEngine, EngineRead>();
  const listeners = new Set<() => void>();
  const keep = (engine: AgentEngine, kept: EngineRead) => {
    reads.set(engine, kept);
    for (const listener of listeners) listener();
  };
  return {
    // The page's own computer as a test's window holds it: its agents are
    // whatever the test set as `window.matterAgent` when asked.
    connection: {
      computer: HERE,
      get agent() {
        return window.matterAgent;
      },
      get confirmations() {
        return window.matter?.confirmations;
      },
      base: "",
    },
    timeFormat: "system",
    allowed: false,
    allowedActions: () => null,
    openAllowed: () => {},
    openAgents: () => {},
    engines: () => undefined,
    engine: () => undefined,
    engineSetup: () => null,
    setupChanges: { subscribe: () => () => {}, get: () => undefined },
    accessChoice: () => null,
    ...host,
    engineOptions: async (engine, chosen) => {
      try {
        const options = await read(engine, chosen);
        keep(engine, { state: "ready", options });
        return options;
      } catch (error) {
        const problem = problemOf(error);
        const before = reads.get(engine);
        keep(
          engine,
          before?.state === "ready"
            ? { state: "ready", options: before.options, problem }
            : { state: "failed", problem },
        );
        throw error;
      }
    },
    engineReads: {
      get: (engine) => reads.get(engine),
      subscribe: (_engine, listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
  };
}

/** What Matter's page gives gluon lists and pickers: every gluon live under
 * its saved title unless `standing` says otherwise by ID, `found` each
 * quark's answer to a search, and the owner's box as its title. */
export function gluonHost(
  found: GluonRef[] = [],
  standing: Record<string, GluonShowing> = {},
): GluonHost & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    iconOf: () => "icon.svg",
    onIcons: () => () => {},
    watch(gluon, listener) {
      listener(standing[gluon.id] ?? { state: "live", title: gluon.title, needsYou: false });
      return () => {};
    },
    search(_query, _options, events) {
      const quarks = [...new Map(found.map((gluon) => [gluon.quark.installation, gluon.quark]))];
      events.asked(quarks.map(([, quark]) => ({ quark, icon: "icon.svg" })));
      for (const [installation, quark] of quarks)
        events.found({
          quark,
          icon: "icon.svg",
          gluons: found.filter((gluon) => gluon.quark.installation === installation),
          more: false,
        });
      events.off([]);
    },
    Box: ({ gluon }) => createElement("p", null, `The box of ${gluon.title}`),
    open: (gluon) => void opened.push(gluon.id),
    turnOn: async () => {},
    retry: async () => {},
  };
}

/** A window's bridge to a running host, as main is to the quarks. */
export function bridgeForHost(host: QuarkHost): DesktopBridge {
  return desktopBridge({
    state: async () => host.state,
    subscribe: (listener) => host.subscribe(listener),
    subscribeServices: (listener) =>
      host.subscribeServices((event) => listener(structuredClone(event))),
    watch: async (id, service, member, watch, run, input) =>
      host.watchForRun(id, service, member, watch, run, input),
    unwatch: async (id, watch) => host.unwatch(id, watch),
    call: async (quarkId, { run, ...call }, signal) => {
      try {
        return {
          ok: true,
          value: await host.callForRun(quarkId, structuredClone(call), signal, run),
        };
      } catch (error) {
        return { ok: false, error: failureOf(error) };
      }
    },
  });
}

/** Main's install channel, including the number of active listeners. */
export function installChannel(snapshot: DesktopBridge["quarks"]["snapshot"]) {
  const listeners = new Set<Parameters<DesktopBridge["quarks"]["subscribe"]>[0]>();
  return {
    quarks: {
      ...noQuarkChanges,
      snapshot,
      subscribe(listener: Parameters<DesktopBridge["quarks"]["subscribe"]>[0]) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    listening: () => listeners.size,
    push(value: Awaited<ReturnType<typeof snapshot>>) {
      for (const listener of listeners) listener(value);
    },
  };
}

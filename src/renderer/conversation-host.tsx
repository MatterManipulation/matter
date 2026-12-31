import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button } from "@matter/ui";
import { type ConversationHost, type EngineRead, quarkHue } from "@matter/ui/host";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ReactNode, useContext, useEffect, useMemo } from "react";
import { ACCESS_NAMES, ENGINE_CHOICES, engineSpec } from "../agent/engines.ts";
import type { AgentView } from "../agent/view.ts";
import { changesLook } from "../contract/look.ts";
import type { AgentEngine } from "../sdk/agents.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { failureError, problemOf } from "../sdk/errors.ts";
import {
  favouritesToggled,
  preference,
  rememberAgentChoice,
  toolCallsShown,
  withAutoCompactTarget,
  withPreference,
} from "../sdk/preferences.ts";
import { shellServing } from "../sdk/shell-hook.ts";
import { AccessChoiceAt, AccessChoiceHere } from "./AccessPicker.tsx";
import { AllowedActionsList, quarkActions } from "./AllowedActions.tsx";
import { type Device, lookOf } from "./bridges.ts";
import { onTick } from "./clock.ts";
import { commandKey } from "./command-key.ts";
import { type Connection, connectionOf } from "./connections.ts";
import { EngineSetupHere, engineReadiness, engineSetupShows } from "./EngineSetup.tsx";
import { firstUseReadiness } from "./first-use.ts";
import { framedPages } from "./framed-pages.ts";
import { McpAppFrame } from "./McpAppFrame.tsx";
import { WEB_PAGES_ON_THE_COMPUTER } from "./on-the-computer.tsx";
import { quarkToolIndex } from "./quark-tools.ts";
import type { SettingsTarget } from "./SettingsView.tsx";
import { SourceIcon } from "./SourceIcon.tsx";
import { agentViewOfAtom } from "./shell/agent.ts";
import { savedAppearanceAtom } from "./shell/appearance.ts";
import { dictationViewAtom } from "./shell/facts.ts";
import { computerStateAtom, quarksOfAtom } from "./shell/matter-state.ts";
import { personAtom } from "./shell/person.ts";
import {
  agentPreferencesAtom,
  keepAgentPreferencesAtom,
  viewPreferencesAtom,
} from "./shell/preferences.ts";
import { agentBridgeAtom, connectionsAtom } from "./shell/registry.tsx";
import { conversationOpensAtom, openSettingsAtom } from "./shell/settings.ts";
import { useRequest } from "./shell/use-request.ts";
import { CardOpener, QuarkCard } from "./ViewSlot.tsx";

/** A computer's installed quarks' tools by name, indexed again only when
 * one's title, quark, icon or `picturesFor` changes. */
const quarkToolsAtom = Atom.family((computer: string) =>
  Atom.withEquality(Atom.map(quarksOfAtom(computer), quarkToolIndex), Equal.equals),
);

/** Each engine's catalogue on a computer as this page's reads left it, by any
 * conversation there (`ConversationHost.engineReads`), with the order its read was
 * asked in: a read answers over the one kept only when it was asked after it. */
const engineReadAtom = Atom.family((_computer: string) =>
  Atom.family((_engine: AgentEngine) =>
    Atom.keepAlive(Atom.make<{ read: EngineRead; asked: number } | undefined>(undefined)),
  ),
);
/** Reads asked so far, in order. */
let readsAsked = 0;

/** What an engine needs before a conversation on `computer` takes a message,
 * as its one state says (`ConversationHost.engineReadiness`): its download
 * keeps every box on it waiting, and says so; its failed download, wherever it
 * was asked, is said by every conversation at rest on it, with Try again; one
 * resting without it says the person's send readies it. Every box asks it, and
 * what sends as a box does (`sendToMatter`). */
export const engineReadinessOn =
  (registry: AtomRegistry.AtomRegistry, computer: string): ConversationHost["engineReadiness"] =>
  (engine, state) => {
    const view = registry.get(agentViewOfAtom(computer));
    const bridge = registry.get(agentBridgeAtom(computer));
    return firstUseReadiness(
      engine,
      view?.engines[engine]?.firstUse,
      state,
      engineReadiness(view, engine, state),
      bridge ? () => void bridge.request({ type: "ready-engine", engine }) : undefined,
    );
  };

/** Why an engine's choices can't be read while Matter's agent isn't there. */
const AGENT_GONE = {
  code: "AGENT_UNAVAILABLE",
  message: "Matter's agents aren't running yet.",
  guidance: "Try again in a moment.",
};

/** An engine's choices on `connection`'s computer, read for any
 * conversation there and kept for all (`engineReadAtom`). */
async function readEngine(
  registry: AtomRegistry.AtomRegistry,
  connection: Connection,
  engine: AgentEngine,
  chosen: boolean,
) {
  const asked = ++readsAsked;
  const kept = engineReadAtom(connection.computer.id)(engine);
  const keep = (read: EngineRead) => {
    const now = registry.get(kept);
    if (!now || now.asked < asked) registry.set(kept, { read, asked });
  };
  const agent = connection.agent;
  const read = await (chosen ? agent?.options(engine, { chosen }) : agent?.options(engine))?.catch(
    (error: unknown) => ({ ok: false as const, problem: problemOf(error) }),
  );
  if (read?.ok) {
    keep({ state: "ready", options: read.options });
    return read.options;
  }
  // A failure keeps the choices read before, and says why beside them.
  const failed = read ? read.problem : AGENT_GONE;
  const before = registry.get(kept)?.read;
  keep(
    before?.state === "ready"
      ? { state: "ready", options: before.options, problem: failed }
      : { state: "failed", problem: failed },
  );
  throw failureError(failed);
}

/** Each engine's install, sign-in and readying, as Matter's agents last said. */
const setupOf = (view: AgentView | null) =>
  new Map(
    Object.entries(view?.engines ?? {}).map(([engine, each]) => [
      engine,
      `${each?.install.state === "installed" ? each.install.version : ""} ${each?.install.state} ${each?.identity?.signedIn} ${each?.firstUse?.state ?? "ready"}`,
    ]),
  );

/** Matter's agents answer an engine's choices from the catalogue they hold
 * and check its sign-in after (`heldFirst`): when what they say of an
 * engine's version, install or sign-in changes, each engine this page holds a read of
 * is read again, so its picker says Set up … or lists it again. */
function useReadsFollowSetup(registry: AtomRegistry.AtomRegistry, connection: Connection) {
  useEffect(() => {
    const view = agentViewOfAtom(connection.computer.id);
    const reads = engineReadAtom(connection.computer.id);
    let before = setupOf(registry.get(view));
    return registry.subscribe(view, (now) => {
      const setups = setupOf(now);
      for (const [engine, setup] of setups)
        if (
          before.has(engine) &&
          before.get(engine) !== setup &&
          registry.get(reads(engine as AgentEngine))
        )
          readEngine(registry, connection, engine as AgentEngine, false).catch(() => {});
      before = setups;
    });
  }, [registry, connection]);
}

/** Run shows on shell code blocks only while one running quark of the
 * computer runs them. */
const runsShellAtom = Atom.family((computer: string) =>
  Atom.map(quarksOfAtom(computer), (quarks) => shellServing(quarks).kind === "one"),
);

/**
 * The host of every conversation drawn for `connection`'s computer: what it
 * reads and does of that computer (its agents, their engines, access, stars
 * and last models, its quarks' tools, its allowed actions, pictures, shell
 * blocks and MCP Apps) goes through that connection, and what is the
 * device's (the view's preferences, the look, links) through the device.
 * `here` is whether that computer is this app's own: only there does an
 * engine's setup show, which that computer's desktop does; its links to
 * Settings open Settings at that computer. Dictation and agents' pages are
 * the app's own computer's, in any conversation of its window. It is the same
 * object while what it shows stays the same, so moving a window redraws no
 * conversation; what it does, it does with things as they are when asked.
 */
export function useConversationHost({
  device,
  connection,
  here,
  allowed,
}: {
  device: Device;
  connection: Connection;
  here: boolean;
  allowed: boolean;
}): ConversationHost {
  const computer = connection.computer.id;
  // How the person reads is the device's; the picker's stars and last
  // models are the conversation's own computer's, which its agents start on.
  const view = useAtomValue(viewPreferencesAtom) ?? {};
  const sendKey = preference(view, "send");
  const toolCalls = toolCallsShown(view, useAtomValue(personAtom(computer)));
  const wrapCode = preference(view, "wrapCode");
  const timeFormat = preference(view, "timeFormat");
  const agentPreferences = agentPreferencesAtom(computer);
  const agents = useAtomValue(agentPreferences) ?? {};
  const favourites = preference(agents, "favourites");
  const agentChoices = preference(agents, "agentChoices");
  const idleCompaction = preference(agents, "idleCompaction");
  const resume = preference(agents, "resume");
  const autoCompactTargets = preference(agents, "autoCompactTargets");
  const keep = useRequest(keepAgentPreferencesAtom(computer));
  const registry = useContext(RegistryContext);
  const own = useAtomValue(connectionsAtom).here?.matter;
  const ownDictation = own?.dictation;
  const ownPages = own?.pages;
  const there = connection.matter;
  const { agent } = connection;
  // Until the catalog changes, the host stays the same and conversations
  // keep the names they drew.
  const tools = useAtomValue(quarkToolsAtom(computer));
  const runsShell = useAtomValue(runsShellAtom(computer));
  // What main serves pages in beside their theme, as it has saved it: a
  // font previewed in a menu isn't main's yet.
  const { font, shape } = useAtomValue(savedAppearanceAtom);
  const pageLook = `${font} ${shape}`;
  useReadsFollowSetup(registry, connection);
  return useMemo((): ConversationHost => {
    // One function for every frame, so a frame's app lives as long as its document.
    const openLink = (url: string) => device.openExternal(url);
    /** A part of Matter's page, drawn in its registry wherever the
     * conversation is: a quark's window draws under its run's own (`bound`),
     * which holds none of Matter's agent. */
    const ofPage = (part: ReactNode) => (
      <RegistryContext.Provider value={registry}>{part}</RegistryContext.Provider>
    );
    const view = () => registry.get(agentViewOfAtom(computer));
    /** The conversation on `engine` failed to start as its program is too old. */
    const tooOld = (engine: AgentEngine) => {
      const conn = view()?.session?.connection;
      return (
        view()?.session?.engine === engine &&
        conn?.state === "failed" &&
        conn.problem.code === "ENGINE_TOO_OLD"
      );
    };
    /** Settings at the conversation's own computer, on `target`. */
    const settings = (target: SettingsTarget) =>
      registry.set(openSettingsAtom, { target, on: { computer } });
    const reads = engineReadAtom(computer);
    // Dictation is Matter's window's, its own computer's, writing into the
    // box here. A page on another device, or with no computer of its own,
    // has no mic.
    const dictation: Pick<ConversationHost, "dictation"> =
      device.inApp && ownDictation
        ? {
            dictation: {
              state: () => registry.get(dictationViewAtom),
              subscribe: (listener) => registry.subscribe(dictationViewAtom, listener),
              toggle: () => ownDictation.toggle(),
            },
          }
        : {};
    // An agent's page is a self-contained document, drawn by the pages of
    // Matter's window's own computer whatever computer the conversation is
    // on: their session loads nothing else (`Pages`). A page on another
    // device draws it in a sandboxed frame, served by the conversation's
    // computer (`framedPages`). Another computer's file an answer names
    // opens nowhere (`away`).
    const pages: Pick<ConversationHost, "pages"> =
      device.inApp && ownPages
        ? {
            pages: {
              show: (html, theme) => ownPages.show({ html, theme }),
              drop: (url) => void ownPages.drop(url),
              heights: (listener) => ownPages.onHeight(listener),
              wheels: (listener) => ownPages.onWheel(listener),
              escapes: (listener) => ownPages.onEscape(listener),
              look: pageLook,
            },
          }
        : !device.inApp && agent
          ? { pages: framedPages(agent.apps, there.served.apps, { font, shape }) }
          : {};
    const away: Pick<ConversationHost, "away"> =
      device.inApp && here
        ? {}
        : {
            away: {
              pages: here
                ? WEB_PAGES_ON_THE_COMPUTER
                : `Web pages show in Matter on ${connection.computer.name}.`,
            },
          };
    return {
      connection: {
        computer,
        name: connection.computer.name,
        agent,
        confirmations: there.confirmations,
        base: connection.base,
      },
      sourceIcon: (source) => ofPage(<SourceIcon source={source} />),
      timeFormat,
      toolCalls,
      wrapCode,
      allowed,
      allowedActions: (close) =>
        ofPage(
          <AllowedHere
            computer={computer}
            bridge={there}
            onSetUp={(quark, tab, row) => {
              close();
              settings({ quark, tab, ...(row ? { row } : {}) });
            }}
          />,
        ),
      openAllowed: () => settings({ page: "allowed" }),
      openAgents: (engine) => settings({ page: "agent", ...(engine ? { setting: engine } : {}) }),
      openCompactionSettings: (setting) => settings({ page: "agent", setting }),
      openResumeSettings: () => settings({ page: "agent", setting: "resume" }),
      resumeMode: resume,
      idleCompaction,
      autoCompactTarget: {
        get: (engine) => autoCompactTargets.find((entry) => entry.engine === engine)?.tokens,
        set: (engine, tokens) => {
          const now = registry.get(agentPreferences);
          if (now) void keep(withAutoCompactTarget(now, engine, tokens));
        },
      },
      // The model and effort a picker remembers are the conversation's own
      // computer's (its agents' preferences, through its connection): its
      // agents start on its own last picks (`startingChoices`).
      agentChoices: {
        get: (engine) => agentChoices.find((entry) => entry.engine === engine)?.choices,
        remember: (engine, id, value) => {
          const now = registry.get(agentPreferences);
          if (now) void keep(rememberAgentChoice(now, engine, id, value));
        },
      },
      favourites: {
        list: favourites,
        // On the preferences as they are when pressed, not as this host was made.
        toggle: (favourite) => {
          const now = registry.get(agentPreferences);
          if (!now) return;
          const next = favouritesToggled(preference(now, "favourites"), favourite);
          void keep(withPreference(now, "favourites", next));
        },
      },
      engines: () => ENGINE_CHOICES,
      engine: () => view()?.session?.engine,
      engineOptions: (engine, read) =>
        readEngine(registry, connection, engine, read?.chosen === true),
      engineReads: {
        get: (engine) => registry.get(reads(engine))?.read,
        subscribe: (engine, listener) => registry.subscribe(reads(engine), listener),
      },
      engineSetup: (engine, state) =>
        engine === undefined
          ? ofPage(
              <section className="conversation-setup-line" aria-label="Choose an agent">
                <span>No agent chosen yet</span>
                <Button size="sm" onClick={() => registry.set(conversationOpensAtom, { computer })}>
                  Choose an agent
                </Button>
              </section>,
            )
          : !engineSetupShows(view(), engine, state)
            ? null
            : here
              ? ofPage(
                  <EngineSetupHere
                    engine={engine}
                    connection={state}
                    openExternal={(url) => void device.openExternal(url)}
                  />,
                )
              : // Setting an engine up is done on its computer's desktop.
                ofPage(
                  <section className="conversation-setup-line" aria-label="Set up this agent">
                    <span>{`Set this agent up in Matter on ${connection.computer.name}.`}</span>
                  </section>,
                ),
      engineReadiness: engineReadinessOn(registry, computer),
      tooOld,
      ...(here
        ? {
            signInAction: (engine) => {
              if (engineSpec(engine).signIn.kind !== "command") return undefined;
              const shown = view()?.engines[engine];
              if (shown?.signIn.state === "running") return undefined;
              if (shown?.program.by === "person" && shown.program.older?.tooOld) return undefined;
              // A download that failed isn't a sign-in's to mend.
              if (shown?.firstUse?.state === "failed") return undefined;
              if (tooOld(engine)) return undefined;
              const bridge = registry.get(agentBridgeAtom(computer));
              return bridge ? () => void bridge.request({ type: "sign-in", engine }) : undefined;
            },
          }
        : {}),
      setupChanges: {
        subscribe: (listener) => registry.subscribe(agentViewOfAtom(computer), listener),
        get: view,
      },
      ...dictation,
      ...pages,
      ...away,
      send: { key: sendKey, command: commandKey(device.platform).held },
      accessChoice: () =>
        ofPage(here ? <AccessChoiceHere /> : <AccessChoiceAt connection={connection} />),
      access: () => {
        const access = view()?.access;
        return access ? { value: access, name: ACCESS_NAMES[access] } : undefined;
      },
      image: async (src, owner) =>
        blobOf(await there.readImage({ src, ...(owner ? { owner } : {}) })),
      toolImage: async (image, owner) => blobOf(await there.readImage({ image, owner })),
      card: (card) => <QuarkCard card={card} />,
      cardOpener: (card, opened) => <CardOpener card={card} opened={opened} />,
      ...(runsShell
        ? {
            // The refusal arrives as data: a conversation reads it as the coded failure it is.
            runShell: (code, owner) =>
              there.runShell(code, owner).catch((error: unknown) => {
                throw failureError(problemOf(error));
              }),
          }
        : {}),
      ...(agent
        ? {
            app: (call, owner) => (
              <McpAppFrame
                call={call}
                owner={owner}
                apps={agent.apps}
                documents={there.served.apps}
                openLink={openLink}
              />
            ),
          }
        : {}),
      quarks: {
        icon: (installation) =>
          registry.get(quarksOfAtom(computer)).find((quark) => quark.installation === installation)
            ?.iconUrl,
        senderIcon: (id) =>
          registry.get(quarksOfAtom(computer)).find((quark) => quark.manifest.id === id)?.iconUrl,
        hue: (installation) => {
          const quark = registry
            .get(quarksOfAtom(computer))
            .find((quark) => quark.installation === installation);
          return quark && quarkHue(quark.manifest.title);
        },
        tool: (name) => tools.get(name),
      },
      computerIcon: (id) => connectionOf(registry.get(connectionsAtom), id)?.computer.icon,
      tick: onTick,
      ...(device.kept ? { kept: device.kept.of(computer) } : {}),
    };
  }, [
    timeFormat,
    toolCalls,
    wrapCode,
    favourites,
    agentChoices,
    idleCompaction,
    resume,
    autoCompactTargets,
    agentPreferences,
    keep,
    allowed,
    registry,
    device,
    ownDictation,
    ownPages,
    connection,
    computer,
    there,
    agent,
    here,
    tools,
    sendKey,
    runsShell,
    font,
    shape,
    pageLook,
  ]);
}

/** A picture main read, whole, for the page to draw. */
const blobOf = (read: { type: string; bytes: Uint8Array } | undefined) =>
  read ? new Blob([new Uint8Array(read.bytes)], { type: read.type }) : undefined;

/** The allowed actions as the key under a conversation opens them, as main
 * says they are now: each switch makes the request Settings → Allowed
 * actions makes, over main's trusted IPC, with the revision its row shows. */
function AllowedHere({
  computer,
  bridge,
  onSetUp,
}: {
  computer: string;
  /** The computer's bridge, whose grants these are. */
  bridge: DesktopBridge;
  onSetUp(quark: string, tab: string, row?: string): void;
}) {
  const state = AsyncResult.getOrElse(useAtomValue(computerStateAtom(computer)), () => null);
  if (!state) return null;
  return (
    <AllowedActionsList
      seeWindows={state.permissions.seeWindows}
      changeLook={changesLook(state.permissions)}
      quarks={quarkActions(state.quarks, state.permissions.installations)}
      onSeeWindows={(on) => bridge.windows.setSeeWindows(on)}
      onChangeLook={(on) => lookOf(bridge).setChangeLook(on)}
      onPermission={(installation, revision, id, on) =>
        bridge.setPermission(installation, revision, id, on)
      }
      onSetUp={onSetUp}
    />
  );
}

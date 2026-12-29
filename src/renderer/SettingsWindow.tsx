import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { ListState, ProblemNotice, useInHand } from "@matter/ui";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ReactNode, useEffect } from "react";
import { changesLook } from "../contract/look.ts";
import type { Appearance } from "../sdk/appearance.ts";
import type { DesktopBridge, ShownConversation } from "../sdk/desktop.ts";
import { preference } from "../sdk/preferences.ts";
import { downLine } from "../sdk/quark-standing.ts";
import { WaitingLine } from "../ui/waiting.tsx";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";
import { AgentSettings } from "./AgentSettings.tsx";
import { AllowedActionsPage, quarkActions } from "./AllowedActions.tsx";
import { AppearancePanel } from "./AppearancePanel.tsx";
import { AwayWindow, NoComputerWindow } from "./AwayWindow.tsx";
import type { BackgroundCatalogue } from "./backgrounds.tsx";
import { aboutOf, integrationsOf, lookOf, skillsOf, updatesOf } from "./bridges.ts";
import { commandKey } from "./command-key.ts";
import { type Connection, connectionOf, NO_PLACED_STATE } from "./connections.ts";
import { DictationSettings } from "./dictation/DictationSettings.tsx";
import { OVERVIEW_TAB, toastError } from "./QuarkPage.tsx";
import { QuarksPanel } from "./QuarksPanel.tsx";
import { useSeenQuark } from "./SeenQuarks.tsx";
import { LICENCES, partOf, SettingsView } from "./SettingsView.tsx";
import { AboutSettings } from "./settings/AboutSettings.tsx";
import { ChatSettings } from "./settings/ChatSettings.tsx";
import { ConnectionsPage } from "./settings/connections/ConnectionsPage.tsx";
import { GeneralSettings } from "./settings/GeneralSettings.tsx";
import { Integrations } from "./settings/Integrations.tsx";
import { SchedulesSettings } from "./settings/SchedulesSettings.tsx";
import { SettingsPart } from "./settings/Setting.tsx";
import { useSettingsHeadComputer } from "./settings/SettingsComputer.tsx";
import { ShortcutsSettings } from "./settings/ShortcutsSettings.tsx";
import { SkillsSettings } from "./settings/SkillsSettings.tsx";
import { factsAtom } from "./shell/computers.ts";
import { NOWHERE } from "./shell/connection.tsx";
import { dictationAtom, updatesAtom } from "./shell/facts.ts";
import { refusal } from "./shell/main.ts";
import { shownStateAtom } from "./shell/matter-state.ts";
import { personAtom } from "./shell/person.ts";
import { viewPreferencesAtom } from "./shell/preferences.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import {
  type OpensOn,
  openSettingsAtom,
  SHOWN_NOW,
  settingsChosenAtom,
  settingsComputerAtom,
  settingsTargetAtom,
} from "./shell/settings.ts";
import { settingsHeldAtom } from "./shell/unsaved.ts";
import { playSound } from "./sounds.ts";
import { useRestartThere } from "./Updates.tsx";
import { YouSettings } from "./YouSettings.tsx";

/** What Settings takes from Matter's page: what the page holds itself. */
interface SettingsProps {
  /** Settings' window is on screen. */
  shown: boolean;
  appearance: Appearance;
  changeAppearance(next: Appearance, live?: boolean): void;
  /** Paints a look without saving it, as Appearance's menus show their
   * choices; null paints the saved one again. */
  previewAppearance(next: Appearance | null): void;
  backgrounds: BackgroundCatalogue;
  /** Plays its computer's first open again: none on a device with no
   * computer of its own, which has no first open. */
  replayOnboarding?: (() => void) | undefined;
  /** Asks Matter's conversation on the computer asked to fix `problem`. */
  askToFix(problem: string, on: OpensOn): void;
  /** Opens Matter's conversation on the computer asked, `draft` in its box. */
  askMatter(on: OpensOn, draft?: string): void;
  /** How to take Matter's update: no `apply` in a page on another device. */
  updating: {
    apply?: () => void;
    review(computer: string, ids: readonly string[]): void;
    check(): void;
    download(): void;
  };
  /** Opens a conversation on `computer`, as a schedule's row does. */
  showConversation(conversation: ShownConversation, computer: string): void;
}

/**
 * Matter's Settings window, at one computer (`settingsComputerAtom`): the
 * one it fell to is kept as chosen, so no page changes computer under the
 * person. Its pages, sheets and forms are that computer's, made anew when
 * another is chosen: nothing typed for one computer reaches another. They
 * are drawn in that computer's scope (`scope`) while the page holds it.
 */
export function SettingsWindow({
  scope,
  ...props
}: SettingsProps & {
  /** What a computer's parts are drawn in: its connection reaches them. */
  scope(connection: Connection, part: ReactNode): ReactNode;
}) {
  const on = useAtomValue(settingsComputerAtom);
  const chosen = useAtomValue(settingsChosenAtom);
  const choose = useAtomSet(settingsChosenAtom);
  useEffect(() => {
    if (on !== null && on !== chosen) choose(on);
  }, [on, chosen, choose]);
  const held = useAtomValue(connectionsAtom);
  const connection = (on === null ? undefined : connectionOf(held, on)) ?? null;
  const pages = (
    <SettingsPages key={on ?? NOWHERE} computer={on} connection={connection} {...props} />
  );
  return connection ? scope(connection, pages) : pages;
}

/**
 * Settings' pages, each reading what it shows from the page's atoms. The
 * device's (`DEVICE_PAGES`) are drawn from the device; every other is one
 * computer's (`computer`), drawn through its connection, and says where that
 * computer stands, with what to check, while the page doesn't hold it.
 */
function SettingsPages({
  computer: on,
  connection,
  shown,
  appearance,
  changeAppearance,
  previewAppearance,
  backgrounds,
  replayOnboarding,
  askToFix,
  askMatter,
  updating,
  showConversation,
}: SettingsProps & {
  /** The computer whose pages these are, by its ID: none with none to draw them for. */
  computer: string | null;
  /** Its connection, its facts and acts go through: none while it is away. */
  connection: Connection | null;
}) {
  const device = useAtomValue(deviceAtom);
  const computer = on ?? NOWHERE;
  const person = useAtomValue(personAtom(computer));
  const here = useAtomValue(connectionsAtom).here;
  /** Whether these are the page's own computer's pages, whose update its own window takes. */
  const own = here === connection;
  // Appearance is the device's: on a computer, its own quarks bring its themes.
  const hereState = AsyncResult.getOrElse(
    useAtomValue(shownStateAtom(here?.computer.id ?? NOWHERE)),
    () => null,
  );
  // What its pages ask of Matter, and the pages they open, are the computer's they are for.
  const at: OpensOn = on === null ? SHOWN_NOW : { computer: on };
  const others = useSettingsHeadComputer() !== null;
  const askOn = (draft?: string) => askMatter(at, draft);
  const readResult = useAtomValue(shownStateAtom(computer));
  const read = AsyncResult.getOrElse(readResult, () => null);
  const readRefusal = connection ? refusal(readResult) : undefined;
  const dictation = useAtomValue(dictationAtom);
  const view = useAtomValue(viewPreferencesAtom);
  const matterUpdates = useAtomValue(updatesAtom(computer));
  const reach = useAtomValue(factsAtom)[computer]?.reach;
  const restartThere = useRestartThere({
    computer: connection?.computer,
    // Back on a version this page can't talk to, it has restarted.
    away: connection?.state.kind === "away" && reach?.kind !== "outdated",
    view: matterUpdates,
    // Matter's window restarts other computers through its Updates sheet.
    updates: connection && !device?.inApp ? updatesOf(connection.matter) : undefined,
  });
  const settingsTarget = useAtomValue(settingsTargetAtom);
  useSeenQuark("quark" in settingsTarget ? settingsTarget.quark : undefined);
  const navigateSettings = useAtomSet(settingsTargetAtom);
  const holdSettings = useAtomSet(settingsHeldAtom);
  const showSettings = useAtomSet(openSettingsAtom);
  const hand = useInHand();
  /** The page over the page Settings is at, in the hand. */
  const over = hand ? partOf(settingsTarget)?.part : undefined;
  if (!device) return null;
  // Never blank the Settings window while a computer's state loads or fails:
  // keep the sidebar, switcher, and device pages live, and show loading/error
  // inside computer-scoped pages that need state.
  const state = connection ? (read ?? NO_PLACED_STATE) : NO_PLACED_STATE;
  const bridge = connection?.matter;
  const agentBridge = connection?.agent;
  /** Where the computer stands and what to check, or that none is connected. */
  const away = on === null ? <NoComputerWindow /> : <AwayWindow computer={on} />;
  /** In place of a page of the computer's: `away` while the page doesn't hold
   * it, then that its state was refused or is being read. None once there is
   * one to draw. */
  const instead = !bridge ? (
    away
  ) : readRefusal ? (
    <ListState>
      <ProblemNotice problem={readRefusal} />
    </ListState>
  ) : read === null ? (
    <WaitingLine>Loading…</WaitingLine>
  ) : undefined;
  /** A page of the computer's: drawn while Settings holds its connection and state. */
  const ofComputer = (page: (bridge: DesktopBridge) => ReactNode) =>
    instead ?? (bridge && page(bridge));
  const quarks = state.quarks.filter((quark) => quark.enabled);
  const showQuark = (quarkId: string, tab?: string, row?: string) =>
    showSettings({ target: { quark: quarkId, tab, row }, on: at });
  const openExternal = (url: string) => void device.openExternal(url);
  /** The allowed actions, which only Matter's window changes, for the person. */
  const setSeeWindows = (on: boolean) => void bridge?.windows.setSeeWindows(on).catch(toastError);
  const setChangeLook = (on: boolean) =>
    void (bridge && lookOf(bridge).setChangeLook(on).catch(toastError));
  // A refusal is said in its row, or in a toast once its row is gone (`useAllowedChanges`).
  const setPermission = async (
    installation: string,
    revision: string,
    permission: string,
    on: boolean,
  ) => bridge?.setPermission(installation, revision, permission, on);
  return (
    <SettingsView
      shown={shown}
      computer={computer}
      connection={connection}
      instead={instead}
      appearance={appearance}
      changeAppearance={changeAppearance}
      onAsk={askOn}
      onAskToFix={(problem) => askToFix(problem, at)}
      panels={{
        general: (
          <GeneralSettings onSound={() => playSound("finished")}>
            <SettingsPart id="shortcuts">
              <ShortcutsSettings
                command={commandKey(device.platform)}
                available={view !== undefined}
                found={
                  "page" in settingsTarget && settingsTarget.command
                    ? { key: settingsTarget.command, at: settingsTarget.at ?? 0 }
                    : undefined
                }
              />
            </SettingsPart>
          </GeneralSettings>
        ),
        chat: <ChatSettings command={commandKey(device.platform)} codes={person.codes} />,
        schedules: ofComputer(() => (
          <SchedulesSettings
            quarks={state.quarks}
            clock={{ format: preference(view ?? {}, "timeFormat") }}
            // A schedule's conversation is on the computer that keeps it.
            onOpen={(conversation) => showConversation(conversation, computer)}
          />
        )),
        you: ofComputer(() => <YouSettings />),
        appearance: (
          <AppearancePanel
            backgrounds={backgrounds}
            quarks={hereState?.quarks ?? []}
            // The quarks that bring the device's themes are its own computer's.
            onOpenQuark={(id) =>
              showSettings({
                target: { quark: id, tab: OVERVIEW_TAB },
                on: here ? { computer: here.computer.id } : SHOWN_NOW,
              })
            }
            onChange={changeAppearance}
            onPreview={previewAppearance}
            {...(replayOnboarding ? { onReplay: replayOnboarding } : {})}
          />
        ),
        agent: ofComputer((bridge) => {
          const lists = integrationsOf(bridge);
          return (
            <AgentSettings
              openExternal={openExternal}
              connectCommands={bridge.connectCommands}
              {...(hand
                ? { paged: { at: over, open: (part) => navigateSettings({ page: "agent", part }) } }
                : {})}
              integrations={(engine, ready, status) =>
                lists ? (
                  <Integrations
                    engine={engine}
                    bridge={lists}
                    computer={connection?.computer.name ?? "this computer"}
                    openExternal={(url) => device.openExternal(url)}
                    shown={shown}
                    ready={ready}
                    status={status}
                  />
                ) : (
                  <div className="integrations-results">
                    {status(undefined, null)}
                    <ListState>
                      Update Matter on {connection?.computer.name ?? "this computer"} to see its
                      connectors here.
                    </ListState>
                  </div>
                )
              }
            />
          );
        }),
        dictation: here ? (
          <DictationSettings
            bridge={here.matter.dictation}
            state={dictation}
            platform={device.platform}
          />
        ) : (
          away
        ),
        connections: (
          <ConnectionsPage
            roster={device.computers}
            at={{ computer: on, devices: bridge?.devices, away }}
            openExternal={openExternal}
            onAsk={askOn}
          />
        ),
        allowed: ofComputer(() => (
          <AllowedActionsPage
            seeWindows={state.permissions.seeWindows}
            onSeeWindows={setSeeWindows}
            changeLook={changesLook(state.permissions)}
            onChangeLook={setChangeLook}
            {...(agentBridge ? { apps: agentBridge.apps } : {})}
            quarks={quarkActions(state.quarks, state.permissions.installations)}
            onPermission={setPermission}
            onOpenQuark={showQuark}
            onQuarks={() => navigateSettings({ page: "quarks" })}
          />
        )),
        skills: ofComputer((matter) => (
          <SkillsSettings
            // Another computer's has nothing of this one's open or ticked.
            key={on}
            skills={skillsOf(matter)}
            quarks={state.quarks}
            shown={shown}
            others={others}
            opened={"page" in settingsTarget ? settingsTarget.skill : undefined}
            onOpen={(skill) =>
              showSettings({
                on: at,
                target: skill ? { page: "skills", skill } : { page: "skills" },
              })
            }
            onAsk={askOn}
            onShowFiles={(path) => matter.showInFolder(path)}
            onOpenQuark={(id) => showQuark(id, OVERVIEW_TAB)}
            openExternal={openExternal}
            onUnsaved={holdSettings}
          />
        )),
        quarks: ofComputer((bridge) => (
          <QuarksPanel
            quarks={bridge.quarks}
            openable={state.quarks.map((quark) => quark.manifest.id)}
            down={Object.fromEntries(
              quarks.flatMap((quark) => {
                const line = downLine(quark);
                return line ? [[quark.manifest.id, line]] : [];
              }),
            )}
            onOpen={showQuark}
            onAsk={askOn}
            openExternal={openExternal}
            reviewUpdates={(ids) => updating.review(computer, ids)}
          />
        )),
        about: ofComputer((matter) => (
          <>
            <AboutSettings
              updates={matterUpdates}
              applying={restartThere.restarting}
              onCheck={async () => updating.check()}
              // Its own window takes any update; a page with no window, only a restart.
              {...(updating.apply && own
                ? { onApply: updating.apply }
                : restartThere.restart
                  ? { onApply: restartThere.restart }
                  : {})}
              // Another computer's download page opens here, as any link does.
              onDownload={own ? updating.download : () => openExternal(downloadPage(MATTER_SITE))}
              about={aboutOf(matter)}
              inApp={device.inApp}
              own={own}
              computerName={connection?.computer.name}
              openExternal={openExternal}
              onAsk={askOn}
              {...(hand
                ? {
                    licences: {
                      shown: over === LICENCES,
                      show: (shown) =>
                        navigateSettings({ page: "about", ...(shown ? { part: LICENCES } : {}) }),
                    },
                  }
                : {})}
            />
            {restartThere.modal}
          </>
        )),
      }}
    />
  );
}

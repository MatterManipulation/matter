import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { Button, ListState, SettingsCard, SidebarLayout, useInHand, WindowDock } from "@matter/ui";
import { WindowFrameContext } from "@matter/ui/host";
import { type ReactNode, useContext, useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";
import { ENGINE_CHOICES, isEngineId } from "../agent/engines.ts";
import { changesLook } from "../contract/look.ts";
import type { Appearance } from "../sdk/appearance.ts";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { standingWords } from "../sdk/quark-standing.ts";
import { ROWS_TAB } from "../sdk/setup.ts";
import { shortcutLabel } from "../sdk/shortcuts.ts";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { WaitingLine } from "../ui/waiting.tsx";
import { lookOf } from "./bridges.ts";
import type { Connection } from "./connections.ts";
import { quarkStanding } from "./matter-status.tsx";
import { firstNeed, QuarkPage, type QuarkStatus, toastError } from "./QuarkPage.tsx";
import { QuarkUpdateNotice } from "./QuarkUpdate.tsx";
import type { Runtime } from "./quark-runtime.tsx";
import {
  DEVICE_PAGES,
  GROUP_TITLES,
  pageLabel,
  pageShown,
  SETTINGS_PAGES,
  type SettingId,
  type SettingsHit,
  type SettingsPage,
  type SettingValues,
} from "./settings/catalog.ts";
import { PAGE_ICONS } from "./settings/page-icons.tsx";
import { QuarkFacts } from "./settings/QuarkOverview.tsx";
import { ExtraDefaults, useQuarkSettings } from "./settings/QuarkSettings.tsx";
import { RemoveQuark } from "./settings/RemoveQuark.tsx";
import {
  PageComputerContext,
  PageOwnerContext,
  SettingsPane,
  SettingsStateContext,
} from "./settings/Setting.tsx";
import { SettingsComputer, useSettingsHeadComputer } from "./settings/SettingsComputer.tsx";
import { SettingsList } from "./settings/SettingsList.tsx";
import { SettingsSearch } from "./settings/SettingsSearch.tsx";
import {
  type OpenedSkill,
  SkillHeading,
  SkillPanel,
  skillHeadingWords,
} from "./settings/skill-parts.tsx";
import { savedAppearanceAtom } from "./shell/appearance.ts";
import { useOnTheComputer } from "./shell/connection.tsx";
import { dictationAtom, quarkChangesAtom } from "./shell/facts.ts";
import { matterAtom } from "./shell/matter-state.ts";
import {
  agentPreferencesAtom,
  keepAgentPreferencesAtom,
  keepViewPreferencesAtom,
  restoreAgentPreferencesAtom,
  restoreViewPreferencesAtom,
  viewPreferencesAtom,
} from "./shell/preferences.ts";
import { connectionsAtom, deviceAtom } from "./shell/registry.tsx";
import { runtimesAtom } from "./shell/runtimes.ts";
import { settingsTargetAtom } from "./shell/settings.ts";
import { settingsHeldAtom } from "./shell/unsaved.ts";
import { useRequest } from "./shell/use-request.ts";
import { useShortcutRegistry } from "./shortcuts/use-shortcuts.tsx";
import { SidebarPicks } from "./sidebar-picks.tsx";

/** Where Settings is: one of its own pages, at a setting a search or the
 * palette picked (`at`, new for each pick), or a quark's page, on a tab. */
export type SettingsTarget =
  | {
      page: SettingsPage;
      setting?: SettingId;
      command?: string;
      at?: number;
      /** Settings → Connections opens this computer's Pair again, as its card's does. */
      pairAgain?: string;
      /** Settings → Skills opens this skill in its page. */
      skill?: OpenedSkill;
      /** In the hand, a page over this one: an agent's over Providers
       * (its ID, or "general"), or About's licences (`LICENCES`). */
      part?: string;
    }
  | { quark: string; tab?: string; row?: string; at?: number };

/** About's licences, as a page over it in the hand (`SettingsTarget.part`). */
export const LICENCES = "licences";

/** The page over `target`'s in the hand, one a search's pick is on included. */
export function partOf(target: SettingsTarget): { part: string; name: string } | undefined {
  if (!("page" in target)) return undefined;
  const { page, part, setting } = target;
  if (page === "about" && part === LICENCES) return { part, name: "Open-source licences" };
  if (page !== "agent") return undefined;
  const shown =
    part ?? (setting === undefined ? undefined : isEngineId(setting) ? setting : "general");
  if (shown === undefined) return undefined;
  const engine = ENGINE_CHOICES.find(({ id }) => id === shown);
  return { part: shown, name: engine?.name ?? "All agents" };
}

/** Where a search's pick goes. */
const targetOf = (hit: SettingsHit): SettingsTarget =>
  hit.kind === "setting"
    ? { page: hit.setting.page, setting: hit.setting.id }
    : hit.kind === "row"
      ? { quark: hit.quark, tab: ROWS_TAB, row: hit.key }
      : hit.kind === "command"
        ? { page: "general", command: hit.key }
        : hit.kind === "page"
          ? { page: hit.page }
          : { quark: hit.quark };

/** A quark's standing: as the menu says it until it runs, then what it still needs set up. */
function quarkStatus(quark: QuarkDescriptor, runtime: Runtime | undefined): QuarkStatus {
  const standing = quarkStanding(quark, runtime);
  if (standing.state !== "ready")
    return {
      label: standing.summary,
      ...(standing.tone === "danger" ? { tone: "danger" as const } : {}),
    };
  const setup = firstNeed(quark);
  return setup
    ? { tone: "warn", label: setup.need.label }
    : { tone: "ok", label: standing.summary };
}

export function SettingsView({
  shown,
  computer,
  connection,
  instead,
  panels,
  appearance,
  changeAppearance,
  onAsk,
  onAskToFix,
}: {
  /** Settings is on screen: not minimized, nor behind another tab or a zoomed window. */
  shown: boolean;
  /** The computer Settings is at, by its ID: `NOWHERE` with none. */
  computer: string;
  /** Its connection: none while it is away or none is connected, when
   * only the device's pages show anything. */
  connection: Connection | null;
  /** In place of the computer's quark pages: where it stands while it is
   * away, or why its state isn't read. None once there is one to draw. */
  instead: ReactNode;
  /** Each of Settings' own pages, by its place. */
  panels: Record<SettingsPage, ReactNode>;
  /** The look the page paints: a preview's while one shows. */
  appearance: Appearance;
  changeAppearance(next: Appearance): void;
  /** Opens Matter's conversation on the computer, `draft` in its box. */
  onAsk(draft: string): void;
  onAskToFix(problem: string): void;
}) {
  const bridge = connection?.matter;
  const here = useAtomValue(connectionsAtom).here;
  const device = useAtomValue(deviceAtom);
  const view = useAtomValue(viewPreferencesAtom);
  const keepView = useRequest(keepViewPreferencesAtom);
  const restoreView = useRequest(restoreViewPreferencesAtom);
  const agents = useAtomValue(agentPreferencesAtom(computer));
  const keepAgents = useRequest(keepAgentPreferencesAtom(computer));
  const restoreAgents = useRequest(restoreAgentPreferencesAtom(computer));
  const dictation = useAtomValue(dictationAtom);
  const matter = useAtomValue(matterAtom(computer));
  const runtimes = useAtomValue(runtimesAtom);
  const target = useAtomValue(settingsTargetAtom);
  const onNavigate = useAtomSet(settingsTargetAtom);
  const leaving = useAtomValue(settingsHeldAtom);
  const quarks = matter?.quarks ?? [];
  // Dictation is a computer's own window's: listed, found and offered only there.
  const onTheComputer = useOnTheComputer();
  /** What every setting with a default reads, from the stores that keep them. */
  const values: SettingValues = {
    view,
    agents,
    appearance: useAtomValue(savedAppearanceAtom),
    dictationKey: onTheComputer && "choice" in dictation.key ? dictation.key.choice : undefined,
    seeWindows: matter?.permissions.seeWindows,
    changeLook: matter ? changesLook(matter.permissions) : undefined,
  };
  /** A row's Reset or Restore defaults: each store whose value changes saves.
   * A half of the preferences that couldn't be read gets the defaults written
   * over it, as the person chose them in Restore defaults; each half on its own. */
  const applySettings = (next: SettingValues) => {
    if (next.view && !values.view) void restoreView();
    else if (next.view && next.view !== values.view) void keepView(next.view);
    if (next.agents && !values.agents) void restoreAgents();
    else if (next.agents && next.agents !== values.agents) void keepAgents(next.agents);
    // Against the look painted, not the saved one the rows read.
    if (next.appearance !== appearance) changeAppearance(next.appearance);
    if (onTheComputer && next.dictationKey && next.dictationKey !== values.dictationKey)
      void here?.matter.dictation.setKey(next.dictationKey).catch(toastError);
    if (next.seeWindows !== undefined && next.seeWindows !== values.seeWindows)
      void bridge?.windows.setSeeWindows(next.seeWindows).catch(toastError);
    if (next.changeLook !== undefined && next.changeLook !== values.changeLook)
      void (bridge && lookOf(bridge).setChangeLook(next.changeLook).catch(toastError));
  };

  const frame = useContext(WindowFrameContext);
  const at = useSettingsHeadComputer() ?? undefined;
  const mac = device?.platform === "darwin";
  const listed = SETTINGS_PAGES.filter(({ page }) => pageShown(page, onTheComputer));
  const bindings = useShortcutRegistry();
  const quarkSettings = useQuarkSettings(quarks, runtimes);
  const resetExtras = [
    ...quarkSettings.changed,
    ...(bindings?.bound ?? [])
      .filter((row) => row.setAt !== undefined)
      .map((row) => ({
        id: row.command.id,
        name: row.command.title,
        owner: row.command.owner.kind === "matter" ? "Shortcuts" : row.command.owner.title,
        shortcuts: true as const,
        reset: async () => {},
      })),
  ];
  const page = "page" in target ? target.page : undefined;
  /** A skill Skills opened, named in the head, Skills a press back. */
  const skill = "page" in target && page === "skills" ? target.skill : undefined;
  const over = frame?.hand ? partOf(target) : undefined;
  // An opened skill's files: in the panel after the page, when it has several.
  const [skillFiles, setSkillFiles] = useState(false);
  const [filesPlace, setFilesPlace] = useState<HTMLDivElement | null>(null);
  /** Back to the list a quark's page is part of. */
  const toQuarks = () => onNavigate({ page: "quarks" });
  const quark =
    "quark" in target ? quarks.find((entry) => entry.manifest.id === target.quark) : undefined;
  // Removing a quark is on its own page; once it's gone, the list it was in shows.
  const remove = (quarkId: string) =>
    bridge && (
      <RemoveQuark
        quarkId={quarkId}
        bridge={bridge}
        onRemoved={() => onNavigate({ page: "quarks" })}
        onAskToFix={onAskToFix}
      />
    );
  // Updates are checked each time Settings comes into view, besides main's
  // own paced checks: every page in it, Quarks and each quark's own, shows
  // what they found. Main reads again only once its last check is a minute old.
  const checkUpdates = useEffectEvent(() => void bridge?.quarks.refresh().catch(() => {}));
  useEffect(() => {
    if (shown) checkUpdates();
  }, [shown]);
  const found =
    "page" in target && target.setting !== undefined && target.at !== undefined
      ? { setting: target.setting, at: target.at }
      : undefined;
  /** The row of a quark's tab the person was sent to. */
  const quarkFound =
    "quark" in target && target.row ? { key: target.row, at: target.at ?? 0 } : undefined;
  const railButton = (
    picked: () => void,
    key: string,
    to: SettingsTarget,
    label: ReactNode,
    active: boolean,
    off = false,
  ) => (
    <button
      key={key}
      type="button"
      className="settings-rail-button"
      aria-current={active ? "page" : undefined}
      data-active={active ? "" : undefined}
      data-off={off || undefined}
      onClick={() => {
        onNavigate(to);
        picked();
      }}
    >
      {label}
    </button>
  );
  /** What a search finds beside Matter's own settings and pages. */
  const searched = {
    onTheComputer,
    commands: (bindings?.bound ?? []).map(({ command, chords }) => ({
      key: command.id,
      label: command.title,
      owner: command.owner.kind === "matter" ? "Shortcuts" : command.owner.title,
      keys: chords.map((chord) => shortcutLabel(chord, mac)).join(" "),
    })),
    quarks: quarks.map((entry) => ({
      rows: entry.manifest.settingRows,
      quark: entry.manifest.id,
      label: entry.manifest.title,
    })),
  };
  const search = (picked: () => void, onEscape?: () => void) => (
    <SettingsSearch
      {...searched}
      onPick={(hit) => {
        onNavigate(targetOf(hit));
        picked();
      }}
      onEscape={onEscape}
    />
  );
  const layout = (
    <SidebarLayout
      width={176}
      endPanelLabel="Files"
      endPanelWidth={232}
      endPanel={skillFiles ? <div ref={setFilesPlace} /> : undefined}
      sidebar={
        <SidebarPicks>
          {(picked) =>
            frame?.hand ? (
              <SettingsList
                {...searched}
                onPage={(page) => {
                  onNavigate({ page });
                  picked();
                }}
                onPick={(hit) => {
                  onNavigate(targetOf(hit));
                  picked();
                }}
              />
            ) : (
              <div className="settings-side">
                {!frame?.compact && search(picked)}
                <nav className="settings-rail" aria-label="Settings sections">
                  {Object.entries(Object.groupBy(listed, (each) => each.group)).map(
                    ([group, pages]) => (
                      <div key={group} className="settings-rail-group">
                        {GROUP_TITLES[group as keyof typeof GROUP_TITLES] && (
                          <span className="settings-rail-group-title">
                            {GROUP_TITLES[group as keyof typeof GROUP_TITLES]}
                          </span>
                        )}
                        {pages?.map(({ page: id, label }) =>
                          railButton(
                            picked,
                            id,
                            { page: id },
                            <>
                              {PAGE_ICONS[id]}
                              <span className="settings-rail-button-label">{label}</span>
                            </>,
                            // Each quark is listed once, on Quarks, whose page a quark's is.
                            page === id || (id === "quarks" && quark !== undefined),
                          ),
                        )}
                      </div>
                    ),
                  )}
                </nav>
              </div>
            )
          }
        </SidebarPicks>
      }
    >
      {/* Every page but the device's is one computer's, held while it is away
          (`SettingsPane`); General, Connections and About mix device-local
          parts (links, privacy) with the chosen computer's parts (`HeldWhileAway`). */}
      <PageOwnerContext
        value={
          page === "general" || page === "connections" || page === "about"
            ? "mixed"
            : page && DEVICE_PAGES.has(page)
              ? "device"
              : "computer"
        }
      >
        {page ? (
          <SettingsStateContext.Provider value={{ values, apply: applySettings, found }}>
            {/* Keyed by its page, so a page picked comes in as itself. */}
            <SettingsPane
              key={over ? `${page}:${over.part}` : page}
              heading={
                skill ? (
                  <SkillHeading skill={skill} quarks={quarks} />
                ) : (
                  (over?.name ?? pageLabel(page))
                )
              }
              place={skill ? skillHeadingWords(skill) : (over?.name ?? pageLabel(page))}
              {...(skill || over
                ? { parent: { label: pageLabel(page), onOpen: () => onNavigate({ page }) } }
                : {})}
              // Connections is the device's, with the computer Settings is at
              // in its parts: it names that computer, and changes it, too.
              computer={
                (DEVICE_PAGES.has(page) && page !== "connections") ||
                // In the hand a page over another has its head for its own acts.
                (frame?.hand && (skill || over)) ? undefined : (
                  <SettingsComputer />
                )
              }
            >
              <ExtraDefaults.Provider value={resetExtras}>
                <SkillPanel
                  value={{
                    place: filesPlace,
                    show: setSkillFiles,
                    picked: () => {
                      if (frame?.endPanel.drawerOpen) frame.endPanel.close?.();
                    },
                  }}
                >
                  {panels[page]}
                </SkillPanel>
              </ExtraDefaults.Provider>
              {leaving && (
                <p className="settings-leaving" role="status">
                  Save or discard your change to leave this file.
                </p>
              )}
            </SettingsPane>
          </SettingsStateContext.Provider>
        ) : instead || !connection ? (
          <SettingsPane heading="Quarks" computer={<SettingsComputer />}>
            {instead}
          </SettingsPane>
        ) : quark && !quark.enabled ? (
          <QuarkOff
            key={quark.manifest.id}
            quark={quark}
            connection={connection}
            onAsk={onAsk}
            // Turns it on as Settings → Quarks does.
            onTurnOn={async () => {
              const result = await connection.matter.quarks.setEnabled(quark.manifest.id, true);
              if (!result.ok) toast.error(result.problem.message);
            }}
            remove={remove(quark.manifest.id)}
            onQuarks={toQuarks}
          />
        ) : quark ? (
          <QuarkPage
            key={quark.manifest.id}
            quark={quark}
            runtime={runtimes[quark.installation]}
            connection={connection}
            status={quarkStatus(quark, runtimes[quark.installation])}
            tab={"quark" in target ? target.tab : undefined}
            at={"quark" in target ? target.at : undefined}
            found={quarkFound}
            settings={quarkSettings}
            remove={remove(quark.manifest.id)}
            onAsk={onAsk}
            onAskToFix={onAskToFix}
          />
        ) : (
          <SettingsPane heading="Removed" parent={{ label: "Quarks", onOpen: toQuarks }}>
            <ListState>This quark was removed.</ListState>
          </SettingsPane>
        )}
      </PageOwnerContext>
    </SidebarLayout>
  );
  // In the hand the search is the list's own (`SettingsList`). In a narrow
  // window it would lie over the last lines of an opened file.
  if (frame?.hand) return <PageComputerContext value={at}>{layout}</PageComputerContext>;
  if (skill && skill.kind !== "guide" && frame?.compact) return layout;
  return (
    <>
      {layout}
      {/* Compact, one search for the list and its pages, at the window's foot.
          What it finds shows with the list away and the keyboard let go. */}
      <WindowDock label="Search settings">
        {search(
          () => frame?.sidebar.close?.(),
          // The list's own, which the dock stands under.
          frame?.sidebar.drawerOpen ? frame.sidebar.close : undefined,
        )}
      </WindowDock>
    </>
  );
}

/** A quark that is off, in place of its page, which draws from the quark
 * running: Turn on turns it on as Settings → Quarks does, its wait at once.
 * In the hand it has the quark's update too, which at the desk its row has. */
function QuarkOff({
  quark,
  connection,
  onAsk,
  onTurnOn,
  remove,
  onQuarks,
}: {
  quark: QuarkDescriptor;
  /** The computer it is on. */
  connection: Connection;
  /** Opens Matter's conversation on its computer, `draft` in its box. */
  onAsk(draft: string): void;
  onTurnOn(): Promise<void>;
  remove: ReactNode;
  onQuarks(): void;
}) {
  const { title } = quark.manifest;
  const hand = useInHand();
  const quarkChanges = useAtomValue(quarkChangesAtom(connection.computer.id));
  const device = useAtomValue(deviceAtom);
  const [turning, setTurning] = useState(false);
  const turnOn = () => {
    setTurning(true);
    void onTurnOn().finally(() => setTurning(false));
  };
  return (
    <SettingsPane
      heading={
        <>
          {quark.iconUrl && <QuarkIcon url={quark.iconUrl} />}
          {title}
        </>
      }
      place={title}
      parent={{ label: "Quarks", onOpen: onQuarks }}
    >
      {turning ? (
        // The press's own wait: said at once where its button was.
        <WaitingLine atOnce>{`Turning on ${title}…`}</WaitingLine>
      ) : (
        <ListState>
          {standingWords.off(title)}.{" "}
          <Button size="sm" onClick={turnOn}>
            Turn on
          </Button>
        </ListState>
      )}
      {hand && (
        <QuarkUpdateNotice
          quarkId={quark.manifest.id}
          snapshot={quarkChanges}
          quarks={connection.matter.quarks}
          openExternal={(url) => void device?.openExternal(url)}
          onAsk={onAsk}
        />
      )}
      <SettingsCard>
        <QuarkFacts quark={quark} />
        {remove}
      </SettingsCard>
    </SettingsPane>
  );
}

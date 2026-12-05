import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, SettingRow, SettingsCard, StatusDot } from "@matter/ui";
import { type ReactNode, useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import type { QuarkDescriptor } from "../sdk/contracts.ts";
import { problemOf } from "../sdk/errors.ts";
import { preference } from "../sdk/preferences.ts";
import { type NeedPlace, placeOf, quarkNeeds, ROWS_TAB, type SaidNeed } from "../sdk/setup.ts";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { type AllowedAction, QuarkActionRows, quarkActions } from "./AllowedActions.tsx";
import type { Connection } from "./connections.ts";
import { DataFolder } from "./DataFolder.tsx";
import { QuarkLog } from "./QuarkLog.tsx";
import { QuarkUpdateNotice } from "./QuarkUpdate.tsx";
import {
  bindingLost,
  QuarkContribution,
  type Runtime,
  reloading,
  uiLoadFailure,
} from "./quark-runtime.tsx";
import { type SettingsTab, SettingsTabs } from "./SettingsTabs.tsx";
import { QuarkOverview } from "./settings/QuarkOverview.tsx";
import { QuarkSettings, type useQuarkSettings } from "./settings/QuarkSettings.tsx";
import { PageActions, SettingsPane } from "./settings/Setting.tsx";
import { showOn } from "./shell/chooser.ts";
import { clientAtom } from "./shell/clients.ts";
import { useComputerId } from "./shell/connection.tsx";
import { quarkChangesAtom } from "./shell/facts.ts";
import { matterAtom, quarkAtom, startAgainAtom } from "./shell/matter-state.ts";
import { viewPreferencesAtom } from "./shell/preferences.ts";
import { deviceAtom } from "./shell/registry.tsx";
import { settingsTargetAtom } from "./shell/settings.ts";
import { useRequest } from "./shell/use-request.ts";

/** A failure main gave, said where the person is. */
export const toastError = (cause: unknown) => toast.error(problemOf(cause).message);

/** Tabs around the settings pages. Page IDs cannot contain a colon. */
export const OVERVIEW_TAB = ":overview";
const ALLOWED_TAB = ":allowed";
const TOOLS_TAB = ":tools";
const LOG_TAB = ":log";

interface QuarkSettingsPage {
  id: string;
  title: string;
}

/** Its settings pages, as its quark.json declares them; a quark with nothing to set has none. */
const settingsPagesOf = (quark: QuarkDescriptor): readonly QuarkSettingsPage[] =>
  quark.manifest.settingsPages ?? [];

/** How a quark stands on its page and in Settings' rail: a short sentence,
 * and a tone for its dot. */
export interface QuarkStatus {
  label: string;
  tone?: "ok" | "warn" | "danger";
}

/** The first thing a quark still needs set up, with where it is set up:
 * the card in its own windows and Matter's menu offer it. */
export function firstNeed(
  quark: QuarkDescriptor,
): { place: NeedPlace; need: SaidNeed } | undefined {
  const [need] = quarkNeeds(quark.setup);
  const place = need && placeOf(need, quark.manifest);
  return need && place ? { place, need } : undefined;
}

/** Says agents can't reach the quark's tools or allowed actions now. */
function NotRunning({ title }: { title: string }) {
  return (
    <p className="quark-notice">
      <StatusDot tone="danger" />
      Agents can't use these until {title} starts.
    </p>
  );
}

function Allowed({
  quarkId,
  available,
  found,
  onPermission,
  onTab,
  onAll,
}: {
  quarkId: string;
  available: boolean;
  /** The action the person was sent to from Tools, brought into view. */
  found: { key: string; at: number } | undefined;
  onPermission: (id: string, allowed: boolean) => Promise<void>;
  onTab: (tab: string, row?: string) => void;
  onAll: () => void;
}) {
  const computer = useComputerId();
  const matter = useAtomValue(matterAtom(computer));
  const quark = useAtomValue(quarkAtom(computer)(quarkId));
  const actions = quark
    ? quarkActions([quark], matter?.permissions.installations ?? {})[0]
    : undefined;
  if (!quark || !actions) return null;

  return (
    <section className="quark-column quark-tab">
      {!available && <NotRunning title={quark.manifest.title} />}
      <SettingsCard>
        <QuarkActionRows
          owner={quark.installation}
          actions={actions.actions}
          running={actions.running}
          found={found}
          onChange={onPermission}
          onSetUp={onTab}
        />
      </SettingsCard>
      <p className="allowed-all">
        <button type="button" className="quark-link" onClick={onAll}>
          All allowed actions →
        </button>
      </p>
    </section>
  );
}

/** What agents can call of the quark, by its title for people, one that
 * changes things saying so: those no allowed action covers first, then those
 * of each action under its name, said once, with whether it is on at the
 * heading's end, a press from its switch. Its description and input are for
 * agents, which get them through their connection. */
function Tools({
  quark,
  available,
  actions,
  onAction,
}: {
  quark: QuarkDescriptor;
  available: boolean;
  actions: readonly AllowedAction[];
  onAction: (permission: string) => void;
}) {
  const { title, operations } = quark.manifest;
  const rows = (permission: string | undefined) =>
    operations
      .filter((operation) => operation.permission === permission)
      .map((operation) => (
        <SettingRow
          key={operation.name}
          name={operation.title}
          description={operation.effect === "write" ? "Can make changes" : undefined}
        />
      ));
  const free = rows(undefined);
  return (
    <section className="quark-column quark-tab">
      {!available && <NotRunning title={title} />}
      {free.length > 0 && <SettingsCard title="Always available">{free}</SettingsCard>}
      {actions.map((action) => {
        const covered = rows(action.id);
        return (
          covered.length > 0 && (
            <section key={action.id} className="matter-settings-card" aria-label={action.title}>
              <div className="quark-tools-head">
                <h3 className="matter-settings-card-title">{action.title}</h3>
                <Button
                  size="sm"
                  variant="link"
                  className="settings-quiet-link"
                  aria-label={`${action.title}: ${action.on ? "on" : "off"}, in Allowed actions`}
                  onClick={() => onAction(action.id)}
                >
                  {action.on ? "On" : "Off"}
                </Button>
              </div>
              <div className="matter-settings-rows">{covered}</div>
            </section>
          )
        );
      })}
    </section>
  );
}

/** A quark's settings, on one tab: Matter's rows, then the quark's own pages
 * in its order. The first page goes on from the rows; each after it is a part
 * under its title. A page the person was sent to comes into view. */
function QuarkSettingsTab({
  pages,
  asked,
  rows,
  renderSettings,
}: {
  pages: readonly QuarkSettingsPage[];
  /** The page asked for, by ID, with a number new for each time it is asked. */
  asked: { readonly page: string; readonly at: number } | undefined;
  rows: ReactNode;
  /** A page, and what to tell once its view has drawn. */
  renderSettings: (page: string, drawn: () => void) => ReactNode;
}) {
  const parts = useRef(new Map<string, HTMLElement>());
  const target = asked?.page;
  const at = asked?.at;
  // Each page first draws a wait, a line high, and its view a frame or two
  // later, which moves the pages after it: the page asked for comes into
  // view each time it is asked, and again as a page above it, or it, first
  // draws its view, until the person scrolls themselves. Pages drawn in one
  // go bring it in once. Never again as the quark's state changes.
  const follow = useRef({ at, drawn: new Set<string>(), held: false, due: false });
  const ask = useEffectEvent(() => {
    if (follow.current.at !== at)
      follow.current = { at, drawn: new Set(), held: false, due: false };
    return follow.current;
  });
  const bringIn = useEffectEvent(() => {
    const now = ask();
    if (target === undefined || now.held || now.due) return;
    now.due = true;
    queueMicrotask(() => {
      now.due = false;
      if (!now.held) parts.current.get(target)?.scrollIntoView?.({ block: "start" });
    });
  });
  const drew = useEffectEvent((page: string) => {
    const { drawn } = ask();
    if (drawn.has(page)) return;
    drawn.add(page);
    const index = (id: string | undefined) => pages.findIndex((each) => each.id === id);
    if (index(page) <= index(target)) bringIn();
  });
  const heldBy = useEffectEvent(() => {
    ask().held = true;
  });
  useLayoutEffect(() => {
    if (at === undefined) return;
    bringIn();
    // The person's own scroll, by wheel, touch or keys, ends the following,
    // and so does grabbing the scrollbar: a press on the pane's scrolling
    // part itself, not on anything in it.
    const held = () => heldBy();
    const events = ["wheel", "touchmove", "keydown"] as const;
    for (const event of events) window.addEventListener(event, held, true);
    const pane =
      target === undefined ? undefined : parts.current.get(target)?.closest(".settings-content");
    const grabbed = (event: Event) => event.target === pane && heldBy();
    pane?.addEventListener("pointerdown", grabbed);
    return () => {
      for (const event of events) window.removeEventListener(event, held, true);
      pane?.removeEventListener("pointerdown", grabbed);
    };
  }, [at, target]);
  return (
    <>
      {rows}
      {pages.map((page, index) => (
        <section
          key={page.id}
          ref={(element) => {
            if (element) parts.current.set(page.id, element);
            else parts.current.delete(page.id);
          }}
          className="quark-settings-page"
          aria-label={page.title}
        >
          {index > 0 && <h3 className="matter-settings-card-title">{page.title}</h3>}
          {renderSettings(page.id, () => drew(page.id))}
        </section>
      ))}
    </>
  );
}

/** One quark in Settings: an overview, its settings, and what agents may do,
 * each acting on the computer it runs on. */
export function QuarkPage({
  quark,
  runtime,
  connection,
  status,
  tab,
  at,
  found,
  settings: rowSettings,
  remove,
  onAsk,
  onAskToFix,
}: {
  quark: QuarkDescriptor;
  runtime: Runtime | undefined;
  /** The computer it runs on, which its page acts through. */
  connection: Connection;
  status: QuarkStatus;
  /** OVERVIEW_TAB, a settings page ID, ALLOWED_TAB, TOOLS_TAB or LOG_TAB; the overview when unknown. */
  tab: string | undefined;
  /** A number new for each time the tab was asked for. */
  at: number | undefined;
  /** The row the person was sent to on the tab, a number new for each time. */
  found: { key: string; at: number } | undefined;
  /** Matter's rows of the quarks' settings. */
  settings: ReturnType<typeof useQuarkSettings>;
  /** Remove, on its overview. */
  remove: ReactNode;
  /** Opens Matter's conversation on its computer, `draft` in its box. */
  onAsk(draft: string): void;
  /** Asks Matter's agent to fix the quark, with why it doesn't run. */
  onAskToFix(problem: string): void;
}) {
  const computer = connection.computer.id;
  const bridge = connection.matter;
  const matter = useAtomValue(matterAtom(computer));
  const view = useAtomValue(viewPreferencesAtom);
  const quarkChanges = useAtomValue(quarkChangesAtom(computer));
  const device = useAtomValue(deviceAtom);
  const registry = useContext(RegistryContext);
  const navigate = useAtomSet(settingsTargetAtom);
  const startAgain = useRequest(startAgainAtom(computer));
  const quarkId = quark.manifest.id;
  const actions = quarkActions([quark], matter?.permissions.installations ?? {})[0];
  /** Agents can reach its tools: the host and the quark are ready. */
  const available = matter?.hostStatus === "ready" && quark.status === "ready";
  const onTab = (tab: string, row?: string) => navigate({ quark: quarkId, tab, row });
  const onQuarks = () => navigate({ page: "quarks" });
  const folder = quarkChanges?.installed.find((each) => each.id === quarkId)?.dataFolder;

  const pages = settingsPagesOf(quark);
  const rows = quark.manifest.settingRows?.length ? (
    <QuarkSettings quark={quark} settings={rowSettings} bridge={bridge} found={found} />
  ) : undefined;
  const settings = rows !== undefined || pages.length > 0;
  const tools = quark.manifest.operations.length > 0;
  // A quark with a backend writes a log.
  const log = Boolean(quark.manifest.backend);
  // A settings page's ID opens the one Settings tab, at that page.
  const onPage = pages.some((page) => page.id === tab);
  const current =
    (tab === ROWS_TAB && settings) || onPage
      ? ROWS_TAB
      : (tab === ALLOWED_TAB && actions) || (tab === TOOLS_TAB && tools) || (tab === LOG_TAB && log)
        ? (tab as string)
        : OVERVIEW_TAB;
  const needs = quarkNeeds(quark.setup);
  const tabs: SettingsTab[] = [
    { id: OVERVIEW_TAB, label: "Overview" },
    ...(settings
      ? [
          {
            id: ROWS_TAB,
            label: "Settings",
            attention: needs.find((need) => need.setting !== undefined || need.page !== undefined)
              ?.label,
          },
        ]
      : []),
    ...(actions ? [{ id: ALLOWED_TAB, label: "Allowed actions" }] : []),
    ...(tools ? [{ id: TOOLS_TAB, label: "Tools" }] : []),
    ...(log ? [{ id: LOG_TAB, label: "Log" }] : []),
  ];
  return (
    <SettingsPane
      heading={
        <>
          {quark.iconUrl && <QuarkIcon url={quark.iconUrl} />}
          {quark.manifest.title}
        </>
      }
      parent={{ label: "Quarks", onOpen: onQuarks }}
    >
      {/* A settings page says it in its own place. */}
      {status.tone === "danger" &&
        current !== OVERVIEW_TAB &&
        !(current === ROWS_TAB && pages.length > 0) && (
          <PageActions>
            <span className="settings-pane-status">
              <StatusDot tone="danger" />
              {status.label}
            </span>
          </PageActions>
        )}
      {/* One page is no choice: a quark with its Overview alone shows it without tabs. */}
      {tabs.length > 1 && (
        <SettingsTabs
          label={`${quark.manifest.title} pages`}
          tabs={tabs}
          current={current}
          onTab={onTab}
        />
      )}
      <div role={tabs.length > 1 ? "tabpanel" : undefined} className="quark-page-body">
        {current === ROWS_TAB ? (
          <QuarkSettingsTab
            pages={pages}
            asked={onPage && tab !== undefined ? { page: tab, at: at ?? 0 } : undefined}
            rows={rows}
            renderSettings={(page, drawn) => (
              <QuarkContribution
                key={page}
                descriptor={quark}
                runtime={runtime}
                mode="settings"
                page={page}
                onShown={drawn}
                client={registry.get(clientAtom(quark.installation))}
                onAskToFix={onAskToFix}
                onStartAgain={startAgain}
              />
            )}
          />
        ) : current === LOG_TAB && log ? (
          <QuarkLog
            quarkId={quarkId}
            channel={bridge.quarkLogs}
            clock={{ format: preference(view ?? {}, "timeFormat") }}
          />
        ) : current === ALLOWED_TAB && actions ? (
          <Allowed
            quarkId={quarkId}
            available={available}
            found={found}
            onPermission={async (id, allowed) =>
              bridge.setPermission(quark.installation, quark.revision, id, allowed)
            }
            onTab={onTab}
            onAll={() => navigate({ page: "allowed" })}
          />
        ) : current === TOOLS_TAB ? (
          <Tools
            quark={quark}
            available={available}
            actions={actions?.actions ?? []}
            onAction={(permission) => onTab(ALLOWED_TAB, permission)}
          />
        ) : (
          <QuarkOverview
            quarkId={quarkId}
            uiProblem={uiLoadFailure(runtime)}
            onNotifying={(allowed) =>
              void bridge.notifications.allow(quark.installation, allowed).catch(toastError)
            }
            onSeen={(id) => void bridge.notifications.seen(id).catch(() => {})}
            onTab={onTab}
            onLog={log ? () => onTab(LOG_TAB) : undefined}
            onAskToFix={onAskToFix}
            onStartAgain={() => startAgain(quarkId)}
            onReload={bindingLost(runtime)?.reconnect}
            reloading={reloading(runtime)}
            update={
              <QuarkUpdateNotice
                quarkId={quarkId}
                snapshot={quarkChanges}
                quarks={bridge.quarks}
                openExternal={(url) => void device?.openExternal(url)}
                onAsk={onAsk}
              />
            }
            data={
              folder && (
                <DataFolder
                  folder={folder}
                  platform={bridge.machine}
                  onShow={(path) => void showOn(registry, connection, path).catch(toastError)}
                />
              )
            }
            remove={remove}
          />
        )}
      </div>
    </SettingsPane>
  );
}

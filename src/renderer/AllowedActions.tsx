import {
  ActionMenu,
  Button,
  Icon,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  Switch,
  useActionMenu,
  useInHand,
} from "@matter/ui";
import { HandRow } from "@matter/ui/host";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { AgentBridge } from "../agent/bridge.ts";
import { CHANGE_LOOK } from "../contract/look.ts";
import type { AppServer } from "../home/app-servers.ts";
import { agentEngineName } from "../sdk/agents.ts";
import type { PermissionGrants, QuarkDescriptor } from "../sdk/contracts.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { holdOf, type NeedPlace, placeOf } from "../sdk/setup.ts";
import { SEE_WINDOWS } from "../sdk/windows.ts";
import { QuarkIcon } from "../ui/QuarkIcon.tsx";
import { useAllowedChanges } from "./allowed-changes.ts";
import { Setting } from "./settings/Setting.tsx";

/** One of a quark's permissions, as the person allows it. */
export interface AllowedAction {
  id: string;
  title: string;
  on: boolean;
  /** What it needs before it can be turned on, as its quark's backend said
   * (the first need that holds it), and where that is set up. */
  need?: { label: string; place: NeedPlace };
}

/** A quark's allowed actions. They can be turned on only while it runs, as
 * main refuses otherwise; turning one off always works. */
export interface QuarkActions {
  quark: QuarkDescriptor;
  running: boolean;
  actions: AllowedAction[];
}

/** Every installed quark's allowed actions, on or not, in the order they
 * were installed: each permission it declares, with its grant and need. */
export function quarkActions(
  quarks: readonly QuarkDescriptor[],
  grants: PermissionGrants,
): QuarkActions[] {
  return quarks.flatMap((quark) => {
    const permissions = quark.manifest.permissions ?? [];
    if (permissions.length === 0) return [];
    return {
      quark,
      // As main allows: only once the process is ready has it said what it needs.
      running: quark.status === "ready",
      actions: permissions.map((permission) => {
        const need = holdOf(quark.setup, permission.id);
        const place = need && placeOf(need, quark.manifest);
        return {
          id: permission.id,
          title: permission.title,
          on: grants[quark.installation]?.[permission.id] === true,
          ...(need && place ? { need: { label: need.label, place } } : {}),
        };
      }),
    };
  });
}

/** Whether a quark's allowed action is on, which the person turned on themselves: what the
 * conversation's key says. Seeing Matter's windows starts on, so it alone says nothing new. */
export const anyAllowed = (quarks: readonly QuarkActions[]) =>
  quarks.some((each) => each.actions.some((action) => action.on));

/** What a refusal of `action` was about: once this changes (turned on or
 * off elsewhere, its need met or new), the refusal is over. */
const stateOf = (action: AllowedAction) => `${action.on} ${action.need?.label ?? ""}`;

/** A quark's allowed actions, on its own page, in the whole list and in the
 * list a conversation's key opens: each by its name, which says what it lets
 * agents do, with its switch, and what it needs first where it does. The
 * tools it covers are its quark's Tools tab's. A switch shows its change at
 * once; a refusal goes back and says why in its row, above what the action
 * needs, until the action's state moves on (`useAllowedChanges` keeps the
 * changes on their way). `owner` is the quark's installation, or Matter's
 * own; `onSetUp` opens where a need is set up. */
export function QuarkActionRows({
  owner,
  actions,
  running,
  found,
  onChange,
  onSetUp,
}: {
  owner: string;
  actions: readonly AllowedAction[];
  running: boolean;
  /** The action the person was sent to, brought into view and marked. */
  found?: { key: string; at: number } | undefined;
  /** Turns one on or off; rejects with why it couldn't. */
  onChange(id: string, on: boolean): Promise<void>;
  onSetUp?(tab: string, row?: string): void;
}) {
  const { changeOf, change, dismiss } = useAllowedChanges(
    owner,
    actions.map((action) => action.id),
  );
  // Each action's state, a line each: a refusal goes once its line changes.
  const states = actions.map((action) => `${action.id}\t${stateOf(action)}`).join("\n");
  const seen = useRef(new Map<string, string>());
  const moved = useEffectEvent((id: string) => dismiss(id));
  useEffect(() => {
    for (const line of states.split("\n")) {
      const [id = "", now] = line.split("\t");
      const was = seen.current.get(id);
      seen.current.set(id, now ?? "");
      if (was !== undefined && was !== now) moved(id);
    }
  }, [states]);
  return actions.map((action) => {
    const need = action.need;
    const sent = changeOf(action.id);
    const needLine = need && (
      <div className="quark-permission-need">
        {need.label}
        {onSetUp && (
          <>
            {" · "}
            <button
              type="button"
              className="quark-link"
              onClick={() => onSetUp(need.place.tab, need.place.row)}
            >
              {need.place.title} →
            </button>
          </>
        )}
      </div>
    );
    const note =
      sent?.state === "failed" ? (
        <>
          <ProblemNotice problem={sent.problem} />
          {needLine}
        </>
      ) : (
        needLine
      );
    return (
      <SettingRow
        key={action.id}
        name={action.title}
        note={note}
        found={found?.key === action.id ? found.at : undefined}
      >
        <Switch
          label={action.title}
          checked={sent?.state === "sending" ? sent.on : action.on}
          busy={sent?.state === "sending"}
          disabled={!action.on && (!running || need !== undefined)}
          onChange={(on) => change(action.id, action.title, on, () => onChange(action.id, on))}
        />
      </SettingRow>
    );
  });
}

type AppAllows =
  | { state: "loading" }
  | { state: "ready"; allowed: AppServer[] }
  | { state: "failed"; problem: Problem };

/** The servers whose apps change things without asking, as main keeps them:
 * a change pushed outranks the first reading. */
function useAppAllows(apps: AgentBridge["apps"] | undefined): AppAllows {
  const [allows, setAllows] = useState<AppAllows>({ state: "loading" });
  useEffect(() => {
    if (!apps) return;
    let live = true;
    let pushed = false;
    const stop = apps.onAllowed((allowed) => {
      pushed = true;
      setAllows({ state: "ready", allowed });
    });
    apps.allowed().then(
      (allowed) => live && !pushed && setAllows({ state: "ready", allowed }),
      (error: unknown) =>
        live && !pushed && setAllows({ state: "failed", problem: problemOf(error) }),
    );
    return () => {
      live = false;
      stop();
    };
  }, [apps]);
  return allows;
}

const allowKey = ({ engine, server, identity }: AppServer) =>
  `${engine} ${server} ${identity.digest}`;

/** The MCP servers whose apps change things without asking, as the person
 * chose on an approval card, each by its engine and what identifies it, and
 * the way to take one back. Shown once there is one. */
function AppAllowRows({ apps }: { apps: AgentBridge["apps"] }) {
  const allows = useAppAllows(apps);
  const hand = useInHand();
  const [removing, setRemoving] = useState<string>();
  const [failed, setFailed] = useState<{ key: string; problem: Problem }>();
  if (allows.state === "loading" || (allows.state === "ready" && !allows.allowed.length))
    return null;
  const remove = async (server: AppServer) => {
    const key = allowKey(server);
    setRemoving(key);
    setFailed(undefined);
    const reply = await apps.revoke(server).catch((error: unknown) => ({
      ok: false as const,
      problem: problemOf(error),
    }));
    setRemoving(undefined);
    if (!reply.ok) setFailed({ key, problem: reply.problem });
  };
  return (
    <SettingsCard title="MCP apps allowed without asking">
      {allows.state === "failed" ? (
        <ProblemNotice className="allowed-apps-problem" problem={allows.problem} />
      ) : (
        allows.allowed.map((server) => {
          const key = allowKey(server);
          if (hand)
            return (
              <AllowedApp
                key={key}
                server={server}
                busy={removing !== undefined}
                problem={failed?.key === key ? failed.problem : undefined}
                onAskEach={() => void remove(server)}
              />
            );
          return (
            <SettingRow
              key={key}
              name={server.server}
              description={
                <span title={`${server.identity.declared} · ${server.identity.reached}`}>
                  {agentEngineName(server.engine)}
                </span>
              }
              note={failed?.key === key && <ProblemNotice problem={failed.problem} />}
            >
              <Button
                size="sm"
                aria-label={`Ask each time for ${server.server} on ${agentEngineName(server.engine)}`}
                disabled={removing !== undefined}
                onClick={() => void remove(server)}
              >
                {removing === key ? <span role="status">Saving…</span> : "Ask each time"}
              </Button>
            </SettingRow>
          );
        })
      )}
    </SettingsCard>
  );
}

/** An allowed app in the hand: one press, which opens what can be done. */
function AllowedApp({
  server,
  busy,
  problem,
  onAskEach,
}: {
  server: AppServer;
  busy: boolean;
  problem: Problem | undefined;
  onAskEach(): void;
}) {
  const menu = useActionMenu({ disabled: busy });
  return (
    <>
      <HandRow
        {...menu.button}
        name={server.server}
        line={agentEngineName(server.engine)}
        problem={problem && <ProblemNotice problem={problem} />}
        disabled={busy}
      />
      <ActionMenu
        menu={menu}
        label={server.server}
        groups={[[{ label: "Ask each time", icon: "allowed", onSelect: onAskEach }]]}
      />
    </>
  );
}

/** Settings → Allowed actions: everything agents may do as the person, in one
 * list. Matter's own first, then the apps the person allowed, then each
 * installed quark's. */
export function AllowedActionsPage({
  seeWindows,
  onSeeWindows,
  changeLook,
  onChangeLook,
  apps,
  quarks,
  onPermission,
  onOpenQuark,
  onQuarks,
}: {
  seeWindows: boolean;
  onSeeWindows(on: boolean): void;
  changeLook: boolean;
  onChangeLook(on: boolean): void;
  /** Where the apps the person allowed are kept, when Matter's agent runs here. */
  apps?: AgentBridge["apps"];
  quarks: readonly QuarkActions[];
  onPermission(installation: string, revision: string, id: string, on: boolean): Promise<void>;
  /** Opens a quark's page in Settings, on `tab`. */
  onOpenQuark(quark: string, tab?: string, row?: string): void;
  /** Opens Settings → Quarks, where a quark is turned on. */
  onQuarks(): void;
}) {
  return (
    <section className="quark-column allowed-page">
      <SettingsCard title="Matter">
        <Setting id="seeWindows">
          {(name) => <Switch label={name} checked={seeWindows} onChange={onSeeWindows} />}
        </Setting>
        <Setting id="changeLook">
          {(name) => <Switch label={name} checked={changeLook} onChange={onChangeLook} />}
        </Setting>
      </SettingsCard>
      {apps && <AppAllowRows apps={apps} />}
      {quarks.map(({ quark, running, actions }) => {
        const id = quark.manifest.id;
        const { title } = quark.manifest;
        return (
          <section key={quark.installation} className="matter-settings-card" aria-label={title}>
            {/* Its name keeps its icon and leads to its page, in the heading's colour. */}
            <h3 className="matter-settings-card-title">
              {quark.iconUrl && <QuarkIcon url={quark.iconUrl} />}
              {quark.enabled ? (
                <button
                  type="button"
                  className="matter-settings-heading-link"
                  onClick={() => onOpenQuark(id)}
                >
                  {title}
                </button>
              ) : (
                title
              )}
            </h3>
            {!quark.enabled && (
              <p className="allowed-quark-off">
                Turn it on in{" "}
                <button type="button" className="quark-link" onClick={onQuarks}>
                  Quarks
                </button>{" "}
                to allow these.
              </p>
            )}
            <div className="matter-settings-rows">
              <QuarkActionRows
                owner={quark.installation}
                actions={actions}
                running={running}
                onChange={(permission, on) =>
                  onPermission(quark.installation, quark.revision, permission, on)
                }
                onSetUp={(tab, row) => onOpenQuark(id, tab, row)}
              />
            </div>
          </section>
        );
      })}
    </section>
  );
}

/** The allowed actions where a conversation's key opens them: Matter's own,
 * then each installed quark's under its icon and name, every row the page's
 * own. Less than the page: no descriptions, no apps, and a quark that is off
 * says so at its name, where the page says where to turn it on.
 * `onSetUp` opens a quark's page where a need is set up. */
export function AllowedActionsList({
  seeWindows,
  changeLook,
  quarks,
  onSeeWindows,
  onChangeLook,
  onPermission,
  onSetUp,
}: {
  seeWindows: boolean;
  changeLook: boolean;
  quarks: readonly QuarkActions[];
  onSeeWindows(on: boolean): Promise<void>;
  onChangeLook(on: boolean): Promise<void>;
  onPermission(installation: string, revision: string, id: string, on: boolean): Promise<void>;
  onSetUp(quark: string, tab: string, row?: string): void;
}) {
  return (
    <>
      <AllowedGroup title="Matter" icon={<Icon name="matter" className="allowed-group-icon" />}>
        <QuarkActionRows
          owner="matter"
          actions={[
            { id: "seeWindows", title: SEE_WINDOWS.title, on: seeWindows },
            { id: "changeLook", title: CHANGE_LOOK.title, on: changeLook },
          ]}
          running
          onChange={(id, on) => (id === "changeLook" ? onChangeLook(on) : onSeeWindows(on))}
        />
      </AllowedGroup>
      {quarks.map(({ quark, running, actions }) => (
        <AllowedGroup
          key={quark.installation}
          title={quark.manifest.title}
          icon={quark.iconUrl && <QuarkIcon url={quark.iconUrl} />}
          off={!quark.enabled}
        >
          <QuarkActionRows
            owner={quark.installation}
            actions={actions}
            running={running}
            onChange={(id, on) => onPermission(quark.installation, quark.revision, id, on)}
            onSetUp={(tab, row) => onSetUp(quark.manifest.id, tab, row)}
          />
        </AllowedGroup>
      ))}
    </>
  );
}

/** One owner's rows in the key's list, under its icon and name: quiet, as a menu's group. */
function AllowedGroup({
  title,
  icon,
  off = false,
  children,
}: {
  title: string;
  icon: ReactNode;
  /** Its quark is turned off in Settings → Quarks: its actions wait for it. */
  off?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="allowed-group" aria-label={title}>
      <h3 className="allowed-group-head">
        {icon}
        <span className="allowed-group-name">{title}</span>
        {off && <span className="allowed-group-off">Off</span>}
      </h3>
      {children}
    </section>
  );
}

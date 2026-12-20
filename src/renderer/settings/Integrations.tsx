import {
  AgentIcon,
  Button,
  ConfirmModal,
  Icon,
  ListState,
  ProblemNotice,
  SearchField,
  SettingRow,
  SettingsCard,
  Switch,
  Tooltip,
} from "@matter/ui";
import { ComputerAwayContext, SegmentedControl } from "@matter/ui/host";
import {
  type ReactNode,
  useContext,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Connector,
  type ConnectorAction,
  type IntegrationEngine,
  type IntegrationsBridge,
  integrationEngine,
  validPluginName,
} from "../../contract/integrations.ts";
import { agentEngineName } from "../../sdk/agents.ts";
import { problemOf } from "../../sdk/errors.ts";
import { WaitingLine, WaitingWords, WorkingDots } from "../../ui/waiting.tsx";
import { SettingsTabs } from "../SettingsTabs.tsx";
import { useAgent } from "../shell/agent.ts";
import { ConnectorIcon } from "./ConnectorIcon.tsx";
import { type Change, keyOf, type Pending, useIntegrationLists } from "./integration-lists.ts";

const TABS = integrationEngine.literals.map((id) => ({
  id,
  label: (
    <>
      <AgentIcon engine={id} size="md" />
      {agentEngineName(id)}
    </>
  ),
}));

interface IntegrationsProps {
  bridge: IntegrationsBridge;
  computer: string;
  shown: boolean;
  openExternal(url: string): Promise<void>;
  onAgent(): void;
}

type Confirmation = { item: Connector; action: ConnectorAction };
const kinds = [
  {
    value: "connectors",
    label: (
      <>
        <strong>
          <Icon name="link" /> Connectors
        </strong>
        Apps like Gmail
      </>
    ),
  },
  {
    value: "plugins",
    label: (
      <>
        <strong>
          <Icon name="tool" /> Plugins
        </strong>
        Skill and app bundles
      </>
    ),
  },
] as const;

export function Integrations({
  bridge,
  computer,
  shown,
  openExternal,
  onAgent,
}: IntegrationsProps) {
  const away = useContext(ComputerAwayContext);
  const { view } = useAgent();
  const [asking, setAsking] = useState<Confirmation>();
  const [setup, setSetup] = useState<string>();
  const [query, setQuery] = useState("");
  const results = useRef<HTMLDivElement>(null);
  const request = useRef<symbol | null>(null);
  const returning = useRef(false);

  function reset() {
    request.current = null;
    returning.current = false;
    setAsking(undefined);
    setSetup(undefined);
    setQuery("");
  }
  const {
    page,
    list,
    read,
    saving,
    select,
    refresh,
    change,
    changes,
    invalidate,
    cancel,
    resume,
    partial,
    loadingDirectory,
    directoryFailed,
    hasDirectory,
    problem,
    setProblem,
  } = useIntegrationLists(
    bridge,
    computer,
    TABS.find(({ id }) => id === view?.session?.engine)?.id ?? "codex",
    shown,
    away,
    reset,
  );
  const engine = page === "claude-plugins" ? "claude" : page === "codex-plugins" ? "codex" : page;
  const title = agentEngineName(engine);
  const pluginPage = page !== engine || engine === "antigravity";
  const noun = pluginPage ? "plugins" : "connectors";
  const checking = !!read && !loadingDirectory;
  const check = (again = false) => {
    returning.current = false;
    refresh(again);
  };
  // Only a handoff arms one return check. Looking away and back otherwise costs nothing.
  const back = useEffectEvent(() => {
    if (returning.current && shown && !document.hidden) check();
  });
  useEffect(() => {
    back();
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [shown]);

  useEffect(
    () => () => {
      request.current = null;
    },
    [],
  );
  const open = async (url: string, id?: string) => {
    const job = Symbol();
    request.current = job;
    returning.current = true;
    invalidate();
    setProblem(undefined);
    setSetup(id);
    try {
      await openExternal(url);
    } catch (reason) {
      if (request.current !== job) return;
      returning.current = false;
      setSetup(undefined);
      setProblem(problemOf(reason));
    } finally {
      if (request.current === job) request.current = null;
    }
  };

  const refreshLabel = `Refresh ${title} ${noun}`;
  const unavailable = list?.missing || list?.signedOut;
  const remove = asking?.action.kind === "uninstall";
  const verb = remove ? "Uninstall" : "Install";
  return (
    <div
      className="integrations"
      // The controls stay put, so a wheel over them or beside them moves the results.
      onWheel={({ currentTarget, target, deltaY, ctrlKey }) => {
        const list = results.current;
        if (!list || ctrlKey || !(target instanceof Node)) return;
        if (currentTarget.contains(target) && !list.contains(target)) list.scrollTop += deltaY;
      }}
    >
      <fieldset className="integrations-tabs">
        <SettingsTabs
          label="Agents"
          current={engine}
          tabs={TABS}
          onTab={(id) => {
            if (id !== engine) select(id);
          }}
        />
        <Tooltip label={refreshLabel}>
          <Button
            variant="ghost"
            icon={<Icon name="reload" />}
            aria-label={refreshLabel}
            busy={checking}
            disabled={saving}
            onClick={() => check(true)}
          />
        </Tooltip>
      </fieldset>
      <div role="tabpanel" aria-label={title} className="integrations-panel" key={page}>
        {!list?.missing && (
          <div className="integrations-toolbar">
            {engine !== "antigravity" && (
              <SegmentedControl
                className="integrations-kinds"
                label={`${title} integrations`}
                value={pluginPage ? "plugins" : "connectors"}
                options={kinds}
                onChange={(kind) => select(kind === "plugins" ? `${engine}-plugins` : engine)}
              />
            )}
            <SearchField
              label={pluginPage ? "Find a plugin" : "Find a connector"}
              placeholder={
                list && list.items.length > 1 && !partial && !list.directoryUnavailable
                  ? `Search all ${list.items.length.toLocaleString()} ${noun}`
                  : `Search ${noun}`
              }
              value={query}
              onValue={(value) => {
                if (results.current) results.current.scrollTop = 0;
                setQuery(value);
              }}
              disabled={!!unavailable}
            />
          </div>
        )}
        <ProblemNotice problem={problem} />
        {unavailable ? (
          <SettingsCard>
            <SettingRow name={list.missing ? `Set up ${title} first` : `Sign in to ${title} first`}>
              <Button onClick={onAgent}>Open Agent settings</Button>
            </SettingRow>
          </SettingsCard>
        ) : (
          <>
            {!list && checking && <WaitingLine>{`Checking ${title} ${noun}…`}</WaitingLine>}
            {list && (
              <>
                {engine !== "antigravity" && (
                  <div className="integrations-account">
                    {pluginPage ? (
                      <span>
                        Changes also apply to {title} outside Matter on {computer}.
                      </span>
                    ) : (
                      <>
                        <bdi>{list.accountEmail ?? `${title} account`}</bdi>
                        <Button
                          variant="link"
                          className="settings-quiet-link"
                          onClick={() => open(DIRECTORY[engine].url)}
                        >
                          Manage in {DIRECTORY[engine].provider}
                          {outbound}
                        </Button>
                      </>
                    )}
                  </div>
                )}
                <div className="integrations-results" ref={results}>
                  <Results
                    bridge={bridge}
                    engine={engine}
                    pluginPage={pluginPage}
                    accountEmail={list.accountEmail}
                    rows={list.items}
                    query={query}
                    open={open}
                    setup={setup}
                    check={check}
                    loading={!!read || !!problem || directoryFailed || partial}
                    changes={changes}
                    change={change}
                    ask={setAsking}
                  >
                    {loadingDirectory && (
                      <div className="integrations-account">
                        <WaitingLine>{`Loading available ${noun}…`}</WaitingLine>
                        <Button variant="link" onClick={cancel}>
                          Cancel
                        </Button>
                      </div>
                    )}
                    {(directoryFailed || partial) && !read && !saving && (
                      <div className="integrations-account">
                        {directoryFailed ? (
                          <ProblemNotice
                            problem={{ message: directoryProblem(noun, page, hasDirectory) }}
                          />
                        ) : (
                          <span>Showing installed {noun} only.</span>
                        )}
                        <Button
                          variant="link"
                          onClick={list.directoryUnavailable ? () => check() : resume}
                        >
                          {directoryFailed ? "Try again" : `Load available ${noun}`}
                        </Button>
                      </div>
                    )}
                  </Results>
                </div>
              </>
            )}
          </>
        )}
      </div>
      {asking && !away && (
        <ConfirmModal
          title={`${verb} ${asking.item.name}?`}
          destructive={remove}
          body={
            <>
              <p>
                {asking.item.accountInstall ? (
                  <>
                    Codex will add <bdi>{keyOf(asking.item)}</bdi> to the account signed in on{" "}
                    <bdi>{computer}</bdi>. This can affect your other devices.
                  </>
                ) : (
                  <>
                    {title} will {remove ? "remove" : "install"} <bdi>{keyOf(asking.item)}</bdi>{" "}
                    {remove ? "from" : "on"} <bdi>{computer}</bdi>.
                  </>
                )}
              </p>
              <p>
                {remove
                  ? removalNotice(engine, computer)
                  : "Plugins can run code. Only install this plugin if you trust its source."}
              </p>
            </>
          }
          confirmLabel={verb}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => {
            change(asking.item, asking.action);
            setAsking(undefined);
          }}
        />
      )}
    </div>
  );
}

const outbound = <Icon name="arrowRight" className="integrations-out" />;

/** One service can be in both lists: as a connector, and in a plugin. */
const alsoIn = (plugins: readonly string[]) =>
  `Also in the ${new Intl.ListFormat("en").format(plugins)} ${plugins.length === 1 ? "plugin" : "plugins"}`;

/** Why the available items aren't all here, said above them. */
function directoryProblem(noun: string, page: string, shown: boolean) {
  if (!shown) return `Couldn’t load available ${noun}.`;
  return page === "codex"
    ? `Couldn’t refresh available ${noun}.`
    : `Couldn’t load all available ${noun}.`;
}

function removalNotice(engine: IntegrationEngine, computer: string) {
  if (engine === "claude")
    return `Claude may delete this plugin’s saved settings and sign-ins. Its data folder will stay on ${computer}.`;
  if (engine === "antigravity")
    return "This removes the plugin’s files and settings. If Antigravity syncs this plugin, it may also disappear from your other devices.";
  return "This removes the plugin’s files and settings, including outside Matter.";
}

function Status({ state }: { state: Connector["state"] }) {
  if (state === "ready")
    return (
      <span className="integrations-ready">
        <Icon name="check" />
        Ready
      </span>
    );
  return {
    disabled: "Disabled",
    enabled: "Enabled",
    pending: "Still connecting",
    failed: "Couldn’t connect",
    "needs-auth": "Sign in to connect",
    available: "",
  }[state];
}

const DIRECTORY = {
  codex: { provider: "ChatGPT", url: "https://chatgpt.com/apps" },
  claude: { provider: "claude.ai", url: "https://claude.ai/customize/connectors" },
};
type Browse = (url: string, id?: string) => void;
const PAGE_SIZE = 60;

function Results({
  bridge,
  engine,
  pluginPage,
  accountEmail,
  rows,
  query,
  open,
  setup,
  check,
  changes,
  change,
  ask,
  loading,
  children,
}: {
  bridge: IntegrationsBridge;
  engine: IntegrationEngine;
  pluginPage: boolean;
  accountEmail: string | undefined;
  rows: readonly Connector[];
  query: string;
  open: Browse;
  setup: string | undefined;
  check(): void;
  changes: ReadonlyMap<string, Change> | undefined;
  change(item: Connector, action: ConnectorAction): void;
  ask(request: Confirmation): void;
  loading: boolean;
  /** How the available items stand, over their place in the list. */
  children: ReactNode;
}) {
  const account = engine !== "antigravity" && !pluginPage ? DIRECTORY[engine] : undefined;
  const noun = pluginPage ? "plugins" : "connectors";
  const search = useDeferredValue(query.trim().toLowerCase());
  const { current, available } = useMemo(() => {
    const current: Connector[] = [];
    const available: Connector[] = [];
    for (const item of rows) {
      if (
        search &&
        !item.name.toLowerCase().includes(search) &&
        !keyOf(item).toLowerCase().includes(search) &&
        !item.description?.toLowerCase().includes(search)
      )
        continue;
      (item.state === "available" ? available : current).push(item);
    }
    return { current, available };
  }, [rows, search]);
  const [page, setPage] = useState({ query, limit: PAGE_SIZE });
  const limit = page.query === query ? page.limit : PAGE_SIZE;

  function control(item: Connector, update?: Change) {
    if (update && "completed" in update) {
      return (
        <span role="status">{update.completed === "install" ? "Installed" : "Uninstalled"}</span>
      );
    }
    const pending = update && "pending" in update ? update.pending : undefined;
    if (pending === "queued" || pending === "install" || pending === "uninstall") {
      const label = { queued: "Queued", install: "Installing", uninstall: "Uninstalling" }[pending];
      return (
        <Button busy aria-label={`${label} ${item.name}`}>
          <WaitingWords>{label}</WaitingWords>
        </Button>
      );
    }
    return (
      <>
        {pending && <WorkingDots label={`Saving ${item.name}`} />}
        {actions(item, pending)}
      </>
    );
  }
  function actions(item: Connector, pending?: Pending) {
    const busy = pending !== undefined;
    const enabled = pending === "enable" || pending === "enable-app";
    const { id, name, marketplace, state } = item;
    if (pluginPage) {
      if (!validPluginName(id) || (marketplace && !validPluginName(marketplace)))
        return <>Manage in {agentEngineName(engine)}</>;
      if (state === "available" && marketplace)
        return (
          <Button
            aria-label={`Install ${name}`}
            onClick={() =>
              ask({
                item,
                action: {
                  engine,
                  name: id,
                  marketplace,
                  kind: "install",
                  ...(item.accountInstall ? { accountInstall: true } : {}),
                },
              })
            }
          >
            Install
          </Button>
        );
      const target =
        engine === "antigravity"
          ? ({ engine, name: id } as const)
          : marketplace
            ? { engine, name: id, marketplace }
            : undefined;
      if (!target) return <Status state={state} />;
      return (
        <>
          {item.removable && (
            <Tooltip label={`Uninstall ${name}`}>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`Uninstall ${name}`}
                icon={<Icon name="delete" />}
                onClick={() => ask({ item, action: { ...target, kind: "uninstall" } })}
              />
            </Tooltip>
          )}
          {engine === "antigravity" || item.switchable ? (
            <Switch
              label={name}
              busy={busy}
              checked={busy ? enabled : state === "enabled"}
              onChange={(on) => change(item, { ...target, kind: on ? "enable" : "disable" })}
            />
          ) : (
            <Status state={state} />
          )}
        </>
      );
    }
    if (account && (state === "available" || state === "needs-auth"))
      return (
        <>
          <Button
            aria-label={`Set up ${name} in ${account.provider}`}
            onClick={() => open(item.url ?? account.url, id)}
          >
            {state === "needs-auth" ? "Sign in" : "Connect"}
            {outbound}
          </Button>
          {id === setup && <Button onClick={() => check()}>Check again</Button>}
        </>
      );
    return (
      <>
        {!busy && <Status state={state} />}
        {engine === "codex" && accountEmail && item.switchable && validPluginName(id) && (
          <Switch
            label={name}
            busy={busy}
            checked={busy ? enabled : state !== "disabled"}
            onChange={(on) =>
              change(item, {
                engine,
                name: id,
                accountEmail,
                kind: on ? "enable-app" : "disable-app",
              })
            }
          />
        )}
      </>
    );
  }
  function row(item: Connector) {
    const update = changes?.get(keyOf(item));
    const pending = item.id === setup && item.state !== "ready";
    const description =
      update && "problem" in update ? (
        <ProblemNotice problem={update.problem} />
      ) : pending && account ? (
        `Finish setting up ${item.name} in ${account.provider}, then come back here.`
      ) : (
        item.description && (
          <span className="integration-description" title={item.description}>
            {item.description}
          </span>
        )
      );
    const source = item.marketplace ?? (item.plugins && alsoIn(item.plugins));
    return (
      <SettingRow
        key={keyOf(item)}
        name={item.name}
        icon={<ConnectorIcon item={item} bridge={bridge} />}
        description={
          source ? (
            <>
              {description}
              <bdi className="integration-source">{source}</bdi>
            </>
          ) : (
            description
          )
        }
      >
        {control(item, update)}
      </SettingRow>
    );
  }
  return (
    <>
      {!current.length && !available.length && !loading && (
        <ListState>
          {query.trim()
            ? `No matching ${noun}.`
            : pluginPage
              ? "No plugins installed."
              : "No connectors yet."}
        </ListState>
      )}
      {!!current.length && (
        <SettingsCard title={pluginPage ? "Installed plugins" : "Your connectors"}>
          {current.map(row)}
        </SettingsCard>
      )}
      {children}
      {!!available.length && (
        <SettingsCard title={`Available ${noun} · ${available.length.toLocaleString()}`}>
          {available.slice(0, limit).map(row)}
          {available.length > limit && (
            <Button variant="link" onClick={() => setPage({ query, limit: limit + PAGE_SIZE })}>
              Show more {noun}
            </Button>
          )}
        </SettingsCard>
      )}
    </>
  );
}

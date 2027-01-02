import {
  ActionMenu,
  Button,
  ConfirmModal,
  HandRow,
  Icon,
  type IconName,
  ListState,
  type MenuAction,
  ProblemNotice,
  SearchField,
  SettingRow,
  SettingsCard,
  Switch,
  Tooltip,
  useActionMenu,
  useInHand,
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
  validPluginName,
} from "../../contract/integrations.ts";
import { agentEngineName } from "../../sdk/agents.ts";
import { problemOf } from "../../sdk/errors.ts";
import { WaitingLine, WaitingWords, WorkingDots } from "../../ui/waiting.tsx";
import { OpenProgram } from "../EngineSetup.tsx";
import { ConnectorIcon } from "./ConnectorIcon.tsx";
import { type Change, keyOf, type Pending, useIntegrationLists } from "./integration-lists.ts";

interface IntegrationsProps {
  engine: IntegrationEngine;
  bridge: IntegrationsBridge;
  computer: string;
  shown: boolean;
  /** The engine is set up and signed in, as its own status says. */
  ready: boolean;
  openExternal(url: string): Promise<void>;
  /** The engine's status over its lists, with the account they are of. */
  status(account: string | undefined, manage: ReactNode): ReactNode;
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

/** What one engine has connected and installed, and what it could add: the
 * rest of its tab in Providers, under its status. */
export function Integrations({
  engine,
  bridge,
  computer,
  shown,
  ready,
  openExternal,
  status,
}: IntegrationsProps) {
  const away = useContext(ComputerAwayContext);
  const [asking, setAsking] = useState<Confirmation>();
  const [setup, setSetup] = useState<string>();
  // When the person left to set one up: a check after it has the answer.
  const [left, setLeft] = useState(0);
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
    checked,
    loadingDirectory,
    directoryFailed,
    hasDirectory,
    problem,
    setProblem,
  } = useIntegrationLists(bridge, computer, engine, shown, away, reset);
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

  const open = async (url: string, id?: string) => {
    const job = Symbol();
    request.current = job;
    returning.current = true;
    invalidate();
    setProblem(undefined);
    setSetup(id);
    setLeft(Date.now());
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

  const unavailable = list?.missing || list?.signedOut;
  // Signed in since the list was read: what it said no longer holds.
  const signedIn = useEffectEvent(() => {
    if (ready && unavailable && !read) check();
  });
  useEffect(() => {
    if (ready) signedIn();
  }, [ready]);

  const refreshLabel = `Refresh ${title} ${noun}`;
  const remove = asking?.action.kind === "uninstall";
  const verb = remove ? "Uninstall" : "Install";
  const manage = engine !== "antigravity" && !!list && !unavailable && (
    <Button
      variant="link"
      className="settings-quiet-link"
      onClick={() => open(DIRECTORY[engine].url)}
    >
      Manage in {DIRECTORY[engine].provider}
      {outbound}
    </Button>
  );
  return (
    <>
      {status(list?.accountEmail, manage)}
      {engine !== "antigravity" && (
        <SegmentedControl
          className="integrations-kinds"
          label={`${title} integrations`}
          value={pluginPage ? "plugins" : "connectors"}
          options={kinds}
          onChange={(kind) => select(kind === "plugins" ? `${engine}-plugins` : engine)}
        />
      )}
      <div className="integrations-head">
        <h3 className="matter-settings-card-title">
          {query.trim() ? "Search results" : pluginPage ? "Installed plugins" : "Your connectors"}
        </h3>
        <SearchField
          label={pluginPage ? "Search plugins" : "Search connectors"}
          placeholder={
            list && list.items.length > 1 && !partial && !list.directoryUnavailable
              ? `Search ${list.items.length.toLocaleString()} ${noun}`
              : `Search ${noun}`
          }
          value={query}
          onValue={(value) => {
            if (results.current) results.current.scrollTop = 0;
            setQuery(value);
          }}
          disabled={!!unavailable}
        />
        <Tooltip label={refreshLabel}>
          <Button
            variant="ghost"
            className="integrations-refresh"
            icon={<Icon name="reload" />}
            aria-label={refreshLabel}
            busy={checking}
            disabled={saving}
            onClick={() => check(true)}
          />
        </Tooltip>
      </div>
      <ProblemNotice problem={problem} />
      <div
        className="integrations-results"
        ref={results}
        // Matter's Terminal is on this same page, so coming back from it is no focus change.
        onPointerEnter={() => {
          if (engine === "antigravity" && returning.current) check();
        }}
      >
        {!list && checking && <WaitingLine>{`Checking ${title} ${noun}…`}</WaitingLine>}
        {unavailable && (
          <ListState>
            {list.missing
              ? `Set up ${title} to see its ${noun}.`
              : `Sign in to ${title} to see its ${noun}.`}
          </ListState>
        )}
        {list && !unavailable && (
          <>
            {engine === "antigravity" ? (
              <div className="integrations-elsewhere">
                <p>
                  To add, sign in to or remove plugins, open Antigravity and type{" "}
                  <code>/plugin</code>. Then start a new chat here.
                </p>
                <OpenProgram
                  engine={engine}
                  onOpen={() => {
                    returning.current = true;
                    invalidate();
                  }}
                />
              </div>
            ) : (
              pluginPage && (
                <p className="integrations-note">
                  Changes also apply to {title} outside Matter on {computer}.
                </p>
              )
            )}
            <Results
              bridge={bridge}
              engine={engine}
              pluginPage={pluginPage}
              accountEmail={list.accountEmail}
              rows={list.items}
              query={query}
              open={open}
              setup={setup}
              answered={!!setup && checked > left}
              checking={checking}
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
    </>
  );
}

const outbound = <Icon name="arrowRight" className="integrations-out" />;

/** One service can be in both lists: as a connector, and in a plugin. */
const alsoIn = (plugins: readonly string[]) =>
  `Also in the ${new Intl.ListFormat("en").format(plugins)} ${plugins.length === 1 ? "plugin" : "plugins"}`;

/** One line in the row. Pressed, the whole of it, and where it comes from. */
function Description({ item }: { item: Connector }) {
  const [open, setOpen] = useState(false);
  const source = item.marketplace ?? (item.plugins && alsoIn(item.plugins));
  const shown = item.description || source;
  if (!shown) return null;
  const whole = [item.description, source].filter(Boolean).join("\n");
  return (
    <button
      type="button"
      className="integration-description"
      aria-expanded={open}
      title={open ? undefined : whole}
      onClick={() => setOpen(!open)}
    >
      {open ? whole : shown}
    </button>
  );
}

/** A connector or plugin in the hand: one press, which opens its menu, saying
 * what it is over its acts, or, with nothing to do, reads that in its row. */
function ConnectorRow({
  item,
  icon,
  acts,
  said,
  problem,
  state,
  end,
}: {
  item: Connector;
  icon: ReactNode;
  acts: readonly MenuAction<{ icon: IconName }>[];
  /** What it must say now, under its name. */
  said: ReactNode;
  /** The change asked of it that failed. */
  problem: ReactNode;
  state: ReactNode;
  end: ReactNode;
}) {
  const menu = useActionMenu();
  const [open, setOpen] = useState(false);
  const whole = item.description ?? item.marketplace;
  return (
    <>
      <HandRow
        {...(acts.length > 0
          ? menu.button
          : whole
            ? { "aria-expanded": open, onClick: () => setOpen(!open) }
            : {})}
        icon={icon}
        name={item.name}
        line={said ?? (open && whole)}
        problem={problem}
        value={state}
        end={end && <span className="integrations-end">{end}</span>}
      />
      {acts.length > 0 && (
        <ActionMenu menu={menu} label={item.name} name={item.name} detail={whole} groups={[acts]} />
      )}
    </>
  );
}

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
/** A few to start with: the list is long, and most people search it. */
const FIRST_PAGE = 12;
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
  answered,
  checking,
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
  /** A check since the person left to set `setup` up has come back. */
  answered: boolean;
  checking: boolean;
  check(): void;
  changes: ReadonlyMap<string, Change> | undefined;
  change(item: Connector, action: ConnectorAction): void;
  ask(request: Confirmation): void;
  loading: boolean;
  /** How the available items stand, over their place in the list. */
  children: ReactNode;
}) {
  const hand = useInHand();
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
  const start = search ? PAGE_SIZE : FIRST_PAGE;
  const [page, setPage] = useState({ query, limit: start });
  const limit = page.query === query ? page.limit : start;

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
    // Nothing says a service is signed in, so only what is off is said.
    if (engine === "antigravity") return state === "disabled" && <Status state={state} />;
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
      const target = marketplace ? { engine, name: id, marketplace } : undefined;
      if (!target) return <Status state={state} />;
      return (
        <>
          {/* In the hand its row's menu has it. */}
          {item.removable && !hand && (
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
          {item.switchable ? (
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
          {id === setup &&
            (checking ? (
              <Button busy>
                <WaitingWords>Checking</WaitingWords>
              </Button>
            ) : (
              <Button onClick={() => check()}>Check again</Button>
            ))}
        </>
      );
    return (
      <>
        {/* A switch says on and off itself. Anything else about it is news. */}
        {!busy &&
          (!item.switchable || !["ready", "enabled", "disabled"].includes(state) ? (
            <Status state={state} />
          ) : (
            state === "enabled" && "Not ready"
          ))}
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
  /** In the hand, what its row's menu has: every act but its switch. */
  function handActs(item: Connector, update?: Change) {
    if (update && ("pending" in update || "completed" in update)) return [];
    const { id, name, marketplace, state } = item;
    const icon = "link" as const;
    if (account && (state === "available" || state === "needs-auth"))
      return [
        {
          label: `${state === "needs-auth" ? "Sign in at" : "Connect in"} ${account.provider}`,
          icon,
          onSelect: () => open(item.url ?? account.url, id),
        },
        ...(id === setup
          ? [{ label: "Check again", icon: "reload" as const, disabled: checking, onSelect: check }]
          : []),
      ];
    if (!pluginPage || engine === "antigravity" || !marketplace) return [];
    if (!validPluginName(id) || !validPluginName(marketplace)) return [];
    const target = { engine, name: id, marketplace };
    if (state === "available")
      return [
        {
          label: "Install",
          icon: "add" as const,
          onSelect: () =>
            ask({
              item,
              action: {
                ...target,
                kind: "install",
                ...(item.accountInstall ? { accountInstall: true } : {}),
              },
            }),
        },
      ];
    return item.removable
      ? [
          {
            label: `Uninstall ${name}`,
            icon: "delete" as const,
            danger: true,
            onSelect: () => ask({ item, action: { ...target, kind: "uninstall" } }),
          },
        ]
      : [];
  }
  function row(item: Connector) {
    const update = changes?.get(keyOf(item));
    const pending =
      item.id === setup && (item.state === "available" || item.state === "needs-auth");
    const description =
      update && "problem" in update ? (
        <ProblemNotice problem={update.problem} />
      ) : pending && account && answered && !checking ? (
        <span role="status">
          Not connected yet. Check the {engine === "codex" ? "account and workspace" : "account"} in{" "}
          {account.provider}.
        </span>
      ) : pending && account ? (
        `Finish setting up ${item.name} in ${account.provider}, then come back here.`
      ) : (
        <Description item={item} />
      );
    if (hand) {
      const acts = handActs(item, update);
      const failed = update !== undefined && "problem" in update;
      const waits = update && ("pending" in update || "completed" in update);
      // What its menu does isn't at the row's end too: a switch, or how it stands.
      const end = (acts.length === 0 || item.switchable || waits) && control(item, update);
      return (
        <ConnectorRow
          key={keyOf(item)}
          item={item}
          icon={<ConnectorIcon item={item} bridge={bridge} />}
          acts={acts}
          said={!failed && pending && account ? description : undefined}
          problem={failed && description}
          state={
            end ? undefined : item.state === "needs-auth" ? (
              "Sign in"
            ) : item.state === "available" ? (
              pluginPage ? (
                "Install"
              ) : (
                "Connect"
              )
            ) : (
              <Status state={item.state} />
            )
          }
          end={end}
        />
      );
    }
    return (
      <SettingRow
        key={keyOf(item)}
        name={item.name}
        icon={<ConnectorIcon item={item} bridge={bridge} />}
        description={description}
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
      {!current.length && !search && !!available.length && (
        <p className="integrations-note">
          {pluginPage ? "No plugins installed yet." : "Nothing connected yet."}
        </p>
      )}
      {!!current.length && (
        <SettingsCard
          {...(search ? { title: pluginPage ? "Installed plugins" : "Your connectors" } : {})}
        >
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

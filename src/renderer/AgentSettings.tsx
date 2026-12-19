import {
  AgentIcon,
  Button,
  Icon,
  ListState,
  MenuField,
  ProblemNotice,
  SettingRow,
  SettingsCard,
  StatusDot,
  TextField,
  Tooltip,
  useEscapeToClose,
} from "@matter/ui";
import { formatCompactTarget, parseCompactTarget } from "@matter/ui/host";
import { useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ENGINE_CHOICES, engineAccountLine, updateAdvice } from "../agent/engines.ts";
import type { AgentView } from "../agent/view.ts";
import type { AgentEngineChoice } from "../sdk/agents.ts";
import type { ConnectCommand } from "../sdk/desktop.ts";
import { type Problem, problemLine, problemOf } from "../sdk/errors.ts";
import {
  AUTO_COMPACT_MAX_TOKENS,
  AUTO_COMPACT_MIN_TOKENS,
  autoCompactTarget,
  type IdleCompactionMode,
  preference,
  type ResumeMode,
  withAutoCompactTarget,
  withPreference,
} from "../sdk/preferences.ts";
import { Working } from "../ui/conversation/marks.tsx";
import { copyText } from "../ui/copy.ts";
import { EngineSetup } from "./EngineSetup.tsx";
import {
  programWords,
  setupOf,
  setupWords,
  signsIn,
  standingOf,
  updateWords,
} from "./engine-standing.ts";
import { FallbackModel } from "./FallbackModel.tsx";
import { FIRST_USE_DETAIL, firstUseWords } from "./first-use.ts";
import { useComputer } from "./on-the-computer.tsx";
import { Advanced, Setting, SettingsStateContext } from "./settings/Setting.tsx";
import { useSettingsHeadComputer } from "./settings/SettingsComputer.tsx";
import { type AgentState, useAgent } from "./shell/agent.ts";

/** Install and sign in to agents; the message box’s picker chooses what runs. */
export function AgentSettings({
  openExternal,
  connectCommands,
}: {
  openExternal(url: string): void;
  connectCommands(): Promise<ConnectCommand[]>;
}) {
  const agent = useAgent();
  const { view, request } = agent;
  // The page needs the agent's view: opening it starts the agent if it hasn't.
  useEffect(() => void request({ type: "open" }), [request]);
  return (
    <>
      {!view &&
        (agent.ended ? (
          <div>
            <ProblemNotice
              problem={agent.ended.problem ?? { message: "Matter's agent stopped." }}
            />
            <Button size="sm" onClick={() => void request({ type: "open" })}>
              Start again
            </Button>
          </div>
        ) : (
          <ListState tone="loading">Loading agents…</ListState>
        ))}
      {view && <PathUnread agent={agent} view={view} />}
      {view && (
        <SettingsCard>
          {ENGINE_CHOICES.map((choice) => (
            <AgentRow
              key={choice.id}
              agent={agent}
              view={view}
              choice={choice}
              openExternal={openExternal}
            />
          ))}
        </SettingsCard>
      )}
      <SettingsCard>
        <Resume />
      </SettingsCard>
      <ContextCompaction />
      <Advanced page="agent">
        {view && <FallbackModel />}
        <Setting id="connect" stacked>
          <ConnectAgents commands={connectCommands} />
        </Setting>
      </Advanced>
    </>
  );
}

/** Matter couldn't read the terminal's PATH: said once for the page, as it
 * is Matter's and not an engine's, with Check again for every engine it
 * didn't find, which may be installed where it didn't look. */
function PathUnread({ agent, view }: { agent: AgentState; view: AgentView }) {
  const [checking, setChecking] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const missed = ENGINE_CHOICES.filter(({ id }) => {
    const program = view.engines[id]?.program;
    return program?.by === "none" && program.unread;
  });
  if (missed.length === 0 || dismissed) return null;
  return (
    <div className="settings-engine-unread" role="note">
      <p>
        Matter couldn't read your terminal's PATH, so an agent may be installed where it didn't
        look.
      </p>
      <div className="settings-engine-unread-actions">
        <Button
          size="sm"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await Promise.all(
              missed.map(({ id }) => agent.request({ type: "look-again", engine: id })),
            );
            setChecking(false);
          }}
        >
          {checking ? <Working label="Checking again" /> : "Check again"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label="Dismiss PATH notice"
          icon={<Icon name="close" />}
          onClick={() => setDismissed(true)}
        />
      </div>
    </div>
  );
}

/** Settings → Agent's Context card: idle compaction mode and per-engine
 * optional auto-compact targets (synced with the composer's context ring). */
const IDLE_COMPACTION_OPTIONS: { value: IdleCompactionMode; label: string }[] = [
  { value: "auto", label: "Compact automatically" },
  { value: "onReturn", label: "Compact when I return" },
  { value: "off", label: "Manual only" },
];

const TARGET_PRESET_VALUES = [150_000, 200_000, 300_000, 500_000, 750_000, 1_000_000] as const;

function CompactTargetRow({
  choice,
  current,
  editing,
  onStartEdit,
  onStopEdit,
  onSave,
}: {
  choice: AgentEngineChoice;
  current: number | undefined;
  editing: boolean;
  onStartEdit(): void;
  onStopEdit(): void;
  onSave(tokens: number | undefined): void;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string>();
  const errorId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else {
      setError(undefined);
      if (restoreFocus.current) {
        restoreFocus.current = false;
        rowRef.current?.querySelector<HTMLButtonElement>(".matter-menu-button")?.focus();
      }
    }
  }, [editing]);

  const presets: number[] = [...TARGET_PRESET_VALUES];
  if (current !== undefined && !presets.includes(current)) {
    presets.push(current);
    presets.sort((a, b) => a - b);
  }

  const close = () => {
    restoreFocus.current = true;
    setError(undefined);
    onStopEdit();
  };

  useEscapeToClose(close, editing, () => rowRef.current);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      onSave(undefined);
      close();
      return;
    }
    const parsed = parseCompactTarget(trimmed);
    if (parsed !== undefined) {
      onSave(parsed);
      close();
      return;
    }
    setError(
      `Enter ${formatCompactTarget(AUTO_COMPACT_MIN_TOKENS)}–${formatCompactTarget(AUTO_COMPACT_MAX_TOKENS)}.`,
    );
    inputRef.current?.focus();
  };

  return (
    <div ref={rowRef} className="settings-compact-target-row">
      <span className="settings-compact-target-engine">
        <AgentIcon engine={choice.id} />
        <span>{choice.name}</span>
      </span>
      {editing ? (
        <div className="settings-compact-target-editor">
          <div className="settings-compact-target-custom">
            <TextField
              ref={inputRef}
              size="sm"
              mono
              invalid={error !== undefined}
              className="settings-compact-target-input"
              aria-label={`Custom auto-compact target for ${choice.name}`}
              aria-describedby={error ? errorId : undefined}
              placeholder="750K or 1M"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (error) setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  commit();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
            />
            <Button size="sm" variant="primary" onClick={commit}>
              Save
            </Button>
            <Button size="sm" onClick={close}>
              Cancel
            </Button>
          </div>
          {error && (
            <p id={errorId} className="settings-compact-target-error" role="alert">
              {error}
            </p>
          )}
        </div>
      ) : (
        <MenuField
          label={`Auto-compact target for ${choice.name}`}
          value={current === undefined ? "default" : String(current)}
          options={[
            { value: "default", label: "Default" },
            ...presets.map((tokens) => ({
              value: String(tokens),
              label: formatCompactTarget(tokens),
            })),
            { value: "custom", label: "Custom…" },
          ]}
          onChange={(value) => {
            if (value === "custom") {
              setDraft(current !== undefined ? formatCompactTarget(current) : "");
              setError(undefined);
              onStartEdit();
              return;
            }
            const nextTokens = value === "default" ? undefined : Number(value);
            onSave(Number.isFinite(nextTokens) ? nextTokens : undefined);
          }}
        />
      )}
    </div>
  );
}

function ContextCompaction() {
  const state = useContext(SettingsStateContext);
  const [editingEngine, setEditingEngine] = useState<AgentEngineChoice["id"]>();
  if (!state) return null;
  const { values, apply } = state;
  const agents = values.agents ?? {};
  const idleMode = preference(agents, "idleCompaction");
  return (
    <SettingsCard title="Context">
      <Setting id="idleCompaction">
        {(name) => (
          <MenuField
            label={name}
            value={idleMode}
            options={IDLE_COMPACTION_OPTIONS}
            onChange={(value) =>
              apply({
                ...values,
                agents: withPreference(agents, "idleCompaction", value as IdleCompactionMode),
              })
            }
          />
        )}
      </Setting>
      <Setting id="autoCompactTargets" stacked>
        {() => (
          <div className="settings-compact-targets">
            {ENGINE_CHOICES.map((choice) => (
              <CompactTargetRow
                key={choice.id}
                choice={choice}
                current={autoCompactTarget(agents, choice.id)}
                editing={editingEngine === choice.id}
                onStartEdit={() => setEditingEngine(choice.id)}
                onStopEdit={() =>
                  setEditingEngine((active) => (active === choice.id ? undefined : active))
                }
                onSave={(tokens) =>
                  apply({
                    ...values,
                    agents: withAutoCompactTarget(agents, choice.id, tokens),
                  })
                }
              />
            ))}
          </div>
        )}
      </Setting>
    </SettingsCard>
  );
}

const RESUME_OPTIONS: { value: ResumeMode; label: string }[] = [
  { value: "always", label: "Always" },
  { value: "clean", label: "Updates & restarts" },
  { value: "ask", label: "Ask first" },
];

/** How interrupted work continues once Matter or its quark starts again. */
function Resume() {
  const state = useContext(SettingsStateContext);
  if (!state) return null;
  const { values, apply } = state;
  const agents = values.agents ?? {};
  return (
    <Setting id="resume">
      {(name) => (
        <MenuField
          label={name}
          value={preference(agents, "resume")}
          options={RESUME_OPTIONS}
          onChange={(value) =>
            apply({
              ...values,
              agents: withPreference(agents, "resume", value as ResumeMode),
            })
          }
        />
      )}
    </Setting>
  );
}

/** The command each outside agent adds Matter with, to copy: it starts the
 * home's bridge, which finds Matter wherever it listens. */
function ConnectAgents({ commands }: { commands: () => Promise<ConnectCommand[]> }) {
  const [shown, setShown] = useState<ConnectCommand[] | { problem: Problem }>();
  const [copied, setCopied] = useState<string>();
  // On opening, and again on each Retry.
  const read = useCallback(() => {
    let alive = true;
    setShown(undefined);
    commands().then(
      (value) => alive && setShown(value),
      (cause: unknown) => alive && setShown({ problem: problemOf(cause) }),
    );
    return () => {
      alive = false;
    };
  }, [commands]);
  useEffect(read, [read]);
  return (
    <div className="connect-agents">
      {shown === undefined ? (
        <p className="appearance-hint">
          Loading the commands <Working />
        </p>
      ) : "problem" in shown ? (
        <>
          <ProblemNotice className="settings-notice" problem={shown.problem} />
          <Button size="sm" onClick={() => void read()}>
            Retry
          </Button>
        </>
      ) : (
        shown.map(({ client, text }) => (
          <div key={client} className="connect-agent">
            <div className="connect-agent-head">
              <span>{client}</span>
              <Button
                size="sm"
                aria-label={`Copy the command for ${client}`}
                onClick={() =>
                  void copyText(text).then(
                    () => setCopied(client),
                    () => toast.error("Matter couldn't copy the command."),
                  )
                }
              >
                {copied === client ? "Copied" : "Copy"}
              </Button>
            </div>
            <pre className="confirm-details-code">{text}</pre>
          </div>
        ))
      )}
    </div>
  );
}

/** One engine: name, account, one changing status line, controls at its end. */
function AgentRow({
  agent,
  view,
  choice,
  openExternal,
}: {
  agent: AgentState;
  view: AgentView;
  choice: AgentEngineChoice;
  openExternal(url: string): void;
}) {
  const engine = choice.id;
  const computer = useComputer();
  // Where it stands, in its state's room: the computer's name is left to the
  // head where the head says it.
  const headNames = useSettingsHeadComputer() !== null;
  const there = computer === "this computer" || !headNames ? `On ${computer}` : "On that computer";
  const found = useContext(SettingsStateContext)?.found;
  const here = view.engines[engine];
  const installed = here?.install.state === "installed";
  const { request } = agent;
  // Each installed row asks once on entry, independently of the chosen engine.
  useEffect(() => {
    if (installed) void request({ type: "discover-options", engine });
  }, [installed, engine, request]);
  const standing = standingOf(here, view.session?.engine === engine ? view.session : null, choice);
  const discovery = here?.optionsDiscovery;
  // What it needs before its first use, as its one state says: its failed
  // download stands before its choices, which wait on it.
  const firstUse = here?.firstUse;
  const readyFailed = firstUse?.state === "failed" ? firstUse : undefined;
  const downloading =
    firstUse?.state === "downloading" ? firstUseWords(engine, firstUse) : undefined;
  const choicesFailed = !readyFailed && discovery?.state === "failed";
  const step = setupOf(standing) ? standing : undefined;
  const program = here ? programWords(here, computer) : undefined;
  const update = here ? updateWords(here, choice.name) : undefined;
  const older = here?.program.by === "person" ? here.program.older : undefined;
  const setup =
    step && !(step.kind === "signIn" && signsIn(choice))
      ? setupWords(engine, step, computer)
      : undefined;
  const status = update?.line
    ? { line: update.line, problem: here?.update?.state === "failed" }
    : readyFailed
      ? { line: firstUseWords(engine, readyFailed), problem: true }
      : downloading && !setup && !update?.line
        ? // Getting ready has the row's whole width, never its controls' corner.
          { line: `${downloading}…`, problem: false }
        : choicesFailed
          ? { line: problemLine(discovery.problem), problem: true }
          : (setup ?? { line: program?.line ?? "Checking…", problem: false });
  // Older programs that failed need an update before another read. Check again
  // also discovers a version installed outside Matter.
  const failedOlder = choicesFailed && older !== undefined;
  const advisory = older && !setup && !choicesFailed && !update?.line;
  // Not here yet: said beside the program it is, as every surface says it.
  const untilUsed = firstUse?.state === "needed" && !setup && !update?.line;
  const release = here?.release;
  const offered = release?.latest && !setup && !choicesFailed && !update?.line && !downloading;
  const after = offered
    ? release.by
      ? `${release.latest} available`
      : engine === "antigravity"
        ? "Updates itself"
        : `${release.latest} available. ${updateAdvice(false)}`
    : advisory
      ? older.tooOld
        ? "too old for this Matter"
        : "older than Matter was tried with"
      : untilUsed
        ? firstUseWords(engine, firstUse)
        : downloading && !setup && !update?.line
          ? FIRST_USE_DETAIL.toLowerCase()
          : undefined;
  const line = `${status.line}${after ? ` · ${after}` : ""}`;
  const detail = [
    line,
    ...(advisory
      ? [older.line, updateAdvice(here?.program.by === "person" && !!here.program.manager)]
      : []),
  ]
    .filter(Boolean)
    .join(". ");
  const setupControl = step && (
    <EngineSetup agent={agent} engine={engine} step={step} openExternal={openExternal} row />
  );
  return (
    <SettingRow
      name={choice.name}
      icon={<AgentIcon engine={engine} />}
      description={
        <>
          <span className="settings-engine-line">{engineAccountLine(choice)}</span>
          <MiddleCut
            className="settings-engine-program"
            text={status.line}
            {...(after ? { after } : {})}
            detail={detail}
            problem={!!status.problem}
            label={`${choice.name} status`}
          />
        </>
      }
      found={found?.setting === engine ? found.at : undefined}
    >
      {update?.control === "cancel" ? (
        <Button
          size="sm"
          aria-label={`Cancel ${choice.name}'s update`}
          onClick={() => request({ type: "cancel-update", engine })}
        >
          Cancel
        </Button>
      ) : (
        <>
          {update?.control === "update" && (
            <Button
              size="sm"
              aria-label={`Update ${choice.name}`}
              onClick={() => {
                const shown = here?.program;
                if (shown?.by === "person" && release?.by && release.latest)
                  void request({
                    type: "update-engine",
                    engine,
                    program: {
                      path: shown.path,
                      version: shown.version,
                      latest: release.latest,
                      by: release.by,
                    },
                  }).then((problem) => {
                    if (problem) toast.error(problemLine(problem));
                  });
              }}
            >
              Update
            </Button>
          )}
          {readyFailed && !update?.line && !step ? (
            // The person's Try again is their use of it: it downloads again.
            <Button
              size="sm"
              aria-label={`Get ${choice.name} ready again`}
              onClick={() => request({ type: "ready-engine", engine })}
            >
              Try again
            </Button>
          ) : downloading && !step ? (
            <Working label={`${downloading}…`} />
          ) : choicesFailed ? (
            <>
              {!failedOlder && discovery.problem.code !== "ENGINE_TOO_OLD" && signsIn(choice) && (
                <Button
                  size="sm"
                  aria-label={`Sign in to ${choice.name}`}
                  onClick={() => request({ type: "sign-in", engine })}
                >
                  Sign in
                </Button>
              )}
              {(!failedOlder || update?.control !== "update") && (
                <Button
                  size="sm"
                  aria-label={
                    failedOlder
                      ? `Check ${choice.name} again`
                      : `Read ${choice.name}'s choices again`
                  }
                  onClick={() =>
                    agent.request({
                      type: failedOlder ? "look-again" : "discover-options",
                      engine,
                    })
                  }
                >
                  {failedOlder ? "Check again" : "Try again"}
                </Button>
              )}
            </>
          ) : here?.update?.state === "failed" ? (
            <>
              {setupControl}
              <Button
                size="sm"
                aria-label={`Check ${choice.name} again`}
                onClick={() => request({ type: "look-again", engine })}
              >
                Check again
              </Button>
            </>
          ) : step ? (
            setupControl
          ) : (
            <>
              {standing.kind === "ready" && <StatusDot tone="ok" />}
              {standing.kind === "ready" && standing.as ? (
                <Tooltip label={standing.as}>
                  <span className="settings-engine-account">{standing.as}</span>
                </Tooltip>
              ) : (
                <span className="settings-engine-standing">
                  {standing.kind === "ready"
                    ? "Ready"
                    : standing.kind === "connecting"
                      ? `${standing.doing ?? "Connecting"}…`
                      : there}
                </span>
              )}
            </>
          )}
          {discovery?.state === "loading" && <Working label={`Loading ${choice.name}'s choices`} />}
        </>
      )}
    </SettingRow>
  );
}

/** `text` on one line, cut where the row is narrow, whole in its title: a
 * program line in its middle, so a path's start and its file both stay in
 * view; what failed at its end. `after`, a few words said of it, follows
 * whole, wrapping by words onto a line of their own where the row is narrow:
 * nothing of it is cut mid-word. */
function MiddleCut({
  text,
  after,
  className,
  problem,
  detail,
  label,
}: {
  text: string;
  after?: string;
  className: string;
  problem: boolean;
  detail: string;
  label: string;
}) {
  // What failed is a sentence: cut at its end. A path keeps its file in view.
  const keep = problem ? 0 : Math.min(18, Math.floor(text.length / 2));
  return (
    <span
      className={className}
      title={detail}
      role="status"
      aria-label={label}
      data-problem={problem || undefined}
    >
      <span className="settings-engine-program-line">
        <span role={problem ? "alert" : undefined}>{text.slice(0, text.length - keep)}</span>
        <span>{text.slice(text.length - keep)}</span>
      </span>
      {after && <span className="settings-engine-program-after">{` · ${after}`}</span>}
    </span>
  );
}

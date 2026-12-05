import { type CSSProperties, useEffect, useRef, useState } from "react";
import type { AgentQuota } from "../../sdk/agent-state.ts";
import type { AgentEngineChoice } from "../../sdk/agents.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { AgentIcon } from "../AgentIcon.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { resetTime, useClockStyle, useNow } from "../relative-time.ts";
import { usePersonAct } from "./controls.ts";

/** A token count, short: "950", "28.7K", "57K", "200K", "1.2M". */
function tokens(count: number): string {
  const short = (value: number, digits: number) => value.toFixed(digits).replace(/\.0$/, "");
  if (count >= 1_000_000) return `${short(count / 1_000_000, 1)}M`;
  if (count >= 1000) return `${short(count / 1000, count >= 100_000 ? 0 : 1)}K`;
  return String(count);
}

/** How full a meter is, as its colour: the warning colour from 80%. */
function tone(percent: number, reached = false): "ok" | "near" | "reached" {
  return reached || percent >= 100 ? "reached" : percent >= 80 ? "near" : "ok";
}

function Bar({
  label,
  percent,
  level,
}: {
  label: string;
  percent: number;
  level: "ok" | "near" | "reached";
}) {
  return (
    <meter
      className="conversation-bar"
      data-tone={level}
      aria-label={label}
      min={0}
      max={100}
      value={Math.min(100, Math.max(0, percent))}
    />
  );
}

/** The context as a ring, filled as far as it is used. */
function Ring({ percent, level }: { percent: number; level: "ok" | "near" | "reached" }) {
  const used = Math.min(100, Math.max(0, percent));
  return (
    <meter
      className="conversation-ring"
      aria-label="Context"
      min={0}
      max={100}
      value={used}
      data-tone={level}
      style={{ "--used": `${used}%` } as CSSProperties}
    />
  );
}

/** Compacts the context between turns; the conversation's compaction line
 * reports how it went. */
function Compact({
  running,
  compacting,
  onCompact,
}: {
  running: boolean;
  compacting: boolean;
  onCompact(): void;
}) {
  return (
    <button
      type="button"
      className="conversation-switch"
      disabled={running || compacting}
      onClick={onCompact}
    >
      {compacting ? "Compacting…" : "Compact"}
    </button>
  );
}

/** The context and the plan's limits: a quiet ring for the context, the
 * warning when a limit is close, and when one reached resets; all of it,
 * with each window's reset, a click away. No cost: on a plan it is a price
 * nobody pays, and nobody acts on it. */
export function Usage({
  usage,
  quota,
  engine,
  compact,
  running,
}: {
  usage?: { used: number; size: number } | undefined;
  quota?: AgentQuota | undefined;
  /** The agent whose plan the limits are, named over them. */
  engine?: Pick<AgentEngineChoice, "id" | "name"> | undefined;
  /** Whose context the panel's Compact compacts. */
  compact?: ConversationAddress | undefined;
  running: boolean;
}) {
  const { open, setOpen, wrap, trigger } = usePopoverMenu();
  const now = useNow();
  const clock = useClockStyle();
  const act = usePersonAct();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const button = trigger.current;
    panel.current?.focus();
    return () => button?.focus();
  }, [open, trigger]);
  const [compacting, setCompacting] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  // Compact closes the panel: the compaction line shows how it goes, and the
  // panel opens again only to say why one failed.
  const compactNow = async (owner: ConversationAddress) => {
    setOpen(false);
    setProblem(undefined);
    setCompacting(true);
    const result = await act(owner, { op: "compact" });
    setCompacting(false);
    if (!result.ok) {
      setProblem(result.problem);
      setOpen(true);
    }
  };
  if (!usage && !quota) return null;
  const context = usage ? (usage.used / usage.size) * 100 : undefined;
  const plan = quota?.windows.filter((window) => window.scope === "plan") ?? [];
  const fullest = plan.reduce<AgentQuota["windows"][number] | undefined>(
    (worst, window) => (!worst || window.usedPercent > worst.usedPercent ? window : worst),
    undefined,
  );
  const reached = quota?.state === "reached";
  const level =
    reached || (fullest && fullest.usedPercent >= 100)
      ? "reached"
      : quota?.state === "near" || (fullest && fullest.usedPercent >= 80)
        ? "near"
        : "ok";
  return (
    <span ref={wrap} className="conversation-usage">
      <button
        type="button"
        ref={trigger}
        className="conversation-switch conversation-usage-toggle"
        aria-label="Usage"
        aria-expanded={open}
        data-tone={level}
        onClick={() => setOpen(!open)}
      >
        {reached && fullest?.resetsAt ? (
          <span>Limit reached · {resetTime(fullest.resetsAt, now, clock)}</span>
        ) : // The ring alone: the count and the plan's limits are a click away.
        context !== undefined ? (
          <Ring percent={context} level={tone(context)} />
        ) : (
          <span>{reached ? "Limit reached" : "Usage"}</span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          tabIndex={-1}
          className="matter-menu conversation-menu conversation-usage-panel"
          role="dialog"
          aria-label="Usage"
        >
          {usage && context !== undefined && (
            <div className="conversation-usage-row">
              <span>Context</span>
              <Bar label="Context" percent={context} level={tone(context)} />
              <span className="conversation-usage-value">
                {tokens(usage.used)} of {tokens(usage.size)}
                {compact && (
                  <Compact
                    running={running}
                    compacting={compacting}
                    onCompact={() => void compactNow(compact)}
                  />
                )}
              </span>
            </div>
          )}
          {problem && (
            <p className="conversation-usage-note" data-tone="near" role="alert">
              {problemLine(problem)}
            </p>
          )}
          {engine && quota && (quota.windows.length > 0 || quota.note) && (
            <p className="conversation-usage-agent">
              <AgentIcon engine={engine.id} />
              {engine.name}
            </p>
          )}
          {quota?.note && <p className="conversation-usage-note">{quota.note}</p>}
          {quota?.windows.map((window) => (
            <div key={window.id} className="conversation-usage-row">
              <span>{window.label}</span>
              <Bar
                label={window.label}
                percent={window.usedPercent}
                level={tone(window.usedPercent)}
              />
              <span>
                {Math.round(window.usedPercent)}%
                {window.resetsAt ? ` · resets ${resetTime(window.resetsAt, now, clock)}` : ""}
              </span>
            </div>
          ))}
          {quota?.extraUsage && (
            <p className="conversation-usage-note" data-tone="near">
              Over your plan's limit: extra use is billed
            </p>
          )}
        </div>
      )}
    </span>
  );
}

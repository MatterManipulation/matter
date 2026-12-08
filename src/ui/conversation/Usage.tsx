import { type CSSProperties, useContext, useEffect, useRef, useState } from "react";
import type { AgentQuota, AgentState } from "../../sdk/agent-state.ts";
import type { AgentEngineChoice } from "../../sdk/agents.ts";
import type { ConversationAddress } from "../../sdk/conversations.ts";
import { type Problem, problemLine } from "../../sdk/errors.ts";
import { AUTO_COMPACT_MAX_TOKENS, AUTO_COMPACT_MIN_TOKENS } from "../../sdk/preferences.ts";
import { AgentIcon } from "../AgentIcon.tsx";
import { usePopoverMenu } from "../menu.tsx";
import { resetTime, useClockStyle, useNow } from "../relative-time.ts";
import { usePersonAct } from "./controls.ts";
import { ConversationHostContext } from "./host.ts";

/** Claude Code's native buffer below `autoCompactWindow` (33K tokens). */
const CLAUDE_AUTO_COMPACT_BUFFER = 33_000;

/** A token count, short: "950", "28.7K", "57K", "200K", "1.2M". */
function tokens(count: number): string {
  const short = (value: number, digits: number) => value.toFixed(digits).replace(/\.0$/, "");
  if (count >= 1_000_000) return `${short(count / 1_000_000, 1)}M`;
  if (count >= 1000) return `${short(count / 1000, count >= 100_000 ? 0 : 1)}K`;
  return String(count);
}

/** Parses a person's token input such as "250K", "0.5M", or "250000" within bounds. */
export function parseCompactTarget(raw: string, maxSize: number): number | undefined {
  const match = raw
    .trim()
    .toLowerCase()
    .match(/^(\d+(?:\.\d+)?)\s*(k|m)?$/);
  if (!match) return undefined;
  const value = Number.parseFloat(match[1] ?? "");
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2];
  const multiplier = unit === "m" ? 1_000_000 : unit === "k" || value < 1_000 ? 1_000 : 1;
  const parsed = Math.round(value * multiplier);
  const ceiling = Math.min(
    AUTO_COMPACT_MAX_TOKENS,
    maxSize > 0 ? maxSize - 1 : AUTO_COMPACT_MAX_TOKENS,
  );
  if (parsed < AUTO_COMPACT_MIN_TOKENS || parsed > ceiling) return undefined;
  return parsed;
}

/** Preset token targets that fit below `size`, always starting with `undefined` (Default). */
function targetPresets(size: number): readonly (number | undefined)[] {
  if (size >= 800_000) return [undefined, 200_000, 300_000, 500_000];
  if (size >= 350_000) return [undefined, 150_000, 200_000, 300_000];
  if (size > 150_000) return [undefined, 100_000, 150_000];
  if (size > AUTO_COMPACT_MIN_TOKENS) return [undefined, AUTO_COMPACT_MIN_TOKENS];
  return [undefined];
}

/** How full a meter is, as its colour: the warning colour from 80%. */
function tone(percent: number, reached = false): "ok" | "near" | "reached" {
  return reached || percent >= 100 ? "reached" : percent >= 80 ? "near" : "ok";
}

function Bar({
  label,
  percent,
  level,
  tickPercent,
  tickTitle,
}: {
  label: string;
  percent: number;
  level: "ok" | "near" | "reached";
  tickPercent?: number | undefined;
  tickTitle?: string | undefined;
}) {
  const bar = (
    <meter
      className="conversation-bar"
      data-tone={level}
      aria-label={label}
      min={0}
      max={100}
      value={Math.min(100, Math.max(0, percent))}
    />
  );
  if (tickPercent === undefined) return bar;
  const left = Math.min(98, Math.max(2, tickPercent));
  return (
    <span className="conversation-bar-wrap">
      {bar}
      <span
        className="conversation-bar-tick"
        style={{ "--tick": `${left}%` } as CSSProperties}
        title={tickTitle}
        aria-hidden="true"
      />
    </span>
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
 * with each window's reset and this engine's auto-compact target, a click
 * away. No cost: on a plan it is a price nobody pays, and nobody acts on it. */
export function Usage({
  usage,
  quota,
  engine,
  compact,
  compacting: backgroundCompacting = false,
  running,
}: {
  usage?: AgentState["usage"] | undefined;
  quota?: AgentQuota | undefined;
  /** The agent whose plan the limits are, named over them. */
  engine?: Pick<AgentEngineChoice, "id" | "name"> | undefined;
  /** Whose context the panel's Compact compacts. */
  compact?: ConversationAddress | undefined;
  /** Background idle or target compaction is currently running. */
  compacting?: boolean | undefined;
  running: boolean;
}) {
  const { open, setOpen, wrap, trigger } = usePopoverMenu();
  const host = useContext(ConversationHostContext);
  const now = useNow();
  const clock = useClockStyle();
  const act = usePersonAct();
  const panel = useRef<HTMLDivElement>(null);
  const [editingCustom, setEditingCustom] = useState(false);
  const [customDraft, setCustomDraft] = useState("");
  const [customError, setCustomError] = useState<string>();
  const customCancelled = useRef(false);
  const customInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setEditingCustom(false);
      setCustomError(undefined);
      return;
    }
    const button = trigger.current;
    panel.current?.focus();
    return () => button?.focus();
  }, [open, trigger]);

  useEffect(() => {
    if (editingCustom) customInput.current?.focus();
  }, [editingCustom]);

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

  const targetStore = engine ? host?.autoCompactTarget : undefined;
  const savedTarget = engine && targetStore ? targetStore.get(engine.id) : undefined;
  const isClaude = engine?.id === "claude";
  const expectedClaudeCap =
    savedTarget !== undefined
      ? Math.max(AUTO_COMPACT_MIN_TOKENS, savedTarget - CLAUDE_AUTO_COMPACT_BUFFER)
      : undefined;
  // Prefer Claude's live reported threshold only when it matches the saved
  // target (a rested session still holds its last connection's threshold).
  const reportedMatches =
    usage?.autoCompactThreshold !== undefined &&
    savedTarget !== undefined &&
    expectedClaudeCap !== undefined &&
    usage.autoCompactThreshold <= savedTarget &&
    usage.autoCompactThreshold >= expectedClaudeCap - 50_000;
  const effectiveCap =
    savedTarget !== undefined
      ? isClaude
        ? reportedMatches
          ? usage.autoCompactThreshold
          : expectedClaudeCap
        : savedTarget
      : undefined;

  const context = usage ? (usage.used / usage.size) * 100 : undefined;
  const contextLevel =
    usage && context !== undefined
      ? effectiveCap !== undefined
        ? tone((usage.used / effectiveCap) * 100)
        : tone(context)
      : "ok";
  const tickPercent =
    usage && effectiveCap !== undefined && effectiveCap < usage.size
      ? (effectiveCap / usage.size) * 100
      : undefined;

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

  const presets = usage ? targetPresets(usage.size) : [undefined];
  const isPreset = presets.includes(savedTarget);
  const maxCustom = usage
    ? Math.min(AUTO_COMPACT_MAX_TOKENS, usage.size > 0 ? usage.size - 1 : AUTO_COMPACT_MAX_TOKENS)
    : 0;
  const allowsCustom = maxCustom >= AUTO_COMPACT_MIN_TOKENS;

  const commitCustom = () => {
    if (customCancelled.current) {
      customCancelled.current = false;
      return;
    }
    if (!engine || !targetStore || !usage) {
      setEditingCustom(false);
      setCustomError(undefined);
      return;
    }
    const trimmed = customDraft.trim();
    if (!trimmed) {
      targetStore.set(engine.id, undefined);
      setCustomError(undefined);
    } else {
      const parsed = parseCompactTarget(trimmed, usage.size);
      if (parsed !== undefined) {
        targetStore.set(engine.id, parsed);
        setCustomError(undefined);
      } else {
        setCustomError(`Enter ${tokens(AUTO_COMPACT_MIN_TOKENS)}–${tokens(maxCustom)}.`);
      }
    }
    setEditingCustom(false);
  };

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
          <Ring percent={context} level={contextLevel} />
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
              <Bar
                label="Context"
                percent={context}
                level={contextLevel}
                tickPercent={tickPercent}
                tickTitle={
                  effectiveCap !== undefined
                    ? `Auto-compacts around ${tokens(effectiveCap)}`
                    : undefined
                }
              />
              <span className="conversation-usage-value">
                {tokens(usage.used)} of {tokens(usage.size)}
                {compact && (
                  <Compact
                    running={running}
                    compacting={compacting || backgroundCompacting}
                    onCompact={() => void compactNow(compact)}
                  />
                )}
              </span>
            </div>
          )}
          {usage && engine && targetStore && (
            <div className="conversation-usage-target">
              <div className="conversation-usage-target-row">
                <span className="conversation-usage-target-label">
                  Auto-compact ({engine.name})
                </span>
                <fieldset
                  className="conversation-usage-pills"
                  aria-label={`Auto-compact target for ${engine.name}`}
                >
                  {presets.map((preset) => {
                    const active = !editingCustom && savedTarget === preset;
                    return (
                      <button
                        key={preset ?? "default"}
                        type="button"
                        className="conversation-usage-pill"
                        aria-pressed={active}
                        data-active={active ? "" : undefined}
                        onMouseDown={(event) => {
                          // Prevent custom input's onBlur from overwriting a preset click.
                          if (editingCustom) event.preventDefault();
                        }}
                        onClick={() => {
                          customCancelled.current = true;
                          setEditingCustom(false);
                          setCustomError(undefined);
                          targetStore.set(engine.id, preset);
                        }}
                      >
                        {preset === undefined ? "Default" : tokens(preset)}
                      </button>
                    );
                  })}
                  {allowsCustom &&
                    (editingCustom ? (
                      <input
                        ref={customInput}
                        type="text"
                        className="conversation-usage-custom"
                        aria-label={`Custom auto-compact target for ${engine.name}`}
                        placeholder="250K"
                        value={customDraft}
                        onChange={(event) => setCustomDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            customCancelled.current = false;
                            commitCustom();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            event.stopPropagation();
                            customCancelled.current = true;
                            setEditingCustom(false);
                            setCustomError(undefined);
                            panel.current?.focus();
                          }
                        }}
                        onBlur={commitCustom}
                      />
                    ) : (
                      <button
                        type="button"
                        className="conversation-usage-pill"
                        aria-pressed={!isPreset && savedTarget !== undefined}
                        data-active={!isPreset && savedTarget !== undefined ? "" : undefined}
                        onClick={() => {
                          customCancelled.current = false;
                          setCustomError(undefined);
                          setCustomDraft(savedTarget !== undefined ? tokens(savedTarget) : "");
                          setEditingCustom(true);
                        }}
                      >
                        {!isPreset && savedTarget !== undefined ? tokens(savedTarget) : "Custom"}
                      </button>
                    ))}
                </fieldset>
              </div>
              {customError && (
                <p className="conversation-usage-note" data-tone="near" role="alert">
                  {customError}
                </p>
              )}
              <p className="conversation-usage-note">
                {savedTarget === undefined
                  ? `Uses ${engine.name}'s built-in compaction when context fills up.`
                  : isClaude && effectiveCap !== undefined
                    ? `Saved for ${engine.name} · compacts natively around ${tokens(effectiveCap)}.`
                    : `Saved for ${engine.name} · compacts right after a turn crosses ${tokens(savedTarget)}.`}
              </p>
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

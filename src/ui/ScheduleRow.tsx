import { type ReactNode, useState } from "react";
import type { AgentControlResult } from "../sdk/agent-controls.ts";
import type { ClockStyle } from "../sdk/clock.ts";
import type { Problem } from "../sdk/errors.ts";
import { nextRunText, repeatText, type ScheduleView, scheduleName } from "../sdk/schedules.ts";
import { ActionMenu, type MenuAction, type MenuGroups, useActionMenu } from "./action-menu.tsx";
import { useScheduleChanges } from "./conversation/schedules.ts";
import { Icon, type IconName } from "./icons.tsx";
import { ProblemNotice, Switch } from "./primitives.tsx";
import { resetTime, useNow } from "./relative-time.ts";
import { Tooltip } from "./Tooltip.tsx";

/** What the person just asked of a schedule, shown at once until main answers. */
type Asked = { on: boolean } | "remove" | "run";

/**
 * One schedule, as Settings → Schedules and a conversation's clock list it:
 * its message on one line; how it repeats and when it runs next, or Paused;
 * why its last run didn't go; the conversation it writes to, where one is
 * given; a switch, and a menu with Edit, Run now and Delete. Continue at
 * reset's is Matter's own and offers only Delete.
 */
export function ScheduleRow({
  schedule,
  clock,
  conversation,
  onEdit,
}: {
  schedule: ScheduleView;
  clock: ClockStyle;
  /** The conversation it writes to, named, which a press opens: Settings lists every one's. */
  conversation?: { name: string; icon?: ReactNode; onOpen(): void } | undefined;
  onEdit(schedule: ScheduleView): void;
}) {
  const now = useNow();
  const [asked, setAsked] = useState<Asked>();
  const [problem, setProblem] = useState<Problem>();
  const name = scheduleName(schedule.text);
  const fixed = schedule.repeat.kind === "reset";
  const scheduleChanges = useScheduleChanges();
  const ask = async (what: Asked, work: () => Promise<AgentControlResult>) => {
    setAsked(what);
    setProblem(undefined);
    const result = await work();
    setAsked(undefined);
    if (!result.ok) setProblem(result.problem);
  };
  const on = typeof asked === "object" ? asked.on : schedule.on;
  const { last, repeat, next } = schedule;
  const oneOff = repeat.kind === "once" || repeat.kind === "reset";
  const when =
    asked === "run"
      ? "Running…"
      : oneOff && !on && last?.outcome === "sent"
        ? `Sent ${resetTime(last.at, now, clock)}`
        : !on
          ? "Paused"
          : next !== undefined
            ? `Next run ${nextRunText(next, now)}`
            : undefined;
  const menu = useActionMenu({ disabled: asked !== undefined });
  const remove: MenuAction<{ icon: IconName }> = {
    label: "Delete",
    icon: "delete",
    danger: true,
    onSelect: () => void ask("remove", () => scheduleChanges.remove(schedule.id)),
  };
  const groups: MenuGroups = fixed
    ? [[remove]]
    : [
        [
          { label: "Edit", icon: "pencil", onSelect: () => onEdit(schedule) },
          {
            label: "Run now",
            icon: "run",
            onSelect: () => void ask("run", () => scheduleChanges.runNow(schedule.id)),
          },
        ],
        [remove],
      ];
  return (
    <li className="schedule-row" data-on={on ? "" : undefined} {...menu.target}>
      <div className="schedule-row-words">
        <span className="schedule-row-message">{name}</span>
        <span className="schedule-row-when">
          {[repeatText(repeat, clock), when].filter(Boolean).join(" · ")}
        </span>
        {last?.outcome === "skipped" && asked !== "run" && (
          <span className="schedule-row-problem">{last.reason}</span>
        )}
        {conversation && (
          <button
            type="button"
            className="schedule-row-conversation"
            aria-label={`Open ${conversation.name}`}
            onClick={conversation.onOpen}
          >
            {conversation.icon}
            <span>{conversation.name}</span>
          </button>
        )}
        {problem && <ProblemNotice problem={problem} />}
      </div>
      <div className="schedule-row-controls">
        {!fixed && (
          <Switch
            label={name}
            checked={on}
            busy={asked !== undefined}
            onChange={(next) => {
              if (repeat.kind === "reset") return;
              void ask({ on: next }, () =>
                scheduleChanges.update(schedule.id, { text: schedule.text, repeat, on: next }),
              );
            }}
          />
        )}
        <Tooltip label="More">
          <button
            {...menu.button}
            type="button"
            className="schedule-row-more-button"
            aria-label={`More for ${name}`}
            disabled={asked !== undefined}
          >
            <Icon name="more" />
          </button>
        </Tooltip>
        <ActionMenu menu={menu} label={`More for ${name}`} groups={groups} />
      </div>
    </li>
  );
}

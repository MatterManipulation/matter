import { type ReactNode, useState } from "react";
import type { AgentControlResult } from "../sdk/agent-controls.ts";
import type { ClockStyle } from "../sdk/clock.ts";
import type { Problem } from "../sdk/errors.ts";
import { nextRunText, repeatText, type ScheduleView, scheduleName } from "../sdk/schedules.ts";
import { ActionMenu, type MenuAction, type MenuGroups, useActionMenu } from "./action-menu.tsx";
import { useScheduleChanges } from "./conversation/schedules.ts";
import { HandRow } from "./hand-row.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { Button, ProblemNotice, Switch } from "./primitives.tsx";
import { resetTime, useNow } from "./relative-time.ts";
import { Tooltip } from "./Tooltip.tsx";
import { useInHand } from "./use-compact.ts";

/** Where Settings groups a schedule: what stopped first, then what
 * comes, what is paused, and one-offs that had their run. */
export const SCHEDULE_GROUPS = ["Needs you", "Up next", "Paused", "Past"] as const;
export type ScheduleGroup = (typeof SCHEDULE_GROUPS)[number];
export function scheduleGroup({ on, last, repeat }: ScheduleView): ScheduleGroup {
  if (!on && last?.outcome === "stopped") return "Needs you";
  if (on) return "Up next";
  return last && (repeat.kind === "once" || repeat.kind === "reset") ? "Past" : "Paused";
}

/** What the person just asked of a schedule, shown at once until main answers. */
type Asked = { on: boolean } | "remove" | "run";

/**
 * One schedule, as Settings → Schedules and a conversation's clock list it:
 * its message, or what a check looks for, on one line; how it repeats, or why
 * it stopped or its last run didn't go; the conversation it writes to, where
 * one is given; when it runs next; a switch, or Restart for a check that
 * stopped; and a menu with Edit, Run now and Delete. A check is its agent's
 * to edit. Continue at reset's is Matter's own and offers only Delete. In the
 * hand Settings' row is one press, which opens the menu, with the conversation
 * and Restart in it; the switch stays at its end.
 */
export function ScheduleRow({
  schedule,
  clock,
  conversation,
  reads = [],
  onEdit,
}: {
  schedule: ScheduleView;
  clock: ClockStyle;
  /** The conversation it writes to, named, which a press opens: Settings lists every one's. */
  conversation?: { name: string; icon?: ReactNode; onOpen(): void } | undefined;
  /** The quarks and connectors a check reads, as the person knows them. */
  reads?: readonly { name: string; icon?: ReactNode }[];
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
  const { last, repeat, next, check } = schedule;
  const group = scheduleGroup(schedule);
  const often = repeatText(repeat, clock);
  const rule = reads.length
    ? `Checks ${new Intl.ListFormat(clock.locale, { type: "conjunction" }).format(reads.map((each) => each.name))} ${often.charAt(0).toLowerCase()}${often.slice(1)}`
    : often;
  // Only a run that failed is said: that one went is the conversation's to show.
  const wrong =
    asked === "run" || !(last?.outcome === "stopped" || last?.outcome === "skipped")
      ? undefined
      : last.reason;
  const when =
    asked === "run"
      ? "Running…"
      : group === "Past" && last?.outcome === "sent"
        ? `Sent ${resetTime(last.at, now, clock)}`
        : !conversation && group === "Paused"
          ? // Settings says it over the group.
            group
          : on && next !== undefined
            ? nextRunText(next, now)
            : undefined;
  const turn = (to: boolean) => {
    if (repeat.kind === "reset") return;
    void ask({ on: to }, () =>
      scheduleChanges.update(schedule.id, { text: schedule.text, repeat, on: to }),
    );
  };
  const menu = useActionMenu({ disabled: asked !== undefined });
  const remove: MenuAction<{ icon: IconName }> = {
    label: "Delete",
    icon: "delete",
    danger: true,
    onSelect: () => void ask("remove", () => scheduleChanges.remove(schedule.id)),
  };
  const hand = useInHand() && conversation !== undefined;
  const beside: MenuAction<{ icon: IconName }>[] = hand
    ? [
        ...(group === "Needs you"
          ? [{ label: "Restart", icon: "restart" as const, onSelect: () => turn(true) }]
          : []),
        {
          label: `Open ${conversation.name}`,
          icon: "conversation" as const,
          onSelect: conversation.onOpen,
        },
      ]
    : [];
  const groups: MenuGroups = fixed
    ? [...(beside.length > 0 ? [beside] : []), [remove]]
    : [
        [
          ...beside,
          ...(check
            ? []
            : [
                {
                  label: "Edit",
                  icon: "pencil" as const,
                  onSelect: () => onEdit(schedule),
                },
              ]),
          // A check that stopped restarts first.
          ...(group === "Needs you"
            ? []
            : [
                {
                  label: "Run now",
                  icon: "run" as const,
                  onSelect: () => void ask("run", () => scheduleChanges.runNow(schedule.id)),
                },
              ]),
        ],
        [remove],
      ];
  if (hand)
    return (
      <li>
        <HandRow
          {...menu.button}
          icon={reads[0]?.icon ?? <Icon name="clock" />}
          name={name}
          line={
            <>
              {[rule, when].filter(Boolean).join(" · ")}
              {wrong && (
                <span className="matter-hand-row-wrong" data-tone="danger">
                  {wrong}
                </span>
              )}
            </>
          }
          problem={problem && <ProblemNotice problem={problem} />}
          aria-label={`More for ${name}`}
          disabled={asked !== undefined}
          end={
            !fixed &&
            group !== "Needs you" && (
              <Switch label={name} checked={on} busy={asked !== undefined} onChange={turn} />
            )
          }
        />
        <ActionMenu menu={menu} label={name} groups={groups} />
      </li>
    );
  return (
    <li
      className="schedule-row"
      data-idle={!on && group !== "Needs you" ? "" : undefined}
      {...menu.target}
    >
      {conversation && (
        <span className="schedule-row-icons" aria-hidden="true">
          {(reads.length ? reads : [{ name: "", icon: undefined }]).map((each) => (
            <span className="schedule-row-icon" key={each.name}>
              {each.icon ?? <Icon name="clock" />}
            </span>
          ))}
        </span>
      )}
      <div className="schedule-row-words">
        <span className="schedule-row-message">{name}</span>
        <span className="schedule-row-rule">{rule}</span>
        {wrong && <span className="schedule-row-problem">{wrong}</span>}
        {problem && <ProblemNotice problem={problem} />}
      </div>
      {conversation && (
        <button
          type="button"
          className="schedule-row-conversation"
          aria-label={`Open ${conversation.name}`}
          onClick={conversation.onOpen}
        >
          {conversation.icon}
          <span>{conversation.name}</span>
          <Icon name="arrowRight" />
        </button>
      )}
      <div className="schedule-row-controls">
        {when && <span className="schedule-row-when">{when}</span>}
        {group === "Needs you" ? (
          <Button
            size="sm"
            aria-label={`Restart ${name}`}
            busy={asked !== undefined}
            onClick={() => turn(true)}
          >
            Restart
          </Button>
        ) : (
          !fixed && <Switch label={name} checked={on} busy={asked !== undefined} onChange={turn} />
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
        <ActionMenu
          menu={menu}
          label={`More for ${name}`}
          name={name}
          detail={rule}
          groups={groups}
        />
      </div>
    </li>
  );
}

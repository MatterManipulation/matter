import { AGENT_ENGINE_NAMES, type AgentEngine } from "./agents.ts";
import { type ClockStyle, clockText } from "./clock.ts";
import type { ConversationAddress } from "./conversations.ts";

/** Days of the week, as `Date.getDay` numbers them: Sunday is 0. */
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A day and time on the computer's clock, `YYYY-MM-DDTHH:MM`, as a date
 * and a time field give them: no zone, so a change of zone moves nothing. */
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
export interface ClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}
/** A clock reading's parts, or nothing for a day the calendar doesn't have. */
export function clockParts(reading: string): ClockParts | undefined {
  const match = CLOCK.exec(reading);
  if (!match) return undefined;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60
    ? { year, month, day, hour, minute }
    : undefined;
}

export type { ScheduleDraft, ScheduleRepeat } from "./schedules-schema.ts";

import type { ScheduleRepeat } from "./schedules-schema.ts";

/** What a schedule's last run did, and when it was handled: its message
 * went, or it was skipped, and why. */
export type ScheduleLast =
  | { outcome: "sent"; at: number }
  /** `reason`: a sentence that stands alone, saying what happened. */
  | { outcome: "skipped"; at: number; reason: string }
  /** A check ran and found nothing new. */
  | { outcome: "checked"; at: number }
  /** A check failed, or a tool it uses changed: it is off until someone
   * restarts it. `detail` is its agent's to read, never the person's. */
  | { outcome: "stopped"; at: number; reason: string; detail: string };

/** Continue at reset's one run: "continue" at the instant (milliseconds)
 * the usage limit that failed `turn` resets, whatever the clock's zone,
 * skipped once the conversation has moved on or to another engine. Only
 * Matter sets one, and it can't be changed: the person removes it. */
export interface ResetRule {
  kind: "reset";
  at: number;
  turn: string;
  engine: AgentEngine;
}
/** The engines whose account's connectors Matter calls with no turn. */
export const CONNECTOR_ENGINES = ["claude", "codex"] as const satisfies readonly AgentEngine[];
export type ConnectorEngine = (typeof CONNECTOR_ENGINES)[number];
/** A connector a check reads, as its card and row name it: each engine has
 * its own account, so its own Gmail. */
export const connectorTitle = ({ engine, name }: { engine: ConnectorEngine; name: string }) =>
  `${name} in ${AGENT_ENGINE_NAMES[engine]}`;
/** A connector as what a check reads is named across Matter: `claude/Gmail`. */
export const sourceOf = ({ engine, name }: { engine: ConnectorEngine; name: string }) =>
  `${engine}/${name}`;
/** How any schedule runs: as someone set it, or Continue at reset's. */
export type ScheduleRule = ScheduleRepeat | ResetRule;

/** A schedule as Matter's window shows it. */
export interface ScheduleView {
  id: string;
  text: string;
  repeat: ScheduleRule;
  on: boolean;
  /** The conversation it writes to: one life of a quark's agent never gets another's. */
  conversation: ConversationAddress;
  /** What its conversation's agent is called, for a quark's agent. */
  agent?: string;
  /** It is a check: the quarks it reads, by ID, and the connectors, each by
   * its name and the engine whose account brings it. */
  check?: { quarks: string[]; connectors: { engine: ConnectorEngine; name: string }[] };
  /** The turn its last run started is still at work. */
  running?: true;
  /** When it runs next, while it is on. */
  next?: number;
  last?: ScheduleLast;
}

/** Every conversation's schedules as Matter's window shows them, and
 * whether Matter can't save them now (`unsaved`): until a write succeeds. */
export interface ScheduleBook {
  schedules: ScheduleView[];
  unsaved?: true;
}

/** A time of day as `style` writes it. */
const clockTime = (hour: number, minute: number, style: ClockStyle) =>
  clockText(new Date(2000, 0, 1, hour, minute), style);

/** A weekday's name as `locale` writes it, from a Sunday in 2023. */
export const dayName = (day: Weekday, width: "short" | "long" = "short", locale?: string) =>
  new Date(2023, 0, 1 + WEEKDAYS.indexOf(day)).toLocaleDateString(locale, { weekday: width });

/** How a schedule repeats, in a few words: the form, its runs in the
 * conversation and Matter's card for an agent's schedule all say it so. */
export function repeatText(repeat: ScheduleRule, style: ClockStyle): string {
  const { locale } = style;
  if (repeat.kind === "reset") {
    const at = new Date(repeat.at);
    const day = at.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
    return `Once · ${day} at ${clockTime(at.getHours(), at.getMinutes(), style)}`;
  }
  if (repeat.kind === "once") {
    const at = clockParts(repeat.at);
    if (!at) return repeat.at;
    const day = new Date(at.year, at.month - 1, at.day).toLocaleDateString(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
    return `Once · ${day} at ${clockTime(at.hour, at.minute, style)}`;
  }
  if (repeat.kind === "hours")
    return repeat.every === 1 ? "Every hour" : `Every ${repeat.every} hours`;
  if (repeat.kind === "minutes") return `Every ${repeat.every} minutes`;
  const at = clockTime(repeat.hour, repeat.minute, style);
  const days = repeat.days.join();
  if (days === WEEKDAYS.join()) return `Every day at ${at}`;
  if (days === "mon,tue,wed,thu,fri") return `Weekdays at ${at}`;
  if (days === "sun,sat") return `Weekends at ${at}`;
  return `Every ${repeat.days.map((day) => dayName(day, "short", locale)).join(", ")} at ${at}`;
}

/** When a schedule runs next, from `now`, as its row says it: "in 1m",
 * "in 12m", "in 2h", "in 3d". A window's `now` can be half a minute old, so
 * it rounds: a check every 5 minutes never says 6. */
export function nextRunText(next: number, now: number): string {
  const minutes = Math.max(1, Math.round((next - now) / 60_000));
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.floor(hours / 24)}d`;
}

const NAME_MAX = 80;
/** A schedule's name in lists and tool answers: its message's first line, a
 * long one cut after a word. */
export const scheduleName = (text: string) => {
  const line = text.trim().split("\n")[0] ?? "";
  if (line.length <= NAME_MAX) return line;
  const cut = line.slice(0, NAME_MAX);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : NAME_MAX - 1)}…`;
};

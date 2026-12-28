import type { TimeFormat } from "./preferences.ts";

/** How clock times are written: in the time format the person chose
 * (Settings → General), in `locale`, the page's own language when none. */
export interface ClockStyle {
  format: TimeFormat;
  locale?: string;
}

/** Midnight of the computer's day that `at` falls on. */
export const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** How many of the computer's days before `now` the one `at` falls on is.
 * Rounded, as a day the clocks change on isn't 24 hours long. */
export const daysSince = (at: number, now: number) =>
  Math.round((dayOf(now) - dayOf(at)) / 86_400_000);

/** The hour cycle a time format asks for; none leaves it to the language. */
const cycles: Record<TimeFormat, Intl.DateTimeFormatOptions> = {
  system: {},
  "12h": { hourCycle: "h12" },
  "24h": { hourCycle: "h23" },
};

/** A clock time as the person reads it, with seconds where asked. Every
 * clock time Matter shows is written here. */
export function clockText(at: Date | number, { format, locale }: ClockStyle, seconds = false) {
  return new Date(at).toLocaleTimeString(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
    ...cycles[format],
  });
}

/** Whether the clock reads in 24 hours: as the format says, or as the language writes it. */
function twentyFourHours({ format, locale }: ClockStyle): boolean {
  if (format !== "system") return format === "24h";
  const { hourCycle } = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions();
  return hourCycle === "h23" || hourCycle === "h24";
}

/** A time of day, "HH:MM", as a field the person types in shows it: "16:30",
 * or "4:30 PM", in the format they chose, so `clockOf` reads it back. */
export function clockField(time: string, style: ClockStyle): string {
  const parts = /^(\d{2}):(\d{2})$/.exec(time);
  if (!parts) return time;
  const hour = Number(parts[1]);
  if (twentyFourHours(style)) return time;
  return `${hour % 12 || 12}:${parts[2]} ${hour < 12 ? "AM" : "PM"}`;
}

/** A time of day the person typed, as "HH:MM", in either format ("16:30",
 * "4:30 pm", "4pm", "0930"); none for anything else. */
export function clockOf(typed: string): string | undefined {
  const parts = /^\s*(\d{1,2})(?:[:.]?(\d{2}))?\s*(?:([ap])\.?\s*m?\.?)?\s*$/i.exec(typed);
  if (!parts) return undefined;
  const [, hourText, minuteText = "0", half] = parts;
  let hour = Number(hourText);
  const minute = Number(minuteText);
  if (minute > 59) return undefined;
  if (half) {
    if (hour < 1 || hour > 12) return undefined;
    hour = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  } else if (hour > 23) return undefined;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

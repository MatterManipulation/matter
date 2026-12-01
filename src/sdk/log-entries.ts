/** The one format of a quark's own log, which Matter writes and the window
 * reads back: one line per entry, `<ISO time> <level> <message> <fields>`. */
export const LOG_LEVELS = ["info", "warn", "error"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** How many of a quark's last lines its Log tab shows. */
export const QUARK_LOG_SHOWN = 1_000;

/** The most of a message, and of its fields as JSON, a line keeps. */
const LOG_MESSAGE_MAX = 2_048;
const LOG_FIELDS_MAX = 8_192;

const cut = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** A message or its fields kept to one line: a backslash written `\\`, a
 * line break `\n`, so `logText` reads back exactly what was written. */
const oneLine = (text: string) => text.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n");

/** A line's text as it was written, line breaks and backslashes included. */
export function logText(written: string): string {
  return written.replace(/\\([\\n])/g, (_escape, kept: string) => (kept === "n" ? "\n" : "\\"));
}

/** One entry as its line: its message, and its fields as JSON after it, each
 * kept to that one line. */
export function logLine(
  at: Date,
  level: LogLevel,
  message: string,
  fields: string | undefined,
): string {
  const text = oneLine(cut(message, LOG_MESSAGE_MAX));
  return `${at.toISOString()} ${level} ${text}${fields ? ` ${oneLine(cut(fields, LOG_FIELDS_MAX))}` : ""}\n`;
}

/** A line read back: when, how serious, and the rest as written. A line
 * that isn't an entry reads whole, as information. */
export function parseLogLine(line: string): { at: string; level: LogLevel; text: string } {
  const match = /^(\S+) (info|warn|error) (.*)$/.exec(line);
  if (!match) return { at: "", level: "info", text: line };
  return { at: match[1] ?? "", level: match[2] as LogLevel, text: match[3] ?? "" };
}

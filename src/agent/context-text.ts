import type { ContextItem } from "../sdk/context-items.ts";
import { type GluonRef, gluonLines } from "../sdk/gluons.ts";

/** The time on this computer's clock, as a message that goes to an agent ends
 * with: en-GB names the zones it knows ("EET") and gives any other's offset. */
export function timeLine(at: number, zone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
    timeZoneName: "short",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((each) => each.type === type)?.value ?? "";
  const day = `${part("year")}-${part("month")}-${part("day")}`;
  return `Matter: ${day} ${part("hour")}:${part("minute")} ${part("timeZoneName")} (${part("weekday")})`;
}

/**
 * What a message carries beside its words, as an agent reads it, or none
 * when it carries nothing: each file, link or text, then a pointer per
 * gluon, which it follows with the owning quark's tools. The frame is Matter's, so what an
 * item says stays data: it can't close the frame.
 */
export function contextText({
  context = [],
  gluons = [],
}: {
  context?: readonly ContextItem[];
  gluons?: readonly GluonRef[];
}): string | undefined {
  if (!context.length && !gluons.length) return undefined;
  const lines = context.map((item) => {
    switch (item.kind) {
      case "file":
        return `- ${item.title ? `${item.title}: ` : ""}the ${item.folder ? "folder" : "file"} ${item.path}`;
      case "link":
        return `- ${item.title ? `${item.title}: ` : ""}${item.url}`;
      case "text":
        return `- ${item.title}:\n${item.text}`;
      default:
        return item satisfies never;
    }
  });
  if (gluons.length) lines.push(gluonLines(gluons));
  const body = lines.join("\n").replaceAll("</context>", "<\\/context>");
  return `Matter adds what came with this message:\n<context>\n${body}\n</context>`;
}

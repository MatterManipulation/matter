import type { Notification } from "@matter/sdk/backend";
import type { Reminder } from "./service.js";

/** Reminders due together share one notification. */
export function notificationOf(due: readonly Reminder[]): Notification | undefined {
  const [first] = due;
  if (!first) return undefined;
  if (due.length === 1) return { title: first.title, key: first.title };
  return {
    title: `${due.length} reminders`,
    body: Array.from(due.map((r) => r.title).join(", "))
      .slice(0, 500)
      .join(""),
  };
}

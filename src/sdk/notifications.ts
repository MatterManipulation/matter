import type { notificationSchema } from "./notifications-schema.ts";

/** Delivered now (including an already visible quark), or held for consent or on Matter's mark. */
export type NotificationOutcome = "shown" | "waiting";

export type QuarkNotification = typeof notificationSchema.Type;

/** How much one notification holds, in code points: what
 * `notificationSchema` checks, for a quark that composes one from a person's
 * names to fit it inside them. */
export const NOTIFICATION_LIMITS = {
  titleChars: 120,
  bodyChars: 500,
  keyChars: 128,
} as const;

/** At most this many notifications a minute from one quark to the person; more are refused with NOTIFICATIONS_LIMIT and detail.retryAt. */
export const QUARK_NOTIFICATIONS_PER_MINUTE = 5;

/** At most this many notes a minute from one quark to one agent (Matter's,
 * or one whose address it was given), each of which can start a turn on the
 * person's engine; past it, a note is refused. */
export const MATTER_AGENT_NOTES_PER_MINUTE = 10;

/** At most this many unseen notifications per quark; the oldest goes. */
export const UNSEEN_PER_QUARK = 10;

/** A notification the person hasn't seen yet, as main keeps and the window shows it. */
export interface UnseenNotification {
  id: string;
  /** The quark that sent it, its title stamped by main from its manifest. */
  quark: { id: string; title: string; installation: string };
  notification: QuarkNotification;
  /** When it arrived, in milliseconds. */
  at: number;
}

/** What the window shows of quarks' notifications. */
export interface NotificationsView {
  /** The notifications not seen yet, oldest first. */
  unseen: UnseenNotification[];
  /** Each quark's answer to whether it may notify; one never asked has none. */
  allowed: Record<string, boolean>;
}

/** An agent address crossing the wire is bounded equally on main and the window. */
export const AGENT_ADDRESS_MAX = 512;

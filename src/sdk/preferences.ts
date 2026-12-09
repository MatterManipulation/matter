import { picked } from "./agent-choices.ts";
import type { AgentEngine, ToolCalls } from "./agents.ts";
import type { Person } from "./person.ts";
import type {
  AgentPreferences,
  Favourite,
  Preferences,
  ViewPreferences,
} from "./preferences-schema.ts";
import type { Problem } from "./problems.ts";

/** How Matter tells the person an agent finished or needs them, while Matter
 * isn't in front: a system notification, a sound, both, or neither. With
 * notifications on, a conversation that finishes while Matter is in front
 * shows a card too. */
export const NOTIFY_CHOICES = ["off", "notification", "sound", "both"] as const;
export type NotifyChoice = (typeof NOTIFY_CHOICES)[number];

/** Whether `choice` notifies and whether it sounds: Settings' two switches. */
export const notifyParts = (choice: NotifyChoice) => ({
  notification: choice === "notification" || choice === "both",
  sound: choice === "sound" || choice === "both",
});

/** The choice Settings' two switches make. */
export const notifyOf = ({ notification, sound }: { notification: boolean; sound: boolean }) =>
  notification ? (sound ? "both" : "notification") : sound ? "sound" : "off";

/** How Matter handles agents interrupted when Matter or a quark stops,
 * restarts, updates, or crashes:
 * - `always`: continue automatically (pausing with a Continue button on a
 *   crash loop or after 24 hours).
 * - `clean`: continue automatically after clean restarts and updates, but
 *   pause with a Continue button after a crash.
 * - `ask`: never continue automatically; show a Continue button and hold
 *   queued follow-ups until the person confirms. */
export const RESUME_MODES = ["always", "clean", "ask"] as const;
export type ResumeMode = (typeof RESUME_MODES)[number];

/** Normalises the stored `resume` preference (including legacy booleans) into a `ResumeMode`. */
function resumeMode(preferences: Pick<AgentPreferences, "resume">): ResumeMode {
  const value = preferences.resume;
  if (value === "clean") return "clean";
  if (value === "ask" || value === false) return "ask";
  return "always";
}

/** How Matter handles long idle conversations (≥ 200K tokens):
 * - `auto`: Claude compacts automatically before its prompt cache expires;
 *   other engines offer Compact and send on return.
 * - `onReturn`: offer Compact and send when returning after idle.
 * - `off`: manual compaction only. */
export const IDLE_COMPACTION_MODES = ["auto", "onReturn", "off"] as const;
export type IdleCompactionMode = (typeof IDLE_COMPACTION_MODES)[number];

/** Bounds for a per-engine auto-compact token target. Claude's native
 * `autoCompactWindow` requires at least 100,000 tokens. */
export const AUTO_COMPACT_MIN_TOKENS = 100_000;
export const AUTO_COMPACT_MAX_TOKENS = 2_000_000;

/** A context at or over this many tokens is worth compacting after idle. */
export const COMPACT_SUGGESTED_TOKENS = 200_000;

/** How clock times read: as the person's language writes them, or 12- or 24-hour. */
export const TIME_FORMATS = ["system", "12h", "24h"] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];

export type {
  AgentPreferences,
  Favourite,
  LimitFallback,
  Preferences,
  ShortcutBinding,
  ViewPreferences,
} from "./preferences-schema.ts";
export type PreferenceKey = keyof Preferences;
/** Every preference, as Matter acts on it. */
type Chosen = Omit<Required<Preferences>, "quickAnswers" | "resume"> & {
  quickAnswers: Preferences["quickAnswers"];
  resume: ResumeMode;
};

export const DEFAULT_PREFERENCES = {
  notify: "notification",
  timeFormat: "system",
  resume: "always",
  send: "enter",
  toolCalls: "showAll",
  wrapCode: false,
  fallback: "wait",
  shortcuts: [],
  favourites: [],
  agentChoices: [],
  quickAnswers: undefined,
  idleCompaction: "auto",
  autoCompactTargets: [],
} as const satisfies Chosen;

/** Whether `value` is `key`'s default: shortcuts are by none bound, and
 * favourites by none starred. Agents'
 * work has none of its own to fall back on (`toolCallsShown`), so a choice
 * of it is always kept. */
const isDefault = (key: PreferenceKey, value: unknown) =>
  key === "shortcuts" ||
  key === "favourites" ||
  key === "agentChoices" ||
  key === "autoCompactTargets"
    ? Array.isArray(value) && value.length === 0
    : key === "resume"
      ? value === DEFAULT_PREFERENCES.resume || value === true
      : key !== "toolCalls" && value === DEFAULT_PREFERENCES[key];

/** How much of agents' work conversations show: the person's choice, or,
 * where they made none, as Settings → You says: someone who doesn't write code
 * gets Zen, anyone else all of it. Read here, never written at the welcome. */
export function toolCallsShown(
  preferences: ViewPreferences,
  { codes }: Pick<Person, "codes">,
): ToolCalls {
  return preferences.toolCalls ?? (codes === false ? "zen" : DEFAULT_PREFERENCES.toolCalls);
}

/** A preference's value as Matter acts on it: the person's, or its default. */
export type PreferenceValue<Key extends PreferenceKey> = Chosen[Key];
/** A record that may hold `Key`: the half of the preferences that does, and
 * not the other, which has no key in common with it. */
type Holding<Key extends PreferenceKey> = { readonly [K in Key]?: Preferences[K] };

/** A preference's value, of the half that holds it: the person's, or its default. */
export const preference = <Key extends PreferenceKey>(
  preferences: Holding<Key>,
  key: Key,
): Chosen[Key] =>
  (key === "resume"
    ? resumeMode(preferences as Pick<AgentPreferences, "resume">)
    : (preferences[key] ?? DEFAULT_PREFERENCES[key])) as Chosen[Key];

/** `preferences` with `key` at `value`, left out when that is its default. */
export function withPreference<Key extends PreferenceKey, P extends Holding<Key>>(
  preferences: P,
  key: Key,
  value: Chosen[Key],
): P {
  const { [key]: _old, ...rest } = preferences;
  return (isDefault(key, value) ? rest : { ...rest, [key]: value }) as P;
}

/** How many models the person can star. */
export const FAVOURITES_LIMIT = 64;

/** `list` with `favourite` starred, or unstarred where it is starred, by its
 * engine and model; with `FAVOURITES_LIMIT` starred, none more. */
export function favouritesToggled(
  list: readonly Favourite[],
  favourite: Favourite,
): readonly Favourite[] {
  const same = (each: Favourite) =>
    each.engine === favourite.engine && each.model === favourite.model;
  if (list.some(same)) return list.filter((each) => !same(each));
  return list.length < FAVOURITES_LIMIT ? [...list, favourite] : list;
}

/** Only what differs from the defaults, as Settings writes it. */
export const sparsePreferences = <P extends Preferences>(preferences: P): P =>
  Object.fromEntries(
    Object.entries(preferences).filter(
      ([key, value]) => value !== undefined && !isDefault(key as PreferenceKey, value),
    ),
  ) as P;

/** One half of the preferences as main read it, or why it can't be read:
 * then Settings shows that, and nothing writes its file until the person
 * chooses the defaults over it. */
export type PreferencesSnapshot<P extends Preferences> =
  | { ok: true; preferences: P }
  | { ok: false; problem: Problem };
export type ViewPreferencesSnapshot = PreferencesSnapshot<ViewPreferences>;
export type AgentPreferencesSnapshot = PreferencesSnapshot<AgentPreferences>;

/** A pick replaces only that engine's last choice. A model change clears its old effort. */
export function rememberAgentChoice(
  preferences: AgentPreferences,
  engine: AgentEngine,
  id: string,
  value: string,
): AgentPreferences {
  const entries = preference(preferences, "agentChoices");
  const choices = picked(
    entries.find((entry) => entry.engine === engine)?.choices ?? {},
    id,
    value,
  );
  const rest = entries.filter((entry) => entry.engine !== engine);
  return withPreference(
    preferences,
    "agentChoices",
    Object.keys(choices).length ? [...rest, { engine, choices }] : rest,
  );
}

/** The person's optional auto-compact token target for `engine`, or undefined for its default. */
export function autoCompactTarget(
  preferences: AgentPreferences,
  engine: AgentEngine,
): number | undefined {
  return preference(preferences, "autoCompactTargets").find((entry) => entry.engine === engine)
    ?.tokens;
}

/** `preferences` with `engine`'s auto-compact target set to `tokens`, or cleared when undefined. */
export function withAutoCompactTarget(
  preferences: AgentPreferences,
  engine: AgentEngine,
  tokens: number | undefined,
): AgentPreferences {
  const rest = preference(preferences, "autoCompactTargets").filter(
    (entry) => entry.engine !== engine,
  );
  return withPreference(
    preferences,
    "autoCompactTargets",
    tokens !== undefined ? [...rest, { engine, tokens }] : rest,
  );
}

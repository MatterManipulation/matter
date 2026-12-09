import * as Schema from "effect/Schema";
import { AgentEngine, TOOL_CALLS } from "./agents.ts";

import { SEND_KEYS } from "./chat.ts";

import {
  AUTO_COMPACT_MAX_TOKENS,
  AUTO_COMPACT_MIN_TOKENS,
  FAVOURITES_LIMIT,
  IDLE_COMPACTION_MODES,
  NOTIFY_CHOICES,
  RESUME_MODES,
  TIME_FORMATS,
} from "./preferences.ts";

import { parseShortcut } from "./shortcuts.ts";

// Not in `preferences.ts`: the window loads that, and holds no Effect Schema until Effect is a module it shares.
/** What takes a conversation over when its plan's usage limit ends a turn:
 * an engine and the model it runs, by the value that engine's model choice
 * offers; or `wait`, and it goes on by itself as the limit resets. */
const limitFallbackSchema = Schema.Struct({
  engine: AgentEngine,
  model: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
});

export type LimitFallback = typeof limitFallbackSchema.Type;

/** A model the person starred in an agent's picker: its engine, its value in
 * that engine's model choice, and its name as that list read when starred,
 * which the star's list shows without reading every engine's list. */
const favouriteSchema = Schema.Struct({
  ...limitFallbackSchema.fields,
  name: Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
});

export type Favourite = typeof favouriteSchema.Type;

/** The most shortcuts a person rebinds, and keys one command holds. */
const SHORTCUTS_LIMIT = 512;

const KEYS_PER_COMMAND = 4;

/** A shortcut as Matter writes it ("Mod+Shift+D"). */
export const shortcutKeysSchema = Schema.String.check(
  Schema.isMaxCodePoints(64),
  Schema.makeFilter((text) => typeof parseShortcut(text) !== "string" || "Not a shortcut"),
);

/** A command the person bound to other keys than its defaults: one of
 * Matter's, or a quark's by its installation, by its key; no keys takes its
 * shortcut away. The list is in the order they were set, the latest last,
 * which settles two commands on the same keys: the one set later runs. */
const shortcutSchema = Schema.Struct({
  quark: Schema.optional(Schema.String.check(Schema.isBetweenCodePoints(1, 128))),
  command: Schema.String.check(Schema.isPattern(/^[a-z][A-Za-z0-9]{0,63}$/)),
  keys: Schema.Array(shortcutKeysSchema).check(Schema.isMaxLength(KEYS_PER_COMMAND)),
});

export type ShortcutBinding = typeof shortcutSchema.Type;

/** How the person reads and drives Matter on the device in front of them:
 * the view's half of the preferences (`docs/architecture/home.md`). Each is
 * its default until the person changes it. Settings writes it sparse: a
 * value equal to its default is left out, so a default changed later reaches
 * everyone who never chose, and a key that is there is one the person
 * changed. The schema fixes the file's field order; optional values may be
 * undefined, which JSON leaves out. */
export const viewPreferencesSchema = Schema.Struct({
  /** How a finished turn or a request is told while Matter isn't in front;
   * with notifications on, another conversation's finish shows a card while it is. */
  notify: Schema.optional(Schema.Literals(NOTIFY_CHOICES)),
  timeFormat: Schema.optional(Schema.Literals(TIME_FORMATS)),
  /** When Enter sends in every message box. */
  send: Schema.optional(Schema.Literals(SEND_KEYS)),
  /** How much of agents' work conversations show. */
  toolCalls: Schema.optional(Schema.Literals(TOOL_CALLS)),
  wrapCode: Schema.optional(Schema.Boolean),
  /** The commands bound to keys other than their defaults. */
  shortcuts: Schema.optional(
    Schema.Array(shortcutSchema).check(
      Schema.isMaxLength(SHORTCUTS_LIMIT),
      Schema.makeFilter(
        (list) =>
          new Set(list.map((each) => `${each.quark ?? ""}:${each.command}`)).size === list.length ||
          "Each command is bound once",
      ),
    ),
  ),
});

export type ViewPreferences = typeof viewPreferencesSchema.Type;

const autoCompactTargetSchema = Schema.Struct({
  engine: AgentEngine,
  tokens: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(AUTO_COMPACT_MIN_TOKENS),
    Schema.isLessThanOrEqualTo(AUTO_COMPACT_MAX_TOKENS),
  ),
});

/** What a computer's agents start and carry on with, kept in its home and
 * read there by its agents: the computer's half of the preferences, written
 * sparse as the view's is. */
export const agentPreferencesSchema = Schema.Struct({
  /** The last model and effort the person picked, per engine. */
  agentChoices: Schema.optional(
    Schema.Array(
      Schema.Struct({
        engine: AgentEngine,
        choices: Schema.Record(
          Schema.String.check(Schema.isBetweenCodePoints(1, 256)),
          Schema.String.check(Schema.isBetweenCodePoints(1, 512)),
        ).check(Schema.makeFilter((choices) => Object.keys(choices).length <= 2)),
      }),
    ).check(
      Schema.isMaxLength(64),
      Schema.makeFilter(
        (entries) => new Set(entries.map((entry) => entry.engine)).size === entries.length,
      ),
    ),
  ),
  /** How turns interrupted when Matter or a quark stops, updates, restarts,
   * or crashes are continued (`"always"`, `"clean"`, `"ask"`). Legacy booleans
   * (`true` / `false`) decode and map to `"always"` / `"ask"`. */
  resume: Schema.optional(Schema.Union([Schema.Literals(RESUME_MODES), Schema.Boolean])),
  fallback: Schema.optional(Schema.Union([Schema.Literal("wait"), limitFallbackSchema])),
  quickAnswers: Schema.optional(
    Schema.Struct({
      ...limitFallbackSchema.fields,
      fallback: Schema.optional(limitFallbackSchema),
    }),
  ),
  /** The models starred in agents' pickers, in the order starred. */
  favourites: Schema.optional(
    Schema.Array(favouriteSchema).check(Schema.isMaxLength(FAVOURITES_LIMIT)),
  ),
  /** How long idle conversations (≥ 200K tokens) are compacted. */
  idleCompaction: Schema.optional(Schema.Literals(IDLE_COMPACTION_MODES)),
  /** Optional auto-compact token cap per engine. */
  autoCompactTargets: Schema.optional(
    Schema.Array(autoCompactTargetSchema).check(
      Schema.isMaxLength(64),
      Schema.makeFilter(
        (entries) => new Set(entries.map((entry) => entry.engine)).size === entries.length,
      ),
    ),
  ),
});

export type AgentPreferences = typeof agentPreferencesSchema.Type;

/** Every preference, of either half: what the helpers that read and write
 * one by its key take (`preference`, `withPreference`). */
export type Preferences = ViewPreferences & AgentPreferences;

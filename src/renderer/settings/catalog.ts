import { CHANGE_LOOK } from "../../contract/look.ts";
import { type Appearance, DEFAULT_APPEARANCE } from "../../sdk/appearance.ts";
import type { DictationKeyChoice } from "../../sdk/dictation.ts";
import {
  type AgentPreferences,
  DEFAULT_PREFERENCES,
  preference,
  type ViewPreferences,
} from "../../sdk/preferences.ts";
import { SEE_WINDOWS } from "../../sdk/windows.ts";
import { scoreAcross } from "../../text-match.ts";

/**
 * Settings' own pages, in the sidebar's order, each with the words a search
 * finds it by besides its name, and its group in the sidebar: Matter's own
 * first, then its agents under a quiet title, then the quarks apart. The
 * sidebar, the search and the palette all list them from here.
 */
export const SETTINGS_PAGES = [
  { page: "you", label: "You", group: "matter", words: ["name", "profile", "about me"] },
  // Updates and Shortcuts are parts of it, each a search's pick of its own.
  {
    page: "general",
    label: "General",
    group: "matter",
    words: ["notifications", "sound", "time"],
  },
  { page: "appearance", label: "Appearance", group: "matter", words: ["look", "theme"] },
  {
    page: "chat",
    label: "Chat",
    group: "matter",
    words: ["messages", "conversation", "message box", "send"],
  },
  { page: "dictation", label: "Dictation", group: "matter", words: ["voice", "speech"] },
  {
    page: "connections",
    label: "Connections",
    group: "matter",
    words: [
      "remote access",
      "computers",
      "phones",
      "devices",
      "pair",
      "tailscale",
      "add a computer",
      "mac",
      "laptop",
      "other matter",
      "remove",
      "revoke",
    ],
  },
  {
    page: "agent",
    label: "Providers",
    group: "agents",
    words: [
      "agent",
      "engine",
      "claude",
      "codex",
      "opencode",
      "pi",
      "antigravity",
      "integrations",
      "connectors",
      "plugins",
      "skills",
      "gmail",
      "calendar",
      "github",
      "slack",
    ],
  },
  {
    page: "schedules",
    label: "Schedules",
    group: "agents",
    words: ["schedule", "automation", "recurring", "timer", "repeat", "every day", "run now"],
  },
  {
    page: "allowed",
    label: "Allowed actions",
    group: "agents",
    words: ["permissions", "let agents", "see windows", "screenshots", "mcp servers"],
  },
  {
    page: "skills",
    label: "Skills",
    group: "agents",
    words: [
      "skill",
      "instructions",
      "teach",
      "how to",
      "agent skills",
      "same on all my computers",
      "sync skills",
      "share skills",
      "skill.md",
      "import",
      "guide",
      "building quarks",
    ],
  },
  {
    page: "quarks",
    label: "Quarks",
    group: "quarks",
    words: ["install", "remove", "apps", "marketplace"],
  },
  {
    page: "about",
    label: "About",
    group: "about",
    words: [
      "version",
      "update",
      "updates",
      "alpha",
      "privacy",
      "analytics",
      "telemetry",
      "licence",
      "license",
      "open source",
      "third-party",
      "notices",
      "commands",
      "terminal",
      "matter-quark",
      "phone",
      "mobile",
      "source",
      "github",
      "bug",
      "security",
      "vulnerability",
    ],
  },
] as const;
/** The words over a group of the sidebar; Matter's own, quarks and About need none. */
export const GROUP_TITLES: Record<(typeof SETTINGS_PAGES)[number]["group"], string | undefined> = {
  matter: undefined,
  agents: "Agents",
  quarks: undefined,
  about: undefined,
};
export type SettingsPage = (typeof SETTINGS_PAGES)[number]["page"];

/** Whether Settings' `page` is shown where the page is drawn, `onTheComputer`
 * saying whether that is a computer's own window (`useOnTheComputer`): its
 * Dictation only there, the one place it is used; every other page
 * everywhere. Settings' rail, its search and the search box read it alone. */
export const pageShown = (page: SettingsPage, onTheComputer: boolean): boolean =>
  page !== "dictation" || onTheComputer;

/** The pages of the device the page shows on, drawn whatever computer
 * Settings is at, or with none: how it looks, how its message boxes send and
 * show work, and its connections, whose computers are the device's roster
 * and whose rest is the computer Settings is at. Every other page is one
 * computer's, General's Updates among them, and names it where the page
 * reaches several (`SettingsComputer`). */
export const DEVICE_PAGES: ReadonlySet<SettingsPage> = new Set([
  "appearance",
  "chat",
  "dictation",
  "connections",
]);

/** What Appearance's rows set, each a field of the appearance. */
type AppearanceKey = keyof Appearance;

/** Where a setting's value lives, which says its default and how it resets;
 * none for one with no default, such as the person's name. */
type Bound =
  /** The view's half of the preferences: the device's. */
  | { store: "view"; key: keyof ViewPreferences }
  /** The computer's half: its agents'. */
  | { store: "agents"; key: keyof AgentPreferences }
  | { store: "appearance"; key: AppearanceKey }
  | { store: "dictation" }
  | { store: "seeWindows" }
  | { store: "changeLook" };

export interface Setting {
  id: SettingId;
  page: SettingsPage;
  name: string;
  /** Its effect in one short line, read by Settings and its search. */
  help?: string;
  /** More words a search finds it by: synonyms, and the choices it offers. */
  words: readonly string[];
  /** Folded under Advanced on its page, found by a search all the same. */
  advanced?: true;
  /** Only about keys: left out, and found nowhere, where no keyboard is
   * likely (`KEYLESS`, use-media.ts). */
  keys?: true;
  /** Shown only in Matter's desktop app window, never on a phone. */
  desktopOnly?: true;
  value?: Bound;
}

const viewOf = (key: keyof ViewPreferences) => ({ store: "view", key }) as const;
const agentsOf = (key: keyof AgentPreferences) => ({ store: "agents", key }) as const;
const appearanceOf = (key: AppearanceKey) => ({ store: "appearance", key }) as const;

/** Every one of Matter's settings, by page, in the order its page shows them. */
const CATALOG = [
  // Notifications and Sound are two switches over one stored choice, `notify`,
  // which Notifications names wherever it is listed, as in Restore defaults.
  {
    id: "notify",
    page: "general",
    name: "Notifications",
    help: "When an agent finishes or needs you.",
    words: [
      "alert",
      "banner",
      "done",
      "finished",
      "approval",
      "dock",
      "card",
      "other conversations",
    ],
    value: viewOf("notify"),
  },
  {
    id: "sound",
    page: "general",
    name: "Sound",
    words: ["chime", "alert", "done", "finished", "approval"],
  },
  {
    id: "timeFormat",
    page: "general",
    name: "Time format",
    help: "Times throughout Matter.",
    words: ["clock", "12-hour", "24-hour", "am", "pm", "hours"],
    value: viewOf("timeFormat"),
  },
  // A part of General, found as a row is: picked, the part comes into view (`SettingsPart`).
  {
    id: "shortcuts",
    page: "general",
    name: "Shortcuts",
    keys: true,
    words: ["keyboard", "keybindings", "keys", "hotkeys", "rebind"],
  },
  {
    id: "matterMenu",
    page: "general",
    name: "Matter's menu",
    keys: true,
    words: ["mark", "menu", "shortcut", "command twice", "cmd cmd", "ctrl ctrl", "keyboard"],
  },
  {
    id: "restore",
    page: "general",
    name: "Restore defaults",
    help: "Review changes, then reset them.",
    words: ["reset", "defaults", "undo", "factory"],
  },
  {
    id: "personName",
    page: "you",
    name: "Name",
    help: "What your agents call you.",
    words: ["name", "profile", "about me", "call me"],
  },
  {
    id: "personWork",
    page: "you",
    name: "What you do",
    help: "The work you want help with.",
    words: ["work", "job", "role", "about you"],
  },
  {
    id: "personCodes",
    page: "you",
    name: "I write code",
    help: "Agents show you code and technical steps.",
    words: ["developer", "technical", "code", "agents read"],
  },
  {
    id: "send",
    page: "chat",
    name: "Send with",
    help: "The keys that send from a keyboard; on a phone or tablet, the Send button does.",
    words: [
      "enter",
      "return",
      "shift",
      "new line",
      "newline",
      "shortcut",
      "keyboard",
      "cmd",
      "ctrl",
    ],
    value: viewOf("send"),
  },
  {
    id: "toolCalls",
    page: "chat",
    name: "Tool activity",
    help: "Which of an agent's steps a conversation shows.",
    words: [
      "agents' work",
      "tool calls",
      "steps",
      "tools",
      "show all",
      "hide",
      "zen",
      "quiet",
      "verbose",
      "details",
    ],
    value: viewOf("toolCalls"),
  },
  {
    id: "theme",
    page: "appearance",
    name: "Theme",
    help: "Colours for Matter and your quarks.",
    words: ["colour", "color", "palette", "dark", "light", "mode"],
    value: appearanceOf("theme"),
  },
  {
    id: "font",
    page: "appearance",
    name: "Font",
    help: "Text throughout Matter.",
    words: ["typeface", "typography", "text", "monospace", "code font"],
    value: appearanceOf("font"),
  },
  {
    id: "background",
    page: "appearance",
    name: "Background",
    help: "What appears behind your windows.",
    words: ["backdrop", "wallpaper", "sky", "space"],
    value: appearanceOf("backdrop"),
  },
  {
    id: "glass",
    page: "appearance",
    name: "Glass",
    help: "How much shows through your windows.",
    words: ["transparency", "translucent", "opacity", "blur", "frosted", "see through"],
    value: appearanceOf("glass"),
  },
  {
    id: "shape",
    page: "appearance",
    name: "Corners",
    help: "Shape windows, menus and cards.",
    words: ["shape", "rounded", "square", "radius", "windows", "menus", "cards"],
    value: appearanceOf("shape"),
  },
  {
    id: "density",
    page: "appearance",
    name: "Density",
    help: "Compact makes the interface smaller.",
    words: ["compact", "comfortable", "spacing", "size", "room"],
    value: appearanceOf("density"),
  },
  {
    id: "welcome",
    page: "appearance",
    name: "Welcome",
    help: "Play Matter’s first open again.",
    words: ["intro", "onboarding", "first open", "tour", "replay"],
  },
  {
    id: "glassDetails",
    page: "appearance",
    name: "Glass controls",
    help: "Adjust blur, brightness, colour and tint.",
    words: ["blur", "brightness", "saturation", "tint", "opacity"],
    advanced: true,
  },
  {
    id: "markSize",
    page: "appearance",
    name: "Galaxy size",
    help: "The size of Matter’s mark above your windows, as room allows.",
    words: ["mark", "logo", "title bar"],
    value: appearanceOf("mark"),
  },
  {
    id: "wrapCode",
    page: "chat",
    name: "Wrap code",
    help: "Long lines of code wrap instead of scrolling sideways.",
    words: ["wrap", "code", "lines", "long lines", "scroll"],
    value: viewOf("wrapCode"),
  },
  {
    id: "schedules",
    page: "schedules",
    name: "Schedules",
    words: ["schedule", "automation", "recurring", "timer", "repeat", "every day", "run now"],
  },
  {
    id: "idleCompaction",
    page: "agent",
    name: "Long conversations",
    help: "Automatically compact long idle Claude conversations, or offer Compact and send when you return.",
    words: [
      "compact",
      "compaction",
      "context",
      "idle",
      "tokens",
      "long",
      "automatic",
      "manual",
      "cache",
    ],
    value: agentsOf("idleCompaction"),
  },
  {
    id: "autoCompactTargets",
    page: "agent",
    name: "Auto-compact target",
    help: "Optional size where each engine compacts a conversation on its own.",
    words: [
      "compact",
      "compaction",
      "target",
      "window",
      "limit",
      "context",
      "tokens",
      "claude",
      "codex",
      "antigravity",
      "opencode",
      "pi",
    ],
    value: agentsOf("autoCompactTargets"),
  },
  {
    id: "resume",
    page: "agent",
    name: "Continue interrupted work",
    help: "Pick up active chats after Matter or a quark quits, updates, restarts, or crashes. Repeat crashes and work over a day old still wait.",
    words: ["resume", "restart", "crash", "update", "reboot", "interrupted", "carry on", "quark"],
    value: agentsOf("resume"),
  },
  {
    id: "quickAnswers",
    page: "agent",
    advanced: true,
    name: "Quick answers",
    help: "The model for short answers.",
    words: ["generate", "titles", "commit messages", "small model", "short answers"],
    value: agentsOf("quickAnswers"),
  },
  {
    id: "fallback",
    page: "agent",
    advanced: true,
    name: "Fallback model",
    help: "The model that takes over at a usage limit.",
    words: [
      "usage limit",
      "rate limit",
      "quota",
      "reset",
      "plan",
      "switch model",
      "continue",
      "wait",
    ],
    value: agentsOf("fallback"),
  },
  {
    id: "claude",
    page: "agent",
    name: "Claude",
    words: ["sign in", "log in", "account", "download", "anthropic", "connectors", "plugins"],
  },
  {
    id: "codex",
    page: "agent",
    name: "Codex",
    words: [
      "sign in",
      "log in",
      "account",
      "download",
      "openai",
      "chatgpt",
      "connectors",
      "plugins",
    ],
  },
  {
    id: "opencode",
    page: "agent",
    name: "OpenCode",
    words: ["download", "models"],
  },
  {
    id: "pi",
    page: "agent",
    name: "Pi",
    words: ["download", "providers", "login"],
  },
  {
    id: "antigravity",
    page: "agent",
    name: "Antigravity",
    words: ["sign in", "google", "gemini", "agy", "plugins"],
  },
  {
    id: "connect",
    page: "agent",
    name: "Connect another agent",
    help: "Let an agent outside Matter use its tools.",
    words: ["claude code", "codex cli", "outside agent", "mcp", "terminal", "endpoint", "command"],
    advanced: true,
  },
  {
    id: "dictationKey",
    page: "dictation",
    name: "Hold to dictate",
    help: "Hold to speak into a text field.",
    words: ["voice", "speech", "microphone", "mic", "talk", "option", "alt", "key", "hold"],
    value: { store: "dictation" },
  },
  {
    id: "speechModel",
    page: "dictation",
    name: "Speech model",
    help: "Transcribe speech on this computer.",
    words: ["download", "offline", "transcribe", "languages", "private"],
  },
  {
    id: "deviceAddress",
    page: "connections",
    name: "Remote access",
    help: "Use Matter on this computer from your phone or another computer.",
    words: ["tailscale", "serve", "https", "address", "url", "command", "reach", "phone"],
  },
  {
    id: "seeWindows",
    page: "allowed",
    name: SEE_WINDOWS.title,
    help: "Includes agents on your other computers. A window flashes when an agent takes a screenshot of it, and says Recording while one records it.",
    words: ["screenshots", "screen", "look", "see windows", "record", "video", "other computers"],
    value: { store: "seeWindows" },
  },
  {
    id: "changeLook",
    page: "allowed",
    name: CHANGE_LOOK.title,
    help: "Its background, theme, dark or light and glass, as Appearance does, here or from your other computers. Matter says when an agent changes it, with Undo.",
    words: ["appearance", "agents change", "other computers", "undo"],
    value: { store: "changeLook" },
  },
  {
    id: "version",
    page: "about",
    name: "Version and updates",
    words: [
      "update",
      "updates",
      "update matter",
      "release",
      "alpha",
      "check for updates",
      "restart",
    ],
  },
  {
    id: "phoneApps",
    page: "about",
    name: "Phone apps",
    help: "Use Matter on iPhone or Android.",
    desktopOnly: true,
    words: ["iphone", "android", "ios", "mobile", "phone", "download"],
  },
  {
    id: "commands",
    page: "about",
    name: "On this computer",
    words: ["matter", "matter-quark", "path", "terminal", "cli", "commands", "launcher", "bin"],
  },
  {
    id: "privacy",
    page: "about",
    name: "Privacy",
    words: [
      "analytics",
      "telemetry",
      "account",
      "network",
      "outbound",
      "data",
      "hosts",
      "tracking",
    ],
  },
  {
    id: "licences",
    page: "about",
    name: "Open-source licences",
    help: "Matter and the open-source libraries it uses.",
    words: ["license", "licenses", "licences", "mit", "third-party", "notices", "legal"],
  },
  {
    id: "source",
    page: "about",
    name: "Source code",
    help: "Read the code on GitHub.",
    words: ["github", "repository", "repo", "bug", "issue", "security", "vulnerability"],
  },
] as const satisfies readonly (Omit<Setting, "id"> & { id: string })[];
export type SettingId = (typeof CATALOG)[number]["id"];
export const SETTINGS: readonly Setting[] = CATALOG;

const BY_ID: ReadonlyMap<SettingId, Setting> = new Map(
  SETTINGS.map((setting) => [setting.id, setting]),
);
export const settingOf = (id: SettingId): Setting => BY_ID.get(id) as Setting;

/** The settings a page folds under Advanced. */
export const advancedOn = (page: SettingsPage): Setting[] =>
  SETTINGS.filter((setting) => setting.page === page && setting.advanced);

export const pageLabel = (page: SettingsPage) =>
  SETTINGS_PAGES.find((each) => each.page === page)?.label ?? page;

// ━━ Values: what differs from its default, and putting defaults back ━━

/** Every value a setting with a default reads, from the stores that keep them. */
export interface SettingValues {
  /** The view's preferences; unknown while they can't be read. */
  view: ViewPreferences | undefined;
  /** The computer's agents' preferences; unknown while they can't be read. */
  agents: AgentPreferences | undefined;
  appearance: Appearance;
  /** Unknown while dictation's choice can't be read. */
  dictationKey: DictationKeyChoice | undefined;
  /** Unknown until Matter's state is read. */
  seeWindows: boolean | undefined;
  /** Unknown until Matter's state is read. */
  changeLook: boolean | undefined;
}

const DICTATION_DEFAULT: DictationKeyChoice = "either";

/** Plain values compared by what they hold, in any key order. */
function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) =>
      same((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]),
    )
  );
}

/** Whether a setting's value can't be read now: it is neither changed nor at its default. */
export function isUnknown(setting: Setting, values: SettingValues): boolean {
  switch (setting.value?.store) {
    case "view":
      return values.view === undefined;
    case "agents":
      return values.agents === undefined;
    case "dictation":
      return values.dictationKey === undefined;
    case "seeWindows":
      return values.seeWindows === undefined;
    case "changeLook":
      return values.changeLook === undefined;
    default:
      return false;
  }
}

/** Whether a setting differs from its default; one without a default, or
 * whose value can't be read, never does. */
export function isChanged(setting: Setting, values: SettingValues): boolean {
  const bound = setting.value;
  if (!bound || isUnknown(setting, values)) return false;
  switch (bound.store) {
    case "view":
      return !same(preference(values.view ?? {}, bound.key), DEFAULT_PREFERENCES[bound.key]);
    case "agents":
      return !same(preference(values.agents ?? {}, bound.key), DEFAULT_PREFERENCES[bound.key]);
    case "appearance":
      return !same(values.appearance[bound.key], DEFAULT_APPEARANCE[bound.key]);
    case "dictation":
      return values.dictationKey !== DICTATION_DEFAULT;
    case "seeWindows":
      return values.seeWindows !== SEE_WINDOWS.default;
    case "changeLook":
      return values.changeLook !== CHANGE_LOOK.default;
  }
}

/** The settings the person changed, in the order Settings shows them. */
export const changedSettings = (values: SettingValues, onTheComputer = true): Setting[] =>
  SETTINGS.filter(
    (setting) => pageShown(setting.page, onTheComputer) && isChanged(setting, values),
  );

/** The settings whose values can't be read now, in the order Settings shows them. */
export const unknownSettings = (values: SettingValues, onTheComputer = true): Setting[] =>
  SETTINGS.filter(
    (setting) => pageShown(setting.page, onTheComputer) && isUnknown(setting, values),
  );

/** `values` with each of `settings` back at its default, one that can't be
 * read included: a half of the preferences that can't be read goes back whole. */
export function withDefaults(values: SettingValues, settings: readonly Setting[]): SettingValues {
  let { view, agents, appearance, dictationKey, seeWindows, changeLook } = values;
  for (const { value: bound } of settings) {
    if (bound?.store === "view") {
      const { [bound.key]: _changed, ...rest } = view ?? {};
      view = rest;
    } else if (bound?.store === "agents") {
      const { [bound.key]: _changed, ...rest } = agents ?? {};
      agents = rest;
    } else if (bound?.store === "appearance")
      appearance = { ...appearance, [bound.key]: DEFAULT_APPEARANCE[bound.key] };
    else if (bound?.store === "dictation") dictationKey = DICTATION_DEFAULT;
    else if (bound?.store === "seeWindows") seeWindows = SEE_WINDOWS.default;
    else if (bound?.store === "changeLook") changeLook = CHANGE_LOOK.default;
  }
  return { view, agents, appearance, dictationKey, seeWindows, changeLook };
}

// ━━ Search ━━

/** What a search finds: a setting's row, or a page, Matter's or a quark's. */
export type SettingsHit =
  | { kind: "setting"; setting: Setting }
  | { kind: "page"; page: SettingsPage; label: string }
  | { kind: "quark"; quark: string; label: string }
  | { kind: "row"; quark: string; key: string; label: string; owner: string }
  | { kind: "command"; key: string; label: string; owner: string };

/** A quark's page as a search finds it: by its name. */
export interface QuarkPageEntry {
  quark: string;
  label: string;
  rows?: readonly { key: string; title: string; help: string; synonyms?: readonly string[] }[];
}

export interface CommandEntry {
  key: string;
  label: string;
  owner: string;
  keys: string;
}

/** Whether a setting is drawn where the page is (`pageShown`), and, where
 * no keyboard is likely (`keyless`), whether it is about more than keys. */
export const settingShown = (setting: Setting, onTheComputer: boolean, keyless: boolean) =>
  pageShown(setting.page, onTheComputer) &&
  !(keyless && setting.keys) &&
  !(setting.desktopOnly && !onTheComputer);

/** The most a search lists: what a person reads before typing more. */
const HITS_SHOWN = 12;

/**
 * What `query` finds among Matter's settings, its pages and the quarks'
 * pages, best first: every name that holds each word typed, then what is
 * found by its words as well (its help, page and synonyms), a word typed
 * starting one of theirs. Ties keep Settings' own order.
 */
export function searchSettings(
  query: string,
  onTheComputer: boolean,
  quarks: readonly QuarkPageEntry[] = [],
  commands: readonly CommandEntry[] = [],
  /** No keyboard is likely (`KEYLESS`): what is only about keys, the
   * commands' keys among it, is found nowhere. */
  keyless = false,
): SettingsHit[] {
  if (!query.trim()) return [];
  const candidates: { hit: SettingsHit; name: string; words: readonly string[] }[] = [
    ...SETTINGS.filter((setting) => settingShown(setting, onTheComputer, keyless)).map(
      (setting) => ({
        hit: { kind: "setting", setting } as const,
        name: setting.name,
        words: [...(setting.help ? [setting.help] : []), pageLabel(setting.page), ...setting.words],
      }),
    ),
    ...SETTINGS_PAGES.filter(({ page }) => pageShown(page, onTheComputer)).map(
      ({ page, label, words }) => ({
        hit: { kind: "page", page, label } as const,
        name: label,
        words,
      }),
    ),
    ...(keyless ? [] : commands).map(({ key, label, owner, keys }) => ({
      hit: { kind: "command", key, label, owner } as const,
      name: label,
      words: [owner, keys],
    })),
    ...quarks.flatMap(({ quark, label: owner, rows = [] }) =>
      rows.map(({ key, title, help, synonyms = [] }) => ({
        hit: { kind: "row", quark, key, label: title, owner } as const,
        name: title,
        words: [owner, help, ...synonyms],
      })),
    ),
    ...quarks.map(({ quark, label }) => ({
      hit: { kind: "quark", quark, label } as const,
      name: label,
      words: ["quark"],
    })),
  ];
  const scored = candidates.flatMap(({ hit, name, words }, order) => {
    const named = scoreAcross(query, [name]);
    const found = named ?? scoreAcross(query, [name], words);
    return found === undefined ? [] : [{ hit, order, named: named !== undefined, score: found }];
  });
  return scored
    .sort(
      (left, right) =>
        Number(right.named) - Number(left.named) ||
        right.score - left.score ||
        left.order - right.order,
    )
    .slice(0, HITS_SHOWN)
    .map(({ hit }) => hit);
}

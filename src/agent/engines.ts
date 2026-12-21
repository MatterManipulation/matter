import * as Schema from "effect/Schema";
import type { MessageWriter } from "../home/transcript-schema.ts";
import { type AgentStamp, agentWords, quoted } from "../sdk/agent-stamp.ts";
import {
  AGENT_ACCESS,
  AGENT_ENGINE_NAMES,
  AGENT_ENGINES,
  type AgentAccess,
  AgentEngine,
  type AgentEngineChoice,
  carriedMode,
  ENGINE_MODES,
} from "../sdk/agents.ts";
import { AGY_OLDEST, AGY_VERSION } from "./drivers/antigravity-engine.ts";
import { agyLoginCode, agyLoginLink } from "./drivers/antigravity-sign-in.ts";
import { CODEX_SANDBOXES } from "./drivers/codex-sandbox.ts";
import { OPENCODE_OLDEST } from "./drivers/opencode-engine.ts";
import { PI_OLDEST, PI_SIGN_IN, PI_VERSION } from "./drivers/pi-engine.ts";
import type { SignInChecks } from "./engine.ts";

export { AGENT_ACCESS, type AgentAccess };
/** Each access by the name the person knows it by, wherever it shows: the
 * first open, Settings, and each engine's mode for it. */
export const ACCESS_NAMES: Record<AgentAccess, string> = {
  own: "Works on its own",
  decides: "Decides when to ask",
  asks: "Asks before each change",
};
/** Each access as the person reads it beside its name, one sentence, the
 * same wherever an access is described: the welcome's cards, Settings →
 * Agent, and the chip's menu where an engine says nothing truer of its own. */
export const ACCESS_WORDS: Record<AgentAccess, string> = {
  own: "Does anything you can on this computer, without asking.",
  decides: "Judges each step itself: most go ahead, some ask you, some it stops.",
  asks: "Reads on its own, and asks before it changes anything.",
};
/** How the first open proposes Matter's agent works, pressed until the person
 * picks another and kept by its Next: the middle way, which asks before what
 * it judges risky. */
export const PROPOSED_ACCESS: AgentAccess = "decides";
/** Plan mode, as every engine's mode switch describes it. */
export const PLAN_DESCRIPTION = "Reads and proposes a plan; changes nothing until you say.";

/** Everything that differs between the engines Matter's agent runs on. Nothing
 * else names an engine's packages, binary, commands or modes. */
export interface EngineSpec {
  title: string;
  /** The SDK's documented alias for short answers. */
  quickModel?: string;
  limits: Pick<AgentEngineChoice, "fork" | "side" | "asksEveryTime">;
  /** The account a person signs in with, which is how they recognise the engine. */
  account: string;
  /** It runs as one account of `account`'s even where it signs in outside
   * Matter (Antigravity's Google account), not on the person's providers:
   * its card says so as Claude's and Codex's do (`engineAccountLine`). */
  oneAccount?: true;
  signIn: EngineSignIn;
  /** Where the person's own program is looked for, and the version this
   * Matter was tried with. */
  program: OwnProgram;
  /** Its agent asks in its reply and ends its turn: it puts no question card
   * to the person (Pi carries no question tool). */
  asksInReply?: true;
  /** The session mode for each access the person can choose. `own` gives
   * the agent full access: choosing it is the person's confirmation. */
  modes: Record<AgentAccess, string>;
  /** The session mode in which it changes nothing itself: what a quark's
   * agent described with `access: "read"` starts in. */
  readOnlyMode: string;
  readOnlyBy: "engine" | "matter";
  /** What its sandbox lets through in each mode, where Matter sets one (Codex's). */
  sandboxes?: Readonly<Record<string, { readonly type: string; readonly networkAccess?: boolean }>>;
  /** Claude's SDK controls affect its running query; Codex snapshots settings per prompt. */
  liveChoices: boolean;
  /** The ID of its option for reasoning effort, among its session's options. */
  effortOption: string;
}

/** The person's own program for an engine: the first `command` on their
 * login PATH, else the one place its own installer puts it. */
interface OwnProgram {
  readonly command: string;
  /** Under the person's home folder, as the installer's script says; none
   * where the engine has no installer of its own. */
  readonly installed?: string;
  /** The arguments of its own update command, which Matter runs only for the
   * program at `installed` when no package manager owns it. */
  readonly update?: readonly string[];
  /** The version its driver was built and recorded with: an older supported
   * one runs, with a warning. */
  readonly triedWith: string;
  /** The oldest version its driver runs; older ones are refused instead of
   * running with an untried-version advisory. */
  readonly oldest?: string;
  /** How a person who hasn't it gets it. */
  readonly get: GetProgram;
  /** Its vendor's PowerShell installer, run as `get`'s installer is on macOS
   * and Linux, for an engine Matter runs on Windows by the person's own
   * program (`ownProgram`), and where it puts it under their home folder
   * when that isn't `installed`. None: Matter runs it on macOS and Linux only. */
  readonly windows?: { readonly installer: string; readonly installed?: string };
}

/** Where the person's own program for `engine` is looked for on Windows or
 * elsewhere: its command, and the place its installer puts it under their
 * home folder. On Windows only an engine with a Windows installer, by its
 * real `.exe` alone, at the same place or where its Windows installer puts
 * it: npm puts a `.cmd` first on the PATH, which the Claude SDK can't start. */
export function ownProgram(
  engine: EngineId,
  windows: boolean,
): { readonly command: string; readonly installed?: string } | undefined {
  const program: OwnProgram = ENGINES[engine].program;
  const { command, installed } = program;
  if (!windows) return { command, ...(installed ? { installed } : {}) };
  if (!program.windows) return undefined;
  const there = program.windows.installed ?? installed;
  return { command: `${command}.exe`, ...(there ? { installed: `${there}.exe` } : {}) };
}

/** How a person without an engine's program gets it on macOS and Linux. */
type GetProgram =
  /** Install runs the vendor's installer from `url`, by bash, as its own
   * command does (`installerCommand`). */
  | { readonly by: "installer"; readonly url: string }
  /** The person runs `command` in a terminal: its installer needs more than
   * Matter can give it unseen. */
  | { readonly by: "hand"; readonly command: string };

/** What a person runs in a terminal for the installer at `url`, as its vendor
 * documents it: in PowerShell on Windows. The one place these words are. */
export const installerCommand = (url: string, windows = false): string =>
  windows ? `irm ${url} | iex` : `curl -fsSL ${url} | bash`;

/** How a person signs in to an engine. */
type EngineSignIn =
  /** The binary's own command, which completes in the vendor's browser flow;
   * `acceptsCode` where its page shows a code to paste when the browser
   * can't call back, and `checks` where Matter checks its link and the code. */
  | {
      readonly kind: "command";
      readonly args: readonly string[];
      readonly acceptsCode: boolean;
      readonly checks?: SignInChecks;
    }
  /** In the engine's own program, outside Matter: the person runs Matter's
   * copy of it (`EngineView.openCommand`), then does `step` there, as a
   * person reads it. */
  | { readonly kind: "external"; readonly step: string }
  /** It has no account Matter signs in to: it runs on what the person set up in it. */
  | { readonly kind: "none" };

export const ENGINES = {
  claude: {
    quickModel: "haiku",
    title: AGENT_ENGINE_NAMES.claude,
    limits: { fork: "same-folder", side: true, asksEveryTime: false },
    account: "Claude",
    signIn: { kind: "command", args: ["auth", "login", "--claudeai"], acceptsCode: true },
    // claude.ai/install.sh runs `claude install`, which links it there.
    program: {
      command: "claude",
      installed: ".local/bin/claude",
      // `claude --help` (2.1.325): "update|upgrade  Check for updates and install if available".
      update: ["update"],
      triedWith: "2.1.336",
      get: { by: "installer", url: "https://claude.ai/install.sh" },
      // Its `claude install` puts `claude.exe` at the same place.
      windows: { installer: "https://claude.ai/install.ps1" },
    },
    ...ENGINE_MODES.claude,
    readOnlyBy: "engine" as EngineSpec["readOnlyBy"],
    liveChoices: true,
    effortOption: "effort",
  },
  codex: {
    title: AGENT_ENGINE_NAMES.codex,
    limits: { fork: "anywhere", side: true, asksEveryTime: false },
    account: "ChatGPT",
    signIn: { kind: "command", args: ["login"], acceptsCode: false },
    // chatgpt.com/codex/install.sh: its `BIN_DIR`.
    program: {
      command: "codex",
      installed: ".local/bin/codex",
      // `codex --help` (0.169.0): "update  Update Codex to the latest version".
      update: ["update"],
      triedWith: "0.174.0",
      get: { by: "installer", url: "https://chatgpt.com/codex/install.sh" },
      // Its `$defaultVisibleBinDir`: `$env:LOCALAPPDATA\Programs\OpenAI\Codex\bin`.
      windows: {
        installer: "https://chatgpt.com/codex/install.ps1",
        installed: "AppData/Local/Programs/OpenAI/Codex/bin/codex",
      },
    },
    ...ENGINE_MODES.codex,
    readOnlyBy: "engine" as EngineSpec["readOnlyBy"],
    sandboxes: CODEX_SANDBOXES,
    liveChoices: false,
    effortOption: "reasoning_effort",
  },
  opencode: {
    title: "OpenCode",
    limits: { fork: "same-folder", side: false, asksEveryTime: false },
    account: "OpenCode",
    signIn: { kind: "none" },
    // Its v2 installer's `INSTALL_DIR`: `opencode.ai/install` installs only
    // OpenCode 1, which this driver can't read (its usage text, 2026-11-15).
    program: {
      command: "opencode",
      installed: ".opencode/bin/opencode",
      // `opencode --help` (2.3.0): "upgrade, update  Upgrade OpenCode to the latest or a specific version".
      update: ["upgrade"],
      triedWith: "2.2.6",
      oldest: OPENCODE_OLDEST,
      get: { by: "installer", url: "https://opencode.ai/v2/install" },
    },
    ...ENGINE_MODES.opencode,
    readOnlyBy: "engine",
    liveChoices: true,
    effortOption: "effort",
  },
  pi: {
    title: "Pi",
    limits: { fork: "anywhere", side: true, asksEveryTime: true },
    account: "Your providers in ~/.pi/agent",
    signIn: { kind: "external", step: PI_SIGN_IN },
    // Pi's installer needs Node 22.19 and npm, and asks on a terminal to
    // install them (pi.dev/install.sh, 2026-11-15): the person runs it.
    program: {
      command: "pi",
      triedWith: PI_VERSION,
      oldest: PI_OLDEST,
      get: { by: "hand", command: "curl -fsSL https://pi.dev/install.sh | sh" },
    },
    asksInReply: true,
    ...ENGINE_MODES.pi,
    readOnlyBy: "matter",
    liveChoices: false,
    effortOption: "thinking",
  },
  antigravity: {
    title: AGENT_ENGINE_NAMES.antigravity,
    // `agy` can't cut a conversation, so no fork and no throwaway copy of one.
    limits: { fork: "none", side: false, asksEveryTime: false },
    account: "Google",
    oneAccount: true,
    // `agy acp --login` with browser launch suppressed prints Google's link
    // and reads the code its page shows (`agyLoginEnv`); it keeps the sign-in
    // where the person's own `agy` does.
    signIn: {
      kind: "command",
      args: ["acp", "--login"],
      acceptsCode: true,
      checks: { link: agyLoginLink, code: agyLoginCode },
    },
    // antigravity.google/docs/getting-started (its CLI tab, 2026-11-24) and
    // antigravity.google/cli/install.ps1 (2026-12-09): the installers and their
    // default places. No update: `agy` updates itself.
    program: {
      command: "agy",
      installed: ".local/bin/agy",
      triedWith: AGY_VERSION,
      oldest: AGY_OLDEST,
      get: { by: "installer", url: "https://antigravity.google/cli/install.sh" },
      // Its `$TARGET_DIR`: `$env:LOCALAPPDATA\agy\bin`.
      windows: {
        installer: "https://antigravity.google/cli/install.ps1",
        installed: "AppData/Local/agy/bin/agy",
      },
    },
    ...ENGINE_MODES.antigravity,
    readOnlyBy: "matter",
    liveChoices: false,
    effortOption: "thought_level",
  },
} as const satisfies Record<AgentEngine, EngineSpec>;

export type EngineId = AgentEngine;

export const UPDATE_MANAGERS = ["native", "npm", "brew"] as const;
export type UpdateManager = (typeof UPDATE_MANAGERS)[number];

/** The official package names used both to check for releases and to
 * identify the installed program before an update. */
export const npmPackages: Partial<Record<EngineId, string>> = {
  claude: "@anthropic-ai/claude-code",
  codex: "@openai/codex",
  opencode: "@opencode/cli",
  pi: "@earendil-works/pi-coding-agent",
};
export const brewCasks: Partial<Record<EngineId, string>> = {
  claude: "claude-code",
  codex: "codex",
  antigravity: "antigravity-cli",
};
export const brewFormulae: Partial<Record<EngineId, string>> = {
  opencode: "opencode",
  pi: "pi-coding-agent",
};

/** `a` against `b`, by their first three numbers: below zero when older. */
export function compareVersions(a: string, b: string): number {
  const numbers = (version: string) => version.split(/[.+-]/).slice(0, 3).map(Number);
  const [x, y] = [numbers(a), numbers(b)];
  for (const at of [0, 1, 2]) if ((x[at] ?? 0) !== (y[at] ?? 0)) return (x[at] ?? 0) - (y[at] ?? 0);
  return 0;
}

/** An engine whose driver refuses versions older than `program.oldest`. */
type FlooredEngine = {
  [K in EngineId]: "oldest" extends keyof (typeof ENGINES)[K]["program"] ? K : never;
}[EngineId];

const tooOldWords = (engine: EngineId, version: string, oldest: string): string =>
  `${ENGINES[engine].title} ${version} is older than ${oldest}, the oldest Matter runs`;

/** What a driver's `ENGINE_TOO_OLD` refusal says of a program older than the
 * oldest version Matter runs. The one place these words are. */
export const tooOldLine = (engine: FlooredEngine, version: string): string =>
  tooOldWords(engine, version, ENGINES[engine].program.oldest);

/** `tooOldWords` when `engine` enforces a floor and `version` is below it. */
export const tooOldNotice = (engine: EngineId, version: string): string | undefined => {
  const own: OwnProgram = ENGINES[engine].program;
  return own.oldest !== undefined && compareVersions(version, own.oldest) < 0
    ? tooOldWords(engine, version, own.oldest)
    : undefined;
};

/** What Settings → Providers and the conversation say of a person's own program
 * older than the one this Matter was tried with. The one place these words are. */
export const olderLine = (engine: EngineId, version: string): string =>
  `${ENGINES[engine].title} ${version} is older than this Matter was tried with (${ENGINES[engine].program.triedWith})`;

/** What a failure to read or start a person's own program newer than the one
 * this Matter was tried with adds to its words. */
export const newerLine = (engine: EngineId, version: string): string =>
  `${ENGINES[engine].title} ${version} is newer than this Matter has been tried with (${ENGINES[engine].program.triedWith}).`;

export const ENGINE_IDS = AGENT_ENGINES;

export function isEngineId(value: unknown): value is EngineId {
  return Schema.is(AgentEngine)(value);
}

/** The mode a session with none saved starts in on `engine`: the one for the
 * person's access, or none before they choose, and such a session waits. */
export function startMode(engine: EngineId, access: AgentAccess | undefined): string | undefined {
  return access ? engineSpec(engine).modes[access] : undefined;
}

/** The access `mode` gives on `engine`, or none for any other mode: its
 * read-only (plan) mode, or one Matter doesn't know. */
export function accessOfMode(engine: EngineId, mode: string): AgentAccess | undefined {
  return AGENT_ACCESS.find((each) => engineSpec(engine).modes[each] === mode);
}

/** That `engine`'s sandbox keeps an agent in `mode` off the network, where it does. */
export function networkWords(engine: EngineId, mode: string): string | undefined {
  const { sandboxes, readOnlyMode } = engineSpec(engine);
  if (sandboxes?.[mode]?.networkAccess !== false) return undefined;
  return mode === readOnlyMode ? "no network" : "no network unless an approval allows it";
}

/** Whether `mode` lets an agent on `engine` do no more than `bound`: the
 * same mode, its read-only mode, any mode under full access, or a lower
 * step of how agents work. A mode off those steps, such as Claude's "Accept
 * edits", is no more only than itself and full access. */
export function allowsNoMore(engine: EngineId, mode: string, bound: string): boolean {
  const { readOnlyMode, modes } = engineSpec(engine);
  if (mode === bound || mode === readOnlyMode || bound === modes.own) return true;
  const steps = [readOnlyMode, modes.asks, modes.decides, modes.own];
  const step = steps.indexOf(mode);
  return step >= 0 && step <= steps.indexOf(bound);
}

export { carriedMode };

export function engineSpec(engine: EngineId): EngineSpec {
  return ENGINES[engine];
}

/** Who answered a question when it wasn't the person, as Matter words it:
 * the run's caller by its engine's title, or the stamped agent (`agentWords`). */
/** Who gave a helper a message, as Matter names it inside a sentence: the
 * agent at its tree's root, or the subagent that started it. */
export const writerWords = (writer: MessageWriter): string =>
  writer.kind === "helper" ? `the subagent ${quoted(writer.description)}` : agentWords(writer);

export const answererWords = (by: EngineId | AgentStamp): string =>
  typeof by === "string" ? engineSpec(by).title : agentWords(by);

/** What "Decides when to ask" comes to on an engine with no middle posture
 * (`asksEveryTime`): the mode's description in its menu, and the card's line
 * where the person chooses how agents work. The one place these words are. */
export const asksEveryTimeLine = (name: string): string =>
  `${name} asks before every command and edit`;

/** The account an engine runs with, as the card that offers it says under
 * its name: in the first open, in a conversation before an engine is chosen,
 * and on Matter's site. The one place these words are. */
export function engineAccountLine(
  choice: Pick<AgentEngineChoice, "id" | "signIn" | "account" | "name">,
): string {
  if (choice.signIn === "command" || engineSpec(choice.id).oneAccount)
    return `With a ${choice.account} account`;
  switch (choice.signIn) {
    // What it runs on is the person's own setup of it, whether Matter can open its
    // sign-in or not: never "no account", which is true only while it has free models.
    case "none":
    case "external":
      return `With the accounts you set up in ${choice.name}`;
  }
}

/** `mode` on `engine` in the person's words, as its box's menu names it:
 * Plan for its read-only mode, one of their accesses, or the engine's own
 * mode name for another. */
export function accessWords(engine: EngineId, mode: string): string {
  if (mode === engineSpec(engine).readOnlyMode) return "Plan";
  const access = accessOfMode(engine, mode);
  return access ? ACCESS_NAMES[access] : mode;
}

export function engineChoice(engine: EngineId): AgentEngineChoice {
  const spec = engineSpec(engine);
  return {
    id: engine,
    name: spec.title,
    account: spec.account,
    ...spec.limits,
    signIn: spec.signIn.kind,
    effort: spec.effortOption,
  };
}

/** The engines a person chooses from, with their limits, in Matter's order. */
export const ENGINE_CHOICES: readonly AgentEngineChoice[] = ENGINE_IDS.map(engineChoice);

/** Recovery for a program older than the version Matter was tried with. */
export const updateAdvice = (canUpdate: boolean): string =>
  canUpdate ? "Update it in Settings → Providers." : "Update it the way you installed it.";

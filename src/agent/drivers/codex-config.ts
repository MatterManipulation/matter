import * as Effect from "effect/Effect";
import { DEFAULT_CHOICE, MODEL_OPTION } from "../../sdk/agent-state.ts";
import { QUARK_LIMITS } from "../../sdk/limits.ts";
import { ACCESS_NAMES, type AgentAccess, ENGINES, PLAN_DESCRIPTION } from "../engines.ts";
import { commandsOf, type Skill } from "./codex-commands.ts";
import { CODEX_SANDBOXES } from "./codex-sandbox.ts";
import type * as codex from "./codex-schemas.ts";
import {
  type Catalogue,
  type EngineMode,
  type EngineOption,
  effortName,
  ModeRefused,
  OptionRefused,
} from "./engine.ts";

type Preset = (typeof ENGINES.codex.modes)[AgentAccess];
/** Plan mode: Codex's own collaboration mode, in which it plans. */
const PLAN = "plan";
export type Mode = Preset | typeof PLAN;

/** How long Codex, Pi and Claude Code let a call of Matter's tools take, in seconds: past the
 * longest deadline a call may declare, a minute to spare, so Matter's own
 * deadline ends each call. A call that waits for the person answers with a
 * task; a shorter limit of Codex's would end a call Matter still runs, behind
 * an agent told it timed out. */
export const MATTER_TOOL_TIMEOUT_S = QUARK_LIMITS.callMaxMs / 1_000 + 60;

/** Matter's modes on Codex: who approves what, what the sandbox lets
 * through, and Codex's collaboration mode. */
export const MODES_ON_CODEX = {
  "agent-full-access": {
    name: ACCESS_NAMES.own,
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandbox: "danger-full-access",
    sandboxPolicy: CODEX_SANDBOXES["agent-full-access"],
    collaboration: "default",
  },
  agent: {
    name: ACCESS_NAMES.decides,
    approvalPolicy: "on-request",
    approvalsReviewer: "auto_review",
    sandbox: "workspace-write",
    sandboxPolicy: CODEX_SANDBOXES.agent,
    collaboration: "default",
  },
  // The sandbox refuses a write, and the person may allow it.
  "read-only": {
    name: ACCESS_NAMES.asks,
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandbox: "read-only",
    sandboxPolicy: CODEX_SANDBOXES["read-only"],
    collaboration: "default",
  },
  // Changes nothing itself: the sandbox refuses a write, and only an MCP
  // server's request may ask, answered as Matter's policy for the mode says.
  // The read-only agent's mode too, and a helper's, without the collaboration
  // mode: they do their task (`SessionStart.strictReadOnly`).
  [PLAN]: {
    name: "Plan",
    description: PLAN_DESCRIPTION,
    approvalPolicy: {
      granular: {
        sandbox_approval: false,
        rules: false,
        skill_approval: false,
        request_permissions: false,
        mcp_elicitations: true,
      },
    },
    approvalsReviewer: "user",
    sandbox: "read-only",
    sandboxPolicy: CODEX_SANDBOXES[PLAN],
    collaboration: PLAN,
  },
} as const satisfies Record<Mode, { name: string; [setting: string]: unknown }>;

export const MODES: EngineMode[] = Object.entries(MODES_ON_CODEX).map(([id, mode]) => ({
  id,
  name: mode.name,
  ...("description" in mode ? { description: mode.description } : {}),
}));

/** Option IDs as Codex's former adapter named them, so saved choices carry on. */
const OPTION = {
  model: MODEL_OPTION,
  effort: ENGINES.codex.effortOption,
  fast: "fast-mode",
} as const;

function modeOf(mode: string): Mode | undefined {
  return Object.hasOwn(MODES_ON_CODEX, mode) ? (mode as Mode) : undefined;
}

export interface Settings {
  model: string;
  /** What Codex runs when the person chose none: its configuration's model,
   * else the one its list marks `isDefault`, as the session began. */
  defaultModel: string;
  /** Its configuration's effort, before Matter applies any conversation choice. */
  configuredEffort: string | undefined;
  effort: string | undefined;
  /** Fast mode as the person chose it; unchosen, it is as the person's Codex setup has it. */
  fast: boolean | undefined;
  fastAtStart: boolean;
  mode: Mode;
  /** Its read-only mode does its task rather than plan it (`SessionStart.strictReadOnly`). */
  doesTask: boolean;
}

export function catalogue(settings: Settings, models: codex.Model[], skills: Skill[]): Catalogue {
  const { model, effort } = settings;
  const current = models.find((each) => each.id === model);
  const options: EngineOption[] = [
    {
      id: OPTION.model,
      name: "Model",
      current: model,
      default: settings.defaultModel,
      values: [
        ...(current ? [] : [{ value: model, name: model }]),
        ...models
          .filter((each) => !each.hidden || each.id === model)
          .map((each) => ({
            value: each.id,
            name: each.displayName,
            ...(each.description ? { description: each.description } : {}),
          })),
      ],
    },
  ];
  const efforts = current?.supportedReasoningEfforts ?? [];
  if (effort && efforts.length > 0)
    options.push({
      id: OPTION.effort,
      name: "Reasoning effort",
      current: effort,
      ...(current ? { default: defaultEffort(settings, current) } : {}),
      values: efforts.map(({ reasoningEffort, description }) => ({
        value: reasoningEffort,
        name: effortName(reasoningEffort),
        ...(description ? { description } : {}),
      })),
    });
  const tier = current?.serviceTiers[0];
  if (tier)
    options.push({
      id: OPTION.fast,
      name: tier.name,
      current: (settings.fast ?? settings.fastAtStart) ? "on" : "off",
      values: [
        { value: "off", name: "Off" },
        {
          value: "on",
          name: "On",
          ...(tier.description ? { description: tier.description } : {}),
        },
      ],
    });
  return {
    options,
    modes: MODES,
    mode: settings.mode,
    commands: commandsOf(skills),
    images: current?.inputModalities.includes("image") ?? false,
  };
}

/** Takes a choice the catalogue offers, or refuses it, coded. */
export function choose(settings: Settings, models: codex.Model[], option: string, picked: string) {
  const current = models.find((each) => each.id === settings.model);
  // The engine's own: its configured model and effort, where the model offers it.
  const value =
    picked !== DEFAULT_CHOICE
      ? picked
      : option === OPTION.model
        ? settings.defaultModel
        : option === OPTION.effort && current
          ? defaultEffort(settings, current)
          : picked;
  const refused = (why: string) => new OptionRefused({ message: why, detail: { option, value } });
  switch (option) {
    case OPTION.model: {
      const chosen = models.find((each) => each.id === value);
      if (!chosen) throw refused(`Codex offers no model ${value}`);
      settings.model = value;
      // An effort the new model lacks becomes its default, which the catalogue shows.
      if (
        !chosen.supportedReasoningEfforts.some((each) => each.reasoningEffort === settings.effort)
      )
        settings.effort = defaultEffort(settings, chosen);
      return;
    }
    case OPTION.effort:
      if (!current?.supportedReasoningEfforts.some((each) => each.reasoningEffort === value))
        throw refused(`${settings.model} has no reasoning effort ${value}`);
      settings.effort = value;
      return;
    case OPTION.fast:
      if (!current?.serviceTiers[0] || (value !== "on" && value !== "off"))
        throw refused(`${settings.model} has no fast mode ${value}`);
      settings.fast = value === "on";
      return;
    default:
      throw refused(`Codex has no option ${option}`);
  }
}

/** Codex applies its configured effort to each model that supports it. */
function defaultEffort(settings: Settings, model: codex.Model): string {
  const configured = settings.configuredEffort;
  return configured &&
    model.supportedReasoningEfforts.some((each) => each.reasoningEffort === configured)
    ? configured
    : model.defaultReasoningEffort;
}

export function turnSettings(settings: Settings, models: codex.Model[]) {
  const { model, effort, fast, mode } = settings;
  const policy = MODES_ON_CODEX[mode];
  const tier = models.find((each) => each.id === model)?.serviceTiers[0];
  return {
    model,
    effort: effort ?? null,
    // Reasoning summaries; "auto" gave none in practice.
    summary: "detailed",
    approvalPolicy: policy.approvalPolicy,
    approvalsReviewer: policy.approvalsReviewer,
    sandboxPolicy: policy.sandboxPolicy,
    // It overrides model and effort, so it carries them too.
    collaborationMode: {
      mode: settings.doesTask ? "default" : policy.collaboration,
      settings: { model, reasoning_effort: effort ?? null, developer_instructions: null },
    },
    ...(fast === undefined ? {} : { serviceTier: fast && tier ? tier.id : null }),
  };
}

export function isFast(model: codex.Model | undefined, tier: string | null): boolean {
  return (
    tier !== null &&
    model !== undefined &&
    (model.serviceTiers[0]?.id === tier || model.additionalSpeedTiers.includes(tier))
  );
}

export const requireMode = (mode: string): Effect.Effect<Mode, ModeRefused> => {
  const chosen = modeOf(mode);
  return chosen
    ? Effect.succeed(chosen)
    : Effect.fail(
        new ModeRefused({ message: `Codex has no permission mode ${mode}`, detail: { mode } }),
      );
};

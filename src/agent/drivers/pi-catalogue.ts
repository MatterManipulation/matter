import { ACCESS_NAMES, asksEveryTimeLine, PLAN_DESCRIPTION } from "../engines.ts";
import {
  type Catalogue,
  type EngineMode,
  type EngineOption,
  effortName,
  MODEL_OPTION,
} from "./engine.ts";
import { PI_GATE_COMMAND } from "./pi-gate.ts";

/** Pi has no modes: these are Matter's, and the gate makes each hold. Pi has
 * no middle posture either, so `decides` asks before every command and edit,
 * as `asks` does. In `read-only` Matter declines every call but its own
 * server's. */
export const PI_MODES = [
  { id: "own", name: ACCESS_NAMES.own },
  {
    id: "decides",
    name: ACCESS_NAMES.decides,
    description: asksEveryTimeLine("Pi"),
  },
  { id: "asks", name: ACCESS_NAMES.asks },
  { id: "read-only", name: "Read only", description: PLAN_DESCRIPTION },
] as const satisfies readonly EngineMode[];
export const isPiMode = (mode: string) => PI_MODES.some((entry) => entry.id === mode);

/** The option for Pi's thinking level, its effort. */
export const THINKING_OPTION = "thinking";

/** A model Pi can run, as its own list names it. */
interface PiModel {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly images: boolean;
}

/** What Pi says it offers now: its models, the levels the current model
 * thinks at, the model and level it runs, and its commands. */
export interface PiOffer {
  readonly models: ReadonlyMap<string, PiModel>;
  /** The current model's value among `models`. */
  readonly model: string | undefined;
  readonly levels: readonly string[];
  readonly thinking: string;
  readonly commands: Catalogue["commands"];
}

const field = (record: unknown, key: string): unknown =>
  typeof record === "object" && record !== null
    ? (record as Record<string, unknown>)[key]
    : undefined;
const text = (record: unknown, key: string): string | undefined => {
  const value = field(record, key);
  return typeof value === "string" && value.length > 0 ? value : undefined;
};
const list = (record: unknown, key: string): unknown[] => {
  const value = field(record, key);
  return Array.isArray(value) ? value : [];
};

/** A model's value as an option: Pi's provider and ID, which `set_model` takes apart. */
const modelValue = (provider: string, id: string) => `${provider}/${id}`;

function modelOf(record: unknown): PiModel | undefined {
  const provider = text(record, "provider");
  const id = text(record, "id");
  if (!provider || !id) return undefined;
  return {
    provider,
    id,
    name: text(record, "name") ?? id,
    images: list(record, "input").includes("image"),
  };
}

/** What Pi's `get_state`, `get_available_models`, `get_available_thinking_levels`
 * and `get_commands` answered, read. */
export function offerOf(answers: {
  readonly state: unknown;
  readonly models: unknown;
  readonly levels: unknown;
  readonly commands: unknown;
}): PiOffer {
  const models = new Map<string, PiModel>();
  for (const record of list(answers.models, "models")) {
    const model = modelOf(record);
    if (model) models.set(modelValue(model.provider, model.id), model);
  }
  const current = modelOf(field(answers.state, "model"));
  const commands = list(answers.commands, "commands").flatMap((command) => {
    const name = text(command, "name");
    const description = text(command, "description");
    return name && name !== PI_GATE_COMMAND
      ? [{ name, ...(description ? { description } : {}) }]
      : [];
  });
  return {
    models,
    model:
      current && models.has(modelValue(current.provider, current.id))
        ? modelValue(current.provider, current.id)
        : undefined,
    levels: list(answers.levels, "levels").filter((level) => typeof level === "string"),
    thinking: text(answers.state, "thinkingLevel") ?? "off",
    commands,
  };
}

/** The catalogue for `offer`, in `mode`, with the person's `choices` shown
 * (`DEFAULT_CHOICE` where they chose none). Pi's own model and level are
 * what it ran before any choice (`baseline`): each option's default. */
export function catalogueOf(
  offer: PiOffer,
  mode: string,
  choices: { readonly model: string; readonly thinking: string },
  baseline: Pick<PiOffer, "model" | "thinking"> = offer,
): Catalogue {
  const model: EngineOption = {
    id: MODEL_OPTION,
    name: "Model",
    current: choices.model,
    values: [...offer.models].map(([value, entry]) => ({
      value,
      name: entry.name,
      description: entry.provider,
    })),
    ...(baseline.model && offer.models.has(baseline.model) ? { default: baseline.model } : {}),
  };
  const thinks = offer.levels.some((level) => level !== "off");
  const thinking: EngineOption = {
    id: THINKING_OPTION,
    name: "Thinking",
    current: choices.thinking,
    values: offer.levels.map((level) => ({ value: level, name: effortName(level) })),
    ...(offer.levels.includes(baseline.thinking) ? { default: baseline.thinking } : {}),
  };
  return {
    options: thinks ? [model, thinking] : [model],
    modes: [...PI_MODES],
    mode,
    commands: [...offer.commands],
    images: offer.model !== undefined && offer.models.get(offer.model)?.images === true,
  };
}

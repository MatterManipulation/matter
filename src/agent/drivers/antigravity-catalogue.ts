import type { Command } from "../../sdk/agent-commands.ts";
import { ACCESS_NAMES } from "../engines.ts";
import type { ConfigOption } from "./acp-schemas.ts";
import { modelChoices, thinkingOption } from "./antigravity-protocol.ts";
import {
  type Catalogue,
  DEFAULT_CHOICE,
  type EngineMode,
  type EngineOption,
  MODEL_OPTION,
} from "./engine.ts";

/**
 * Matter's modes for Antigravity, each on one of `agy`'s own: `agy` asks
 * before edits and commands in its `default`, and Matter answers every ask
 * itself under "Works on its own", or declines all but its own server's in
 * `read-only`. "Decides when to ask" is `agy`'s `auto`, which approves edits
 * and safe commands itself and asks before the rest. What the person allowed
 * in `agy`'s own settings runs unasked in every mode, which the two that
 * promise asking say.
 */
export const AGY_MODES = [
  { id: "own", name: ACCESS_NAMES.own },
  { id: "decides", name: ACCESS_NAMES.decides },
  {
    id: "asks",
    name: ACCESS_NAMES.asks,
    description: "Asks before each change, except what you allowed in Antigravity.",
  },
  {
    id: "read-only",
    name: "Read only",
    description:
      "Reads the files of its folder it is pointed at and proposes a plan. It can't read files elsewhere, or list or search a folder: Antigravity asks before the first and does the others with commands, and only what you allowed in Antigravity runs.",
  },
] as const satisfies readonly EngineMode[];
export type AgyMode = (typeof AGY_MODES)[number]["id"];
export const isAgyMode = (mode: string): mode is AgyMode =>
  AGY_MODES.some((entry) => entry.id === mode);

/** `agy`'s own mode for each of Matter's. */
export const NATIVE_MODE: Record<AgyMode, string> = {
  own: "default",
  decides: "auto",
  asks: "default",
  "read-only": "default",
};

/** What `agy` offers in a session now: its options as it last listed them,
 * its commands, and whether its prompts take images and files' text. */
export interface AgyOffer {
  readonly options: readonly ConfigOption[];
  readonly commands: readonly Command[];
  readonly images: boolean;
  readonly files: boolean;
}

/** The current value of `agy`'s model and thinking options, by Matter's IDs. */
export function currentChoices(options: readonly ConfigOption[]): Record<string, string> {
  const model = options.find((option) => option.id === MODEL_OPTION)?.currentValue;
  const thinking = thinkingOption(options);
  return {
    ...(model ? { [MODEL_OPTION]: model } : {}),
    ...(thinking?.currentValue ? { [thinking.id]: thinking.currentValue } : {}),
  };
}

/** The catalogue for `offer` in `mode`, with the person's `choices` shown
 * (`DEFAULT_CHOICE` where they chose none) and `agy`'s own default for each
 * option, as it ran before any choice (`baseline`). */
export function catalogueOf(
  offer: AgyOffer,
  mode: string,
  choices: Readonly<Record<string, string>>,
  baseline: Readonly<Record<string, string>>,
): Catalogue {
  const optionOf = (option: ConfigOption | undefined, id: string, name: string) => {
    if (!option) return [];
    const values = modelChoices(option).map((entry) => ({ value: entry.value, name: entry.name }));
    const fallback = baseline[id];
    return [
      {
        id,
        name,
        current: choices[id] ?? DEFAULT_CHOICE,
        values,
        ...(fallback && values.some((value) => value.value === fallback)
          ? { default: fallback }
          : {}),
      } satisfies EngineOption,
    ];
  };
  const thinking = thinkingOption(offer.options);
  return {
    options: [
      ...optionOf(
        offer.options.find((option) => option.id === MODEL_OPTION),
        MODEL_OPTION,
        "Model",
      ),
      ...(thinking ? optionOf(thinking, thinking.id, "Thinking") : []),
    ],
    modes: [...AGY_MODES],
    mode,
    commands: [...offer.commands],
    images: offer.images,
    files: offer.files,
  };
}

import type { MenuOption } from "@matter/ui";
import { type EngineId, engineSpec } from "../agent/engines.ts";
import type { LimitFallback } from "../sdk/preferences.ts";

/** The value of a model menu's first choice, which names no model. */
export const NO_MODEL = "wait";

/** The value a model menu's option holds for `model`: its engine and its ID. */
export const modelValue = (model: LimitFallback): string =>
  JSON.stringify([model.engine, model.model]);

/** The model a menu's value names (`modelValue`), or none for `NO_MODEL`. */
export const modelOf = (value: string): LimitFallback | undefined => {
  if (value === NO_MODEL) return undefined;
  const [engine, model] = JSON.parse(value) as [EngineId, string];
  return { engine, model };
};

/** A model menu's options from `engines`, in their order: each model by its
 * name, its engine on the line under it, so the same name from two engines
 * reads apart; and `chosen`, when none of them lists it now, as it was chosen. */
export function modelOptions(
  engines: readonly EngineId[],
  listed: (engine: EngineId) => readonly { value: string; name: string }[],
  chosen: LimitFallback | undefined,
): MenuOption<string>[] {
  const offered = engines.flatMap((engine) =>
    listed(engine).map(
      (model): MenuOption<string> => ({
        value: modelValue({ engine, model: model.value }),
        label: model.name,
        description: engineSpec(engine).title,
      }),
    ),
  );
  if (!chosen || offered.some((option) => option.value === modelValue(chosen))) return offered;
  return [
    {
      value: modelValue(chosen),
      label: chosen.model,
      description: engineSpec(chosen.engine).title,
    },
    ...offered,
  ];
}

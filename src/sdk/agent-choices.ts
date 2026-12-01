// What a conversation's choices are before its agent has run on them.

import { DEFAULT_CHOICE, MODEL_OPTION } from "./agent-state.ts";

/** Whether an option with `values` can be set to `value`: one of them, or
 * `DEFAULT_CHOICE`, the engine's own, which no list carries as a row and
 * every option takes. */
export function offers(values: readonly { value: string }[], value: string): boolean {
  return value === DEFAULT_CHOICE || values.some((entry) => entry.value === value);
}

/** Choices in the order they are applied: the model first, since what else
 * it offers is its own and setting it takes the others back to its own. */
export function modelFirst(choices: Readonly<Record<string, string>>): [string, string][] {
  return Object.entries(choices).sort(
    ([a], [b]) => Number(b === MODEL_OPTION) - Number(a === MODEL_OPTION),
  );
}

/** The choices after the person picks `value` for option `id`, before the
 * agent runs. What a model offers is its own and a catalogue lists one
 * model's, so a model picked takes every other choice back to the engine's
 * own: nothing is sent that the model may not offer. Once it runs, the
 * session keeps each that it offers (`SessionOptions.afterModel`). */
export function picked(
  choices: Readonly<Record<string, string>>,
  id: string,
  value: string,
): Record<string, string> {
  return id === MODEL_OPTION ? { [id]: value } : { ...choices, [id]: value };
}

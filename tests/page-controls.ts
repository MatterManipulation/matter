// What a person does to a page's controls, in jsdom.
import { act } from "react";

/** Types `text` over what `field` holds, as the browser does: React hears only
 * a change made through the element's own setter. */
export const typeInto = (field: Element | null | undefined, text: string) =>
  act(async () => {
    if (!field) throw new Error("No field to type in");
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** A key pressed where the focus is, or at `target`. */
export const pressKey = (key: string, target: Element | null = document.activeElement) =>
  act(async () => {
    (target ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });

/** The button in `scope` a person reads or hears as `name`: its label or its words, whole. */
export const buttonIn = (scope: ParentNode | null | undefined, name: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (each) => each.getAttribute("aria-label") === name || each.textContent?.trim() === name,
  ) ?? null;
export const press = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) throw new Error("Nothing to press");
  await act(async () => element.click());
};

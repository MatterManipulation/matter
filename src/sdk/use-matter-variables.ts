import { useSyncExternalStore } from "react";
import { COLOR_ROLES, TYPE_AND_SHAPE_VARIABLES } from "./appearance.ts";

const NAMES = [
  ...COLOR_ROLES,
  // The bar's room comes and goes with a phone's keyboard, which is no change of appearance.
  ...TYPE_AND_SHAPE_VARIABLES.filter((name) => name !== "--matter-bar-room"),
  "--matter-glass-density",
  "color-scheme",
];
let cached: { key: string; value: Record<string, string> } | undefined;

function read(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const value = Object.fromEntries(
    NAMES.map((name) => [name, style.getPropertyValue(name).trim()]),
  );
  const key = JSON.stringify(value);
  if (cached?.key !== key) cached = { key, value };
  return cached.value;
}

function subscribe(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true });
  return () => observer.disconnect();
}

/** The current appearance variables and `color-scheme`, for documents that
 * cannot inherit them, such as a sandboxed iframe. Updates when the user
 * changes the appearance. */
export function useMatterVariables(): Record<string, string> {
  return useSyncExternalStore(subscribe, read);
}

import { useAtomValue } from "@effect/atom-react/Hooks";
import type * as Effect from "effect/Effect";
import type * as Atom from "effect/reactivity/Atom";
import { useCallback } from "react";
import type { Problem } from "../../sdk/errors.ts";
import { settled } from "./main.ts";

/** A request (`request`) as a component makes it: each call runs it and
 * answers that call's outcome (`settled`), so no component holds a request
 * it could forget to run, and none ends with the component. */
export function useRequest<Args extends readonly unknown[], A>(
  of: Atom.Atom<(...args: Args) => Effect.Effect<A, Problem>>,
): (...args: Args) => Promise<Problem | undefined> {
  const made = useAtomValue(of);
  return useCallback((...args: Args) => settled(made(...args)), [made]);
}

import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { WindowFrameContext } from "@matter/ui/host";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import type { MatterFailure } from "../coded-error.ts";
import type { CommandRef } from "../quark-commands.ts";
import type { ReadonlyValue } from "../readonly-value.ts";
import type { FollowRef, MethodRef, StateRef } from "../service.ts";
import type { SettingRef } from "../settings.ts";
import {
  atomOf,
  bindingAtom,
  bindingOf,
  type CallProblem,
  followAtom,
  problemOf,
  readAtom,
  runAtom,
  settingAtom,
  settled,
} from "./atoms.ts";
import { heldRead } from "./held-reads.ts";

/** A live value as React reads it: suspended until its current value,
 * thrown to Matter's boundary once it failed, so a component draws only the
 * current run's value. */
function useCurrent<A, B>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, MatterFailure>>,
  select: (value: A) => B,
): B {
  const registry = useContext(RegistryContext);
  // What isn't a value is marked by an instance of this module's own, which
  // wire data can never be, whatever its keys; an unchanged selection keeps
  // its identity and redraws nothing.
  const picked = useAtomValue(atom, (result) =>
    result._tag === "Success"
      ? select(result.value)
      : result._tag === "Failure"
        ? new NoValue(result.cause)
        : WAITING,
  );
  if (picked instanceof NoValue) {
    if (picked.cause) throw Cause.squash(picked.cause);
    // Suspended until the binding says to read again, and holding nothing of
    // it meanwhile: the binding keeps what it follows, so a view that leaves
    // before its value came leaves nothing to end. React retries any boundary
    // by this promise; Matter's own pane also redraws at the same change,
    // which React doesn't hold back (`QuarkScope`).
    throw bindingOf(registry).changed();
  }
  return picked as B;
}

/** A live value that isn't there: not yet, or failed with `cause`. */
class NoValue {
  constructor(readonly cause?: Cause.Cause<unknown>) {}
}
const WAITING = new NoValue();

const same = <A>(value: A) => value;

/**
 * The current value of a state member, or what `select` picks from it, which
 * redraws only when the pick changes. Matter draws the wait and any failure:
 * the component runs only with a value.
 */
export function useLive<A>(ref: StateRef<A>): ReadonlyValue<A>;
export function useLive<A, B>(ref: StateRef<A>, select: (value: ReadonlyValue<A>) => B): B;
export function useLive<A, B>(ref: StateRef<A>, select?: (value: ReadonlyValue<A>) => B) {
  return useCurrent(atomOf(ref), (select ?? same) as (value: ReadonlyValue<A>) => B);
}

/** One run's own outcome: its value, why it failed (`problem`), or, for a
 * run with neither, why it has none (`reason`): `"busy"`, one was going, so
 * this one never started; `"interrupted"`, it started and a later run took
 * its place or the component left, so what it did is unknown. */
export type Ran<O, E> =
  | { readonly ok: true; readonly value: O }
  | { readonly ok: false; readonly problem: CallProblem<E>; readonly reason?: never }
  | { readonly ok: false; readonly problem?: never; readonly reason: "busy" | "interrupted" };

/** A method's handle for a component: one run at a time. */
export interface CallHandle<I, O, E> {
  /** Runs it. While a run goes, another starts nothing (`reason: "busy"`),
   * or on a `latest` handle takes its place. Never rejects: it resolves this
   * run's own outcome. */
  readonly run: (...input: I extends void ? [] : [input: I]) => Promise<Ran<O, E>>;
  /** A run is going. */
  readonly busy: boolean;
  /** Why the latest run failed, until the next starts. */
  readonly problem: CallProblem<E> | undefined;
}

/**
 * A method's `run`, `busy` and `problem`. Leaving the component interrupts
 * its run. A row that needs its own run is its own component.
 *
 * A press while a run goes does nothing, which is right for a button: `busy`
 * shows it. Where the person's newest word must win instead (an address
 * typed over one still loading, a search as they type), `latest` ends the
 * going run for the new one.
 */
export function useCall<I, O, E>(
  ref: MethodRef<I, O, E>,
  options?: { readonly latest?: true },
): CallHandle<I, O, E> {
  const registry = useContext(RegistryContext);
  const latest = options?.latest === true;
  // The problem belongs to the method it came from: a new `ref` shows none.
  const [state, setState] = useState<{
    busy: boolean;
    problem: CallProblem<E> | undefined;
    of: MethodRef<I, O, E>;
  }>({ busy: false, problem: undefined, of: ref });
  /** Ends the going run; set before anything waits, so a second press in the
   * same tick finds it. */
  const going = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => going.current?.(), []);
  const run = useCallback(
    (...input: unknown[]): Promise<Ran<O, E>> => {
      if (going.current) {
        if (!latest) return Promise.resolve({ ok: false, reason: "busy" });
        going.current();
      }
      setState({ busy: true, problem: undefined, of: ref });
      return new Promise((resolve) => {
        const atom = runAtom(registry.get(bindingAtom), (binding) => binding.call(ref, input[0]));
        // A run can settle as it subscribes, before `stop` is set: it is read
        // once the microtask runs.
        let stop = (): void => {};
        const finish = (exit: Exit.Exit<unknown, unknown> | undefined) => {
          if (going.current !== end) return;
          going.current = undefined;
          queueMicrotask(() => stop());
          if (exit && Exit.isSuccess(exit)) {
            setState({ busy: false, problem: undefined, of: ref });
            resolve({ ok: true, value: exit.value as O });
          } else {
            const problem = exit ? problemOf(exit.cause as Cause.Cause<E>) : undefined;
            setState({ busy: false, problem, of: ref });
            resolve(
              problem === undefined ? { ok: false, reason: "interrupted" } : { ok: false, problem },
            );
          }
        };
        const end = () => finish(undefined);
        going.current = end;
        stop = registry.subscribe(
          atom,
          (result) => {
            const exit = settled(result);
            if (exit) finish(exit);
          },
          { immediate: true },
        );
      });
    },
    [registry, ref, latest],
  );
  return {
    run: run as CallHandle<I, O, E>["run"],
    busy: state.busy,
    problem: state.of === ref ? state.problem : undefined,
  };
}

/** A keyed read's state. `last` is the value of the read before, while this
 * one loads or after it failed: never the current one. */
export type Read<O, E> =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly last?: O }
  | { readonly kind: "ready"; readonly value: O }
  | { readonly kind: "failed"; readonly problem: CallProblem<E>; readonly last?: O };

const idle = Atom.make(AsyncResult.initial<never, never>());

function readOf<O, E>(result: AsyncResult.AsyncResult<O, E | MatterFailure>): Read<O, E> {
  if (result._tag === "Initial") return { kind: "loading" };
  if (result._tag === "Success")
    return result.waiting
      ? { kind: "loading", last: result.value }
      : { kind: "ready", value: result.value };
  const last =
    result.previousSuccess._tag === "Some" ? { last: result.previousSuccess.value.value } : {};
  const problem = problemOf(result.cause);
  // Interrupted, as by its own again(): it is read once more.
  if (result.waiting || !problem) return { kind: "loading", ...last };
  return { kind: "failed", problem: problem as CallProblem<E>, ...last };
}

/**
 * A method read by its input, shared by every component reading the same
 * input, and `idle` while `input` is undefined; a method without input is
 * read as `useRead(ref)`. `again()` reads it once more.
 *
 * A state with an input is read the same way and stays live: its work runs
 * from the first reader of an input until shortly after the last has gone;
 * a view that leaves and comes back at once keeps it. A new input is a new
 * read. Its failure is drawn here, and `again()` opens it anew.
 */
export function useRead<I, O, E>(
  ref: MethodRef<I, O, E>,
  ...input: I extends void ? [] : [input: I | undefined]
): Read<O, E> & { readonly again: () => void };
export function useRead<I, A, E>(
  ref: FollowRef<I, A, E>,
  input: I | undefined,
): Read<ReadonlyValue<A>, E> & { readonly again: () => void };
export function useRead<I, O, E>(
  ref: MethodRef<I, O, E> | FollowRef<I, O, E>,
  ...input: [input?: I | undefined]
): Read<O, E> & { readonly again: () => void } {
  const registry = useContext(RegistryContext);
  const atom =
    input.length && input[0] === undefined
      ? undefined
      : ref.kind === "follow"
        ? (followAtom(ref, input[0]) as Atom.Atom<AsyncResult.AsyncResult<O, E | MatterFailure>>)
        : readAtom(ref, input[0]);
  const result = useAtomValue(atom ?? idle);
  // A method's read is held while this view is drawn: let go by its last
  // drawn view, it ends at once, and reads anew for the next.
  const method = ref.kind === "method";
  useEffect(
    () => (atom && method ? heldRead(registry, atom) : undefined),
    [registry, atom, method],
  );
  const again = useCallback(() => {
    if (atom) registry.refresh(atom);
  }, [registry, atom]);
  return { ...(atom ? readOf(result) : { kind: "idle" as const }), again };
}

/** A setting's value, and what sets it: `set` answers the failure, if any,
 * and never rejects. */
export function useSetting<A>(
  ref: SettingRef<A>,
): readonly [value: A, set: (value: A) => Promise<MatterFailure | undefined>] {
  const registry = useContext(RegistryContext);
  const value = useCurrent(settingAtom(ref), same);
  const set = useCallback(
    (next: A) =>
      new Promise<MatterFailure | undefined>((resolve) => {
        const atom = runAtom(registry.get(bindingAtom), (binding) => binding.setSetting(ref, next));
        let stop = (): void => {};
        stop = registry.subscribe(
          atom,
          (result) => {
            const exit = settled(result);
            if (!exit) return;
            queueMicrotask(() => stop());
            resolve(
              Exit.isSuccess(exit)
                ? undefined
                : (problemOf(exit.cause) as MatterFailure | undefined),
            );
          },
          { immediate: true },
        );
      }),
    [registry, ref],
  );
  return [value, set];
}

/** Runs `handler` when the person presses the window command's keys or picks
 * it in the palette, while the component is mounted. */
export function useCommand(ref: CommandRef<string, true>, handler: () => void): void {
  const frame = useContext(WindowFrameContext);
  const onRun = useEffectEvent(handler);
  useEffect(() => frame?.command(ref.key, () => onRun()), [frame, ref.key]);
}

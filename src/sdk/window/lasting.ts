// A call that outlives the part that made it (`useLastingCall`), bound to the
// `on` it was made for and not to a run: one function for the page's life per
// `on` and method, which sends to the run there is now and waits while there
// is none, read from what the page holds (`QuarkRuns`, `@matter/ui/host`).
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { type QuarkRuns, QuarkRunsContext } from "@matter/ui/host";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useContext, useMemo } from "react";
import {
  type CodedFailure,
  isMatterFailure,
  type MatterFailure,
  matterFailure,
} from "../coded-error.ts";
import { UnexpectedFailure } from "../failures.ts";
import type { AnyMethodRef, MethodRef } from "../service.ts";
import { bindingOf, problemOf, registryOf } from "./atoms.ts";
import { useSaid } from "./everywhere.tsx";

/**
 * What a lasting call answers, told apart by `outcome`: `answered` by its
 * run (`ok`, or the method's own declared failure); `notRun`, it surely
 * didn't run and waiting won't change that (Matter refused it, or it can't
 * be sent from this page: its computer or its quark there no longer held
 * here, or the quark there at another revision), with Matter's problem, to
 * show and offer again as the method's own failure is; `unknown`, it may
 * have run (cut under way, the quark stopped under it, past its time, the
 * socket gone after it left, a failure out of its handler), with Matter's
 * problem. What surely didn't run and can go later (its computer away, its
 * quark between runs) never reaches the author: the call waits and goes.
 */
export type Lasted<O, E> =
  | { readonly outcome: "answered"; readonly ok: true; readonly value: O }
  | { readonly outcome: "answered"; readonly ok: false; readonly problem: E }
  | { readonly outcome: "notRun"; readonly problem: MatterFailure }
  | { readonly outcome: "unknown"; readonly problem: MatterFailure };

/** A method's call that outlives the part that made it (`useLastingCall`). */
export type LastingCall<I, O, E> = (
  ...input: I extends void ? [] : [input: I]
) => Promise<Lasted<O, E>>;

/** A lasting call that never left this page, and can't. */
class NeverSent extends matterFailure<NeverSent>()("NEVER_SENT", {
  message: "It wasn't sent: that computer's quark is no longer here, or was updated.",
}) {}

/** Where a failure of Matter's says its call got to, as it was raised: it
 * may have run (`mayHaveRun`), or surely didn't and can go later (`notNow`). */
type Marked = { readonly mayHaveRun?: unknown; readonly notNow?: unknown };

/** What one send answered, or `later`: it surely didn't run and can go once
 * the page's runs change. Read by the marks Matter sets where it raises a
 * failure, never by its code. */
function landed<O, E>(exit: Exit.Exit<unknown, CodedFailure>): Lasted<O, E> | "later" {
  if (Exit.isSuccess(exit)) return { outcome: "answered", ok: true, value: exit.value as O };
  const problem = problemOf(exit.cause) ?? new UnexpectedFailure({ mayHaveRun: true });
  if (!isMatterFailure(problem)) return { outcome: "answered", ok: false, problem: problem as E };
  const marked = problem as Marked;
  // May have run wins: a call is sent again by itself only when it surely didn't.
  if (marked.mayHaveRun === true) return { outcome: "unknown", problem };
  return marked.notNow === true ? "later" : { outcome: "notRun", problem };
}

/** Hears the page's changes from now: `next` resolves once one has come,
 * at once if one came since, so none between a read and a wait is missed. */
function listen(runs: QuarkRuns) {
  let heard = false;
  let wake: (() => void) | undefined;
  const stop = runs.subscribe(() => {
    heard = true;
    wake?.();
  });
  const next = Effect.callback<void>((resume) => {
    wake = () => {
      stop();
      resume(Effect.void);
    };
    if (heard) wake();
    return Effect.sync(stop);
  });
  return { stop, next };
}

/** One call of `ref` for `on`: to its run now, at the revision it had as the
 * call was made, waiting while it has none; sent again only after a refusal
 * that says it surely didn't run and can go later, and only once the
 * page's runs changed since, so it never spins. */
const sent = <O, E>(runs: QuarkRuns, on: string, ref: AnyMethodRef, input: unknown) =>
  Effect.gen(function* () {
    const made = runs.runOf(on);
    const gone: Lasted<O, E> = { outcome: "notRun", problem: new NeverSent() };
    if (made.kind === "gone") return gone;
    for (;;) {
      const change = listen(runs);
      const now = runs.runOf(on);
      if (now.kind === "gone" || now.revision !== made.revision) {
        change.stop();
        return gone;
      }
      if (now.kind === "reached") {
        const answer = landed<O, E>(
          yield* Effect.exit(bindingOf(registryOf(now.port)).call(ref, input)),
        );
        if (answer !== "later") {
          change.stop();
          return answer;
        }
      }
      yield* change.next;
    }
  });

/** Each page's lasting calls, by `on` and method: the same function for the page's life. */
const calls = new WeakMap<QuarkRuns, Map<string, WeakMap<object, unknown>>>();

function lastingOf<I, O, E>(runs: QuarkRuns, on: string, ref: MethodRef<I, O, E>) {
  const ofPage = calls.get(runs) ?? new Map<string, WeakMap<object, unknown>>();
  calls.set(runs, ofPage);
  const ofOn = ofPage.get(on) ?? new WeakMap<object, unknown>();
  ofPage.set(on, ofOn);
  const known = ofOn.get(ref);
  if (known) return known as LastingCall<I, O, E>;
  const call = ((...input: unknown[]) =>
    Effect.runPromise(sent<O, E>(runs, on, ref as AnyMethodRef, input[0]))) as LastingCall<I, O, E>;
  ofOn.set(ref, call);
  return call;
}

/** Outside Matter, as a quark's test draws a window: once, on the run the
 * part is drawn for, with no page to wait on. */
const once =
  <I, O, E>(registry: AtomRegistry.AtomRegistry, ref: MethodRef<I, O, E>) =>
  (...input: unknown[]): Promise<Lasted<O, E>> =>
    Effect.runPromise(
      Effect.exit(bindingOf(registry).call(ref as AnyMethodRef, input[0])).pipe(
        Effect.map((exit) => {
          const answer = landed<O, E>(exit);
          // With no page to wait on, what could go later can't.
          return answer === "later"
            ? { outcome: "notRun" as const, problem: new NeverSent() }
            : answer;
        }),
      ),
    );

/**
 * A method's call for the computer's quark the part is drawn for (the `<On>`
 * around it, else its window's), that goes on when the part goes: for what
 * must reach that quark though its window closed, a save. It goes to the run
 * there is now; made while its computer is away or its quark between runs,
 * it waits and goes when there is one, sent once. It lives in the page's
 * memory and ends with the page. The same function for the page's life for
 * its `on` and method; it never rejects, it resolves a `Lasted`.
 */
export function useLastingCall<I, O, E>(ref: MethodRef<I, O, E>): LastingCall<I, O, E> {
  const runs = useContext(QuarkRunsContext);
  // Its `on` alone: it follows no run, whether reached or not.
  const on = useSaid()?.on;
  const registry = useContext(RegistryContext);
  return useMemo(
    () => (runs && on ? lastingOf(runs, on, ref) : (once(registry, ref) as LastingCall<I, O, E>)),
    [runs, on, ref, registry],
  );
}

// biome-ignore-all lint/suspicious/noExplicitAny: refs of any shape share one cache; atomOf's overloads type each
import { RegistryContext, scheduleTask } from "@effect/atom-react/RegistryContext";
import type { QuarkWindowPort } from "@matter/ui/host";
import { QuarkWindowContext } from "@matter/ui/host";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { createElement, type FunctionComponent, type ReactNode, useContext } from "react";
import { type CodedFailure, isCodedFailure, type MatterFailure } from "../coded-error.ts";
import { arrivedFailure, arrivedMatterFailure, NotListed, UnexpectedFailure } from "../failures.ts";
import { inputKey } from "../input-key.ts";
import { quarkLacks } from "../live-frame.ts";
import type { ReadonlyValue } from "../readonly-value.ts";
import {
  type AnyFollowRef,
  type AnyMethodRef,
  type AnyStateRef,
  type FollowRef,
  type MethodRef,
  type StateRef,
  wireOf,
} from "../service.ts";
import type { SettingRef } from "../settings.ts";
import { released } from "./held-reads.ts";

/** What follows a live value hears: the value now, then each new one, or
 * once why it is lost, after which nothing more. */
interface Hears<F = MatterFailure> {
  value(value: unknown): void;
  lost(failure: F): void;
}

/**
 * How a window reaches its quark's run: what Matter's shell supplies for the
 * run the window is bound to, and a test supplies to draw a window without
 * one. Whoever follows a state member or a setting hears its value at once
 * where the binding holds one, since the binding keeps it, not its readers
 * (`windowPort`, `src/renderer/window-port.ts`), until the returned function
 * is called; it is lost when the binding ends (the run stopped, or its
 * frames broke), which Matter draws as its Reload.
 */
export interface WindowBinding {
  readonly live: (ref: AnyStateRef, hears: Hears) => () => void;
  /** A state with an input, as JSON: lost with its own declared failures
   * too, and never Matter's Reload. */
  readonly follow: (ref: AnyFollowRef, input: unknown, hears: Hears<CodedFailure>) => () => void;
  readonly call: (ref: AnyMethodRef, input: unknown) => Effect.Effect<unknown, CodedFailure>;
  readonly setting: (ref: SettingRef<any>, hears: Hears) => () => void;
  readonly setSetting: (ref: SettingRef<any>, value: unknown) => Effect.Effect<void, MatterFailure>;
  /** Resolves the next time something followed first has a value, is lost
   * or is let go: what waits on one reads it again then. */
  readonly changed: () => Promise<void>;
}

/** The binding of this page's registry, set once as its run's port makes
 * it (`registryOf`): every atom below reads it, and each run's port has a
 * registry of its own, so nothing of the last run's is in it. */
export const bindingAtom = Atom.keepAlive(Atom.make<WindowBinding | undefined>(undefined));

const UNBOUND = "A quark's window runs only inside Matter, which binds it to its quark";

/** The binding, as an atom being read or a registry holds it. */
export const bindingOf = (from: Atom.AtomContext | AtomRegistry.AtomRegistry): WindowBinding => {
  const binding = from.get(bindingAtom);
  if (!binding) throw new Error(UNBOUND);
  return binding;
};

/** An input as it crosses (`wireOf`). One that doesn't encode goes as it
 * is: main checks every input, and refuses it with why. */
const sent = (ref: AnyMethodRef | AnyFollowRef, input: unknown) =>
  wireOf(ref as AnyMethodRef)
    .input.encode(input)
    .pipe(Effect.orElseSucceed(() => input));

/** The binding a window's atoms read, made of the plain port Matter's shell
 * supplies (`QuarkWindowPort`, in `@matter/ui`, which carries no Effect
 * across bundles): each state member and setting as the port follows it,
 * its failures as their own classes, and each method as an effect. */
export const portBinding = (port: QuarkWindowPort): WindowBinding => ({
  changed: () => port.changed(),
  live: (ref, hears) =>
    port.live(ref.service, ref.member, {
      value: hears.value,
      lost: (failure) => hears.lost(arrivedMatterFailure(failure)),
    }),
  follow: (ref, input, hears) =>
    port.live(
      ref.service,
      ref.member,
      { value: hears.value, lost: (failure) => hears.lost(arrivedFailure(ref.errors, failure)) },
      input,
    ),
  call: (ref, input) =>
    sent(ref, input).pipe(
      Effect.flatMap((json) =>
        Effect.promise((signal) => port.call(ref.service, ref.member, json, signal)),
      ),
      Effect.flatMap((reply) =>
        reply.ok
          ? wireOf(ref).output.decode(reply.value).pipe(
              // An answer that doesn't fit what the method declares is a bug.
              Effect.orDie,
            )
          : Effect.fail(arrivedFailure(ref.errors, reply.error)),
      ),
    ),
  setting: (ref, hears) =>
    port.live("settings", ref.key, {
      value: hears.value,
      lost: (failure) =>
        hears.lost(
          // No state of that name: the quark's definition doesn't list it.
          quarkLacks(failure)
            ? new NotListed({ field: "settings", key: ref.key })
            : arrivedMatterFailure(failure),
        ),
    }),
  // `useSetting` hands out its `set` only with the setting's value, which
  // one the quark doesn't list never has.
  setSetting: (ref, value) =>
    Effect.promise((signal) => port.call("settings", "set", { key: ref.key, value }, signal)).pipe(
      Effect.flatMap((reply) =>
        reply.ok
          ? Effect.void
          : Effect.fail(
              reply.error.code === "UNKNOWN_METHOD"
                ? new NotListed({ field: "settings", key: ref.key })
                : arrivedMatterFailure(reply.error),
            ),
      ),
    ),
});

/** One registry per port: the windows of one run share their values, and a
 * new run, a new port, starts every value from nothing. An atom no one
 * holds goes in React's scheduler, after React's effects, as
 * `@effect/atom-react`'s own registry does: one first read as a component
 * draws is still there when the component subscribes, so a read or a state
 * with an input isn't begun, ended and begun again. */
const registries = new WeakMap<QuarkWindowPort, AtomRegistry.AtomRegistry>();
export function registryOf(port: QuarkWindowPort) {
  let registry = registries.get(port);
  if (!registry) {
    registry = AtomRegistry.make({
      initialValues: [[bindingAtom, portBinding(port)]],
      scheduleTask,
    });
    registries.set(port, registry);
  }
  return registry;
}

/** Gives what `Component` draws its run's registry, from the port Matter
 * supplies it: the hooks read it. */
export function bound<P extends object>(
  Component: FunctionComponent<P> | ((props: P) => ReactNode),
) {
  function Bound(props: P) {
    const port = useContext(QuarkWindowContext);
    const child = createElement(Component as FunctionComponent<P>, props);
    return port
      ? createElement(RegistryContext.Provider, { value: registryOf(port) }, child)
      : child;
  }
  return Bound;
}

/** What a window's failed call or read reads as: a declared failure, one of
 * Matter's, or Matter's unexpected failure for a bug. Interrupted work has
 * none. */
export type CallProblem<E> = E | MatterFailure;

export function problemOf<E>(cause: Cause.Cause<E>): CallProblem<E> | undefined {
  if (Cause.hasInterruptsOnly(cause)) return undefined;
  // A defect beside a declared failure makes the whole a defect, as Effect's
  // own recovery reads it.
  if (Cause.hasDies(cause)) return new UnexpectedFailure({ mayHaveRun: true });
  const error = Cause.findErrorOption(cause);
  if (error._tag === "Some" && isCodedFailure(error.value)) return error.value as CallProblem<E>;
  return new UnexpectedFailure({ mayHaveRun: true });
}

/** What is followed, as an atom: its value from the atom's first read where
 * the binding holds one, so a reader that comes back after a suspended
 * render finds it, and followed for as long as the registry keeps the atom. */
const followedAtom = <F = MatterFailure>(
  follow: (binding: WindowBinding, hears: Hears<F>) => () => void,
) =>
  Atom.readable<AsyncResult.AsyncResult<unknown, F>>((get) => {
    // Read again (a read's again()), it waits with what it had, so a
    // failure after keeps the last value, as a method's read does.
    let now = AsyncResult.waitingFrom(get.self<AsyncResult.AsyncResult<unknown, F>>());
    // What is heard while the atom is read is what the read returns.
    let read = false;
    const hear = (next: AsyncResult.AsyncResult<unknown, F>) => {
      now = next;
      if (read) get.setSelf(next);
    };
    get.addFinalizer(
      follow(bindingOf(get), {
        value: (value) => hear(AsyncResult.success(value)),
        lost: (failure) =>
          hear(
            AsyncResult.failureWithPrevious(Cause.fail(failure), { previous: Option.some(now) }),
          ),
      }),
    );
    read = true;
    return now;
  });

const live = Atom.family((ref: AnyStateRef) =>
  followedAtom((binding, hears) => binding.live(ref, hears)),
);

/** How long a keyed read begun by a draw that never held it is kept. React
 * draws a view that waits on a state again each time one arrives, throwing
 * the last draw away before anything of it held its reads: kept, the next
 * draw finds each read where it was, in flight or answered, rather than
 * asking the quark once more (a quark's run coming back can be drawn again
 * dozens of times in a second, each read then holding one of its calls'
 * places, `QUARK_CALLS_IN_FLIGHT`). A read a drawn view held ends as that
 * view goes (`heldRead`). */
const READ_KEPT_MS = 2_000;

/** Each method's keyed reads, one atom per input. Methods are few; inputs
 * aren't, so nothing here holds one: an input's atoms go `READ_KEPT_MS`
 * after no reader holds them, or at once as a drawn view lets go
 * (`heldRead`). */
const reads = new WeakMap<
  AnyMethodRef,
  (input: string) => Atom.Atom<AsyncResult.AsyncResult<any, any>>
>();
function readsOf(ref: AnyMethodRef) {
  const known = reads.get(ref);
  if (known) return known;
  // Keyed by the input's JSON form, which a value JSON has no form of (a
  // Date) needs, and read back as the input it is. One the schema refuses
  // goes as it was given, as `sent` sends it: main refuses it with why.
  const family = Atom.family((key: string) => {
    const atom: Atom.Atom<AsyncResult.AsyncResult<any, any>> = Atom.setIdleTTL(
      Atom.make((get) => {
        const binding = bindingOf(get);
        // Let go by its last drawn view: what ran is ended, and nothing runs.
        if (released(get.registry, atom)) return Effect.interrupt;
        return Effect.gen(function* () {
          if (key === "") return yield* binding.call(ref, undefined);
          const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
            key,
          ).pipe(Effect.orDie);
          const input = yield* wireOf(ref)
            .input.decode(json)
            .pipe(Effect.orElseSucceed(() => json));
          return yield* binding.call(ref, input);
        });
      }),
      READ_KEPT_MS,
    );
    return atom;
  });
  reads.set(ref, family);
  return family;
}

/** Each state with an input's follows, one atom per input, as `reads`. The
 * registry is the one count of a follow's readers, whoever reads it
 * (`useRead`, `atomOf`, an atom derived from it): its work runs from the
 * first reader of an input until shortly after the last has gone; a view
 * that leaves and comes back at once keeps it. "Shortly" is the registry's
 * idle: it lets an atom no one holds go in React's scheduler, after React's
 * effects (`registryOf`), and the atom's finalizer ends the watch. */
const follows = new WeakMap<
  AnyFollowRef,
  (input: string) => Atom.Atom<AsyncResult.AsyncResult<any, any>>
>();
function followsOf(ref: AnyFollowRef) {
  const known = follows.get(ref);
  if (known) return known;
  const family = Atom.family((key: string) =>
    followedAtom<CodedFailure>((binding, hears) => binding.follow(ref, JSON.parse(key), hears)),
  );
  follows.set(ref, family);
  return family;
}

/** A state with an input's live value for `input`: one atom per input. */
export const followAtom = <A, E>(
  ref: FollowRef<any, A, E>,
  input: unknown,
): Atom.Atom<AsyncResult.AsyncResult<ReadonlyValue<A>, E | MatterFailure>> =>
  followsOf(ref)(inputKey(Effect.runSync(sent(ref, input)))) as Atom.Atom<
    AsyncResult.AsyncResult<ReadonlyValue<A>, E | MatterFailure>
  >;

/**
 * The atom under a hook, for composing with Effect's `Atom` (`Atom.map`):
 * a state member's live value, one keyed read of a method, or a state with
 * an input's live value for one input. Its
 * `AsyncResult` is Effect's: a failure's `previousSuccess` is the last
 * value, not the current one. Unstable: `Atom` and `AsyncResult` are
 * modules Effect marks unstable, which a minor release of Effect may change.
 */
export function atomOf<A>(
  ref: StateRef<A>,
): Atom.Atom<AsyncResult.AsyncResult<ReadonlyValue<A>, MatterFailure>>;
export function atomOf<I, O, E>(
  ref: MethodRef<I, O, E>,
  ...input: I extends void ? [] : [input: I]
): Atom.Atom<AsyncResult.AsyncResult<O, E | MatterFailure>>;
export function atomOf<I, A, E>(
  ref: FollowRef<I, A, E>,
  input: I,
): Atom.Atom<AsyncResult.AsyncResult<ReadonlyValue<A>, E | MatterFailure>>;
export function atomOf(
  ref: AnyStateRef | AnyMethodRef | AnyFollowRef,
  input?: unknown,
): Atom.Atom<any> {
  if (ref.kind === "state") return live(ref);
  return ref.kind === "follow" ? followAtom(ref, input) : readAtom(ref, input);
}

/** A method's keyed read: one atom per input (`inputKey`). */
export const readAtom = <O, E>(
  ref: MethodRef<any, O, E>,
  input: unknown,
): Atom.Atom<AsyncResult.AsyncResult<O, E | MatterFailure>> =>
  readsOf(ref)(
    inputKey(input === undefined ? undefined : Effect.runSync(sent(ref, input))),
  ) as Atom.Atom<AsyncResult.AsyncResult<O, E | MatterFailure>>;

const settings = Atom.family((ref: SettingRef<any>) =>
  followedAtom((binding, hears) => binding.setting(ref, hears)),
);
export const settingAtom = <A>(
  ref: SettingRef<A>,
): Atom.Atom<AsyncResult.AsyncResult<A, MatterFailure>> =>
  settings(ref) as Atom.Atom<AsyncResult.AsyncResult<A, MatterFailure>>;

/** One run's atom: a fresh one per run, so one run's result is never
 * another's, gone (and its work interrupted) the moment nothing holds it. It
 * runs against the binding it started with, which a new binding never
 * repeats it on, and makes its effect inside, so a binding that throws fails
 * the run rather than its caller. */
export const runAtom = (
  binding: WindowBinding | undefined,
  run: (binding: WindowBinding) => Effect.Effect<unknown, CodedFailure>,
) =>
  Atom.setIdleTTL(
    Atom.make(Effect.suspend(() => (binding ? run(binding) : Effect.die(new Error(UNBOUND))))),
    0,
  );

/** The exit a settled result stands for, or none while it runs. */
export function settled<A, E>(result: AsyncResult.AsyncResult<A, E>): Exit.Exit<A, E> | undefined {
  if (result._tag === "Initial" || result.waiting) return undefined;
  return result._tag === "Success" ? Exit.succeed(result.value) : Exit.failCause(result.cause);
}

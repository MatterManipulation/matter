// A quark's window port as a test drives it without Matter: states, follows,
// settings and methods are keyed by `(service, member)` through the kit's
// typed refs (`StateRef`, `FollowRef`, `SettingRef`, `MethodRef`), so two
// services with the same member name never collide and the host's wire
// protocol (`QuarkWindowPort`, reply envelopes) stays private. Each call to
// `.window(children, options)` creates a window with its own independent
// route, location, navigation history and title history while sharing the
// port's backend state.
import type { QuarkWindowPort, WindowFailure } from "@matter/ui/host";
import { QuarkWindowContext } from "@matter/ui/host";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { createElement, type ReactNode } from "react";
import { isCodedFailure, type MatterFailure, matterFailureOf } from "../sdk/coded-error.ts";
import { inputKey } from "../sdk/input-key.ts";
import {
  type AnyFollowRef,
  type AnyMethodRef,
  type AnyStateRef,
  type FollowRef,
  type MethodRef,
  type StateRef,
  wireOf,
} from "../sdk/service.ts";
import type { SettingRef } from "../sdk/settings.ts";
import { testClient } from "./test-client.ts";
import {
  Bound,
  routeDriver,
  type TestWindow,
  type TestWindowOptions,
  type TestWindowRequest,
} from "./window-route.ts";

export type {
  TestQuarkScope,
  TestWindow,
  TestWindowOptions,
  TestWindowRequest,
} from "./window-route.ts";

// biome-ignore lint/suspicious/noExplicitAny: a setting ref of any value, as a list or union holds
type AnySettingRef = SettingRef<any>;

/** A coded failure given to `lose`, `fail` or `testFailure`: either a real
 * `CodedFailure` instance or a plain `{ code, message, guidance?, detail? }`. */
export interface TestProblem {
  readonly code: string;
  readonly message: string;
  readonly guidance?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Wraps a `TestProblem` as a real `MatterFailure` (`Error`) to throw inside
 * a `testWindowPort().on(...)` handler when a test needs a coded failure
 * without importing or constructing a quark failure class. */
export function testFailure(problem: TestProblem): MatterFailure {
  return isCodedFailure(problem)
    ? (problem as MatterFailure)
    : matterFailureOf({
        code: problem.code,
        message: problem.message,
        ...(problem.guidance !== undefined ? { guidance: problem.guidance } : {}),
        ...(problem.detail !== undefined ? { detail: problem.detail } : {}),
      });
}

/** One call or live subscription recorded on a test port, keyed by service and member. */
export interface PortCall {
  readonly service: string;
  readonly member: string;
  readonly input: unknown;
}

type PortReply = { ok: true; value?: unknown } | { ok: false; error: WindowFailure };

/** Matter's answer for a method with no output: its JSON form of nothing. */
const DONE: PortReply = { ok: true, value: null };
const CANCELLED: PortReply = {
  ok: false,
  error: { code: "ABORTED", message: "The call was cancelled." },
};

const aborted = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    if (signal.aborted) return resume(Effect.void);
    const abort = () => resume(Effect.void);
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });

const toWindowFailure = (error: unknown): WindowFailure => {
  if (isCodedFailure(error))
    return {
      code: error.code,
      message: error.message,
      ...(error.guidance !== undefined ? { guidance: error.guidance } : {}),
      ...(error.detail !== undefined ? { detail: error.detail } : {}),
    };
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string" &&
    "message" in error &&
    typeof (error as { message: unknown }).message === "string"
  ) {
    const problem = error as TestProblem;
    return {
      code: problem.code,
      message: problem.message,
      ...(problem.guidance !== undefined ? { guidance: problem.guidance } : {}),
      ...(problem.detail !== undefined ? { detail: problem.detail } : {}),
    };
  }
  return {
    code: "UNEXPECTED",
    message: error instanceof Error ? error.message : String(error),
  };
};

type Listener = Parameters<QuarkWindowPort["live"]>[2];
/** A state's value as the port holds it, by its service, member and input. */
type Held = { kind: "value"; value: unknown } | { kind: "lost"; failure: WindowFailure };

interface Watch {
  readonly service: string;
  readonly member: string;
  readonly input: unknown;
  readonly key: string;
  readonly serviceMemberKey: string;
  readonly listener: Listener;
}

interface RegisteredMethod {
  readonly ref: AnyMethodRef;
  readonly handler: (input: unknown, signal: AbortSignal) => unknown | Promise<unknown>;
}

interface RegisteredSetting {
  readonly handler: (value: unknown, signal: AbortSignal) => void | Promise<void>;
}

/** The computer a window drawn on a test's port alone is at, as the person
 * at their own Matter is (`useComputer`, `useHere`): its `on` is the one
 * `useEverywhere` gives the window's own run where no peers are drawn. */
const TEST_COMPUTER = { on: "here", name: "This computer", icon: "desktop", here: true } as const;

const liveCoordinates = (ref: AnyStateRef | AnyFollowRef | AnySettingRef) =>
  ref.kind === "setting"
    ? { service: "settings", member: ref.key }
    : { service: ref.service, member: ref.member };

const encodeFollowInput = (ref: AnyFollowRef, input: unknown): unknown =>
  Effect.runSync(
    wireOf(ref)
      .input.encode(input)
      .pipe(Effect.orElseSucceed(() => input)),
  );

const decodeMethodInput = (ref: AnyMethodRef, input: unknown): unknown =>
  Effect.runSync(
    wireOf(ref)
      .input.decode(input)
      .pipe(Effect.orElseSucceed(() => input)),
  );

const encodeMethodOutput = (ref: AnyMethodRef, output: unknown): unknown =>
  Effect.runSync(
    wireOf(ref)
      .output.encode(output)
      .pipe(Effect.orElseSucceed(() => (output === undefined ? null : output))),
  );

/** Fixture returned by `testWindowPort()`: drives live states, follows,
 * settings and methods by their typed refs and creates independent windows
 * sharing this backend state. */
export interface TestWindowPort {
  /** Creates a window bound to this port with its own independent route,
   * location, navigation history and title history. `options.at` sets its
   * initial location; call `win.navigate(next)` for later moves. */
  window(children: ReactNode, options?: TestWindowOptions): TestWindow;
  /** Sets the current value of a live state or setting. */
  set<A>(ref: StateRef<A> | SettingRef<A>, value: A): void;
  /** Sets the current value of a follow state for `input` (or for any input
   * without an exact entry when `input` is omitted). */
  set<I, A, E>(ref: FollowRef<I, A, E>, value: A, input?: I): void;
  /** Ends a live state or setting with a failure. */
  lose(ref: AnyStateRef | AnySettingRef, failure: TestProblem): void;
  /** Ends a follow state for `input` (or any input when omitted) with a failure. */
  lose<I, A, E>(ref: FollowRef<I, A, E>, failure: TestProblem, input?: I): void;
  /** Registers a handler for calls to `ref`. Return the output directly (or a
   * promise of it); throw a `CodedFailure` or `testFailure(...)` to fail. */
  on<I, O, E>(
    ref: MethodRef<I, O, E>,
    handler: (input: I, signal: AbortSignal) => O | Promise<O>,
  ): void;
  /** Registers a handler for writes to `ref` (`useSetting(ref)`'s setter). */
  on<A>(ref: SettingRef<A>, handler: (value: A, signal: AbortSignal) => void | Promise<void>): void;
  /** Fails subsequent calls to `ref` (or writes to a setting) with `failure`. */
  fail(ref: AnyMethodRef | AnySettingRef, failure: TestProblem): void;
  /** Holds calls to `ref` (or writes to a setting) until the returned release
   * function is called. */
  hold(ref: AnyMethodRef | AnySettingRef): () => void;
  /** Every call made on this port, in order, keyed by service and member. */
  readonly calls: readonly PortCall[];
  /** Inputs passed to calls matching `ref`, in order. */
  callsOf<I, O, E>(ref: MethodRef<I, O, E>): readonly I[];
  /** Values written to `ref` via `useSetting(ref)`, in order. */
  callsOf<A>(ref: SettingRef<A>): readonly A[];
  /** Every live subscription opened on this port, in order, keyed by service and member. */
  readonly follows: readonly PortCall[];
  /** Currently active live subscriptions, filtered to `ref` when given. */
  following(ref?: AnyStateRef | AnyFollowRef | AnySettingRef): readonly PortCall[];
}

/** Private association from a public `TestWindowPort` fixture to its underlying
 * `QuarkWindowPort`, used by `testPeers` and internal Matter tests without
 * exposing the host protocol on the public API. */
const internalPorts = new WeakMap<TestWindowPort, QuarkWindowPort>();

/** @internal */
export function internalPortOf(fixture: TestWindowPort): QuarkWindowPort {
  const port = internalPorts.get(fixture);
  if (!port) throw new TypeError("Expected a fixture returned by testWindowPort()");
  return port;
}

/**
 * A backend port fixture for window tests: states, follows, settings and
 * methods are stubbed and inspected through their typed refs (`set`, `lose`,
 * `on`, `fail`, `hold`, `calls`, `callsOf`, `follows`, `following`), keyed by
 * service and member. Call `.window(children, options)` to create one or more
 * independent windows sharing this backend state.
 */
export function testWindowPort(): TestWindowPort {
  const held = new Map<string, Held>();
  const wildcardHeld = new Map<string, Held>();
  const listening = new Map<string, Set<Watch>>();
  const listeningByServiceMember = new Map<string, Set<Watch>>();
  const active = new Set<Watch>();
  const follows: PortCall[] = [];
  const calls: PortCall[] = [];
  const methodHandlers = new Map<string, RegisteredMethod>();
  const settingHandlers = new Map<string, RegisteredSetting>();
  const holds = new Map<string, Deferred.Deferred<void>>();
  let waiting: Deferred.Deferred<void>[] = [];
  const smKey = (service: string, member: string) => `${service}\0${member}`;
  const keyOf = (service: string, member: string, input: unknown) =>
    `${service}\0${member}\0${inputKey(input)}`;
  const settingHoldKey = (key: string) => `settings\0set\0${key}`;
  const wake = () => {
    const now = waiting;
    waiting = [];
    for (const each of now) Deferred.doneUnsafe(each, Exit.void);
  };
  const deliver = (watch: Watch, state: Held) => {
    if (state.kind === "value") watch.listener.value(state.value);
    else watch.listener.lost(state.failure);
  };
  const tellExact = (service: string, member: string, input: unknown, state: Held) => {
    const key = keyOf(service, member, input);
    const first = !held.has(key);
    held.set(key, state);
    for (const watch of listening.get(key) ?? []) deliver(watch, state);
    if (first || state.kind === "lost") wake();
  };
  const tellWildcard = (service: string, member: string, state: Held) => {
    const sm = smKey(service, member);
    const first = !wildcardHeld.has(sm);
    wildcardHeld.set(sm, state);
    for (const watch of listeningByServiceMember.get(sm) ?? []) {
      if (!held.has(watch.key)) deliver(watch, state);
    }
    if (first || state.kind === "lost") wake();
  };
  const port: QuarkWindowPort = {
    computer: TEST_COMPUTER,
    live(service, member, listener, input) {
      const key = keyOf(service, member, input);
      const serviceMemberKey = smKey(service, member);
      const watch: Watch = { service, member, input, key, serviceMemberKey, listener };
      follows.push({ service, member, input });
      active.add(watch);
      const each = listening.get(key) ?? new Set();
      each.add(watch);
      listening.set(key, each);
      const bySm = listeningByServiceMember.get(serviceMemberKey) ?? new Set();
      bySm.add(watch);
      listeningByServiceMember.set(serviceMemberKey, bySm);
      const now = held.get(key) ?? wildcardHeld.get(serviceMemberKey);
      if (now) deliver(watch, now);
      return () => {
        active.delete(watch);
        each.delete(watch);
        bySm.delete(watch);
        // Match Matter's real port: a member without input stays held while a
        // window is mounted, so dropping its listener around a suspended read
        // of another member never wakes that wait in a loop.
        if (input !== undefined && each.size === 0) wake();
      };
    },
    changed: () => {
      const changed = Deferred.makeUnsafe<void>();
      waiting.push(changed);
      return Effect.runPromise(Deferred.await(changed));
    },
    call: (service, member, input, signal) =>
      Effect.runPromise(
        Effect.gen(function* () {
          calls.push({ service, member, input });
          const isSettingWrite =
            service === "settings" &&
            member === "set" &&
            typeof input === "object" &&
            input !== null &&
            "key" in input &&
            typeof (input as { key: unknown }).key === "string";
          const hold =
            holds.get(smKey(service, member)) ??
            (isSettingWrite
              ? holds.get(settingHoldKey((input as { key: string }).key))
              : undefined);
          const cancelled =
            signal.aborted ||
            (hold !== undefined &&
              (yield* Effect.raceFirst(
                Deferred.await(hold).pipe(Effect.as(false)),
                aborted(signal).pipe(Effect.as(true)),
              )));
          if (cancelled) return CANCELLED;
          if (isSettingWrite) {
            const { key, value } = input as { key: string; value: unknown };
            const settingHandler = settingHandlers.get(key);
            if (!settingHandler) return DONE;
            return yield* Effect.raceFirst(
              Effect.tryPromise({
                try: () => Promise.resolve(settingHandler.handler(value, signal)),
                catch: (error) => toWindowFailure(error),
              }).pipe(
                Effect.match({
                  onSuccess: () => DONE,
                  onFailure: (error): PortReply => ({ ok: false, error }),
                }),
              ),
              aborted(signal).pipe(Effect.as(CANCELLED)),
            );
          }
          const registered = methodHandlers.get(smKey(service, member));
          if (!registered) return DONE;
          const decodedInput = decodeMethodInput(registered.ref, input);
          return yield* Effect.raceFirst(
            Effect.tryPromise({
              try: () => Promise.resolve(registered.handler(decodedInput, signal)),
              catch: (error) => toWindowFailure(error),
            }).pipe(
              Effect.match({
                onSuccess: (output): PortReply => ({
                  ok: true,
                  value: encodeMethodOutput(registered.ref, output),
                }),
                onFailure: (error): PortReply => ({ ok: false, error }),
              }),
            ),
            aborted(signal).pipe(Effect.as(CANCELLED)),
          );
        }),
      ),
  };

  const holdKey = (key: string) => {
    const deferred = Deferred.makeUnsafe<void>();
    holds.set(key, deferred);
    return () => {
      if (holds.get(key) === deferred) holds.delete(key);
      Deferred.doneUnsafe(deferred, Exit.void);
    };
  };

  const fixture: TestWindowPort = {
    window(children: ReactNode, windowOptions?: TestWindowOptions): TestWindow {
      const route = routeDriver<TestWindowRequest>(windowOptions?.at, (request) => request);
      const element = route.element(
        createElement(
          QuarkWindowContext.Provider,
          { value: port },
          createElement(Bound, { client: testClient(), children }),
        ),
        windowOptions?.quark,
      );
      return {
        element,
        get location() {
          return route.location();
        },
        navigationRequests: route.navigationRequests,
        titleChanges: route.titleChanges,
        navigate: route.navigate,
      };
    },
    set(ref: AnyStateRef | AnyFollowRef | AnySettingRef, value: unknown, input?: unknown) {
      const { service, member } = liveCoordinates(ref);
      const state: Held = { kind: "value", value };
      if (ref.kind === "follow") {
        if (input === undefined) tellWildcard(service, member, state);
        else tellExact(service, member, encodeFollowInput(ref, input), state);
      } else {
        tellExact(service, member, undefined, state);
      }
    },
    lose(ref: AnyStateRef | AnyFollowRef | AnySettingRef, failure: TestProblem, input?: unknown) {
      const { service, member } = liveCoordinates(ref);
      const state: Held = { kind: "lost", failure: toWindowFailure(failure) };
      if (ref.kind === "follow") {
        if (input === undefined) tellWildcard(service, member, state);
        else tellExact(service, member, encodeFollowInput(ref, input), state);
      } else {
        tellExact(service, member, undefined, state);
      }
    },
    on(ref: AnyMethodRef | AnySettingRef, handler: (input: never, signal: AbortSignal) => unknown) {
      if (ref.kind === "setting") {
        settingHandlers.set(ref.key, {
          handler: handler as (value: unknown, signal: AbortSignal) => void | Promise<void>,
        });
      } else {
        methodHandlers.set(smKey(ref.service, ref.member), {
          ref,
          handler: handler as (input: unknown, signal: AbortSignal) => unknown | Promise<unknown>,
        });
      }
    },
    fail(ref: AnyMethodRef | AnySettingRef, failure: TestProblem) {
      const thrown = testFailure(failure);
      if (ref.kind === "setting") {
        settingHandlers.set(ref.key, {
          handler: () => {
            throw thrown;
          },
        });
      } else {
        methodHandlers.set(smKey(ref.service, ref.member), {
          ref,
          handler: () => {
            throw thrown;
          },
        });
      }
    },
    hold(ref: AnyMethodRef | AnySettingRef) {
      return ref.kind === "setting"
        ? holdKey(settingHoldKey(ref.key))
        : holdKey(smKey(ref.service, ref.member));
    },
    calls,
    callsOf(ref: AnyMethodRef | AnySettingRef): readonly never[] {
      if (ref.kind === "setting") {
        return calls.flatMap((call) =>
          call.service === "settings" &&
          call.member === "set" &&
          typeof call.input === "object" &&
          call.input !== null &&
          (call.input as { key?: unknown }).key === ref.key
            ? [(call.input as { value: unknown }).value]
            : [],
        ) as unknown as readonly never[];
      }
      return calls.flatMap((call) =>
        call.service === ref.service && call.member === ref.member
          ? [decodeMethodInput(ref, call.input)]
          : [],
      ) as unknown as readonly never[];
    },
    follows,
    following(ref?: AnyStateRef | AnyFollowRef | AnySettingRef): readonly PortCall[] {
      const target = ref ? liveCoordinates(ref) : undefined;
      return [...active].flatMap((watch) =>
        target === undefined || (watch.service === target.service && watch.member === target.member)
          ? [{ service: watch.service, member: watch.member, input: watch.input }]
          : [],
      );
    },
  };
  internalPorts.set(fixture, port);
  return fixture;
}

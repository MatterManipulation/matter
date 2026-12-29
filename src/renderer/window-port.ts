import type { QuarkWindowPort, WindowFailure } from "@matter/ui/host";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { inputKey } from "../sdk/input-key.ts";
import { isIpcFailure } from "../sdk/ipc-failure.ts";
import type { JsonValue } from "../sdk/json.ts";
import { quarkLacks } from "../sdk/live-frame.ts";
import { serviceAddress } from "../sdk/routes.ts";
import { frameReader } from "../state/frames.ts";
import { COMPUTER_AWAY, COMPUTER_DIDNT_ANSWER } from "../ui/conversation/unknown-outcome.ts";

type Listener = Parameters<QuarkWindowPort["live"]>[2];

/** At most this many of a port's calls are with main at once. Below the 64
 * main runs of one quark (`QUARK_CALLS_IN_FLIGHT`), so agents, other quarks
 * and other pages find a place while a list loads. */
const CALLS_AT_ONCE = 48;

/** A call never sent: its caller left, or the run's port is gone and another run takes it. */
const NEVER_SENT = {
  ok: false as const,
  error: {
    code: "ABORTED",
    message: "Its window was closed or reloaded.",
    detail: { notNow: true },
  },
};

/** A state member as its run's port follows it: one subscription at main,
 * under `name`, whoever listens; a state with an input, one per input
 * (`key`, by `inputKey`), which `input` is. */
interface Followed {
  /** Its subscription's name at main: a new one on each bridge it is bound over. */
  name: string;
  readonly service: string;
  readonly member: string;
  readonly key: string;
  readonly input: JsonValue | undefined;
  /** Its frames as read over the bridge it is bound over now. */
  read: ReturnType<typeof frameReader>;
  readonly listeners: Set<Listener>;
  /** What a listener that comes now hears at once. */
  now:
    | { readonly kind: "waiting" }
    | { readonly kind: "value"; readonly value: unknown }
    | { readonly kind: "lost"; readonly failure: WindowFailure };
}

/** A quark run's port as Matter's page holds it: what the quark's windows
 * reach the run through, and what the page tells it. */
export interface RunPort extends QuarkWindowPort {
  /** One of the run's panes is mounted on it, until the returned function
   * is called. */
  pane(): () => void;
  /** Binds the same run again over `bridge`, its computer's new connection
   * after one that went away: each state it follows is followed anew from
   * its first frame there, its listeners keeping the value they last heard
   * until then, so nothing of its windows waits or is drawn anew. */
  rebind(bridge: PortBridge): void;
  /** How many times a state of it changed for whoever waits on one (as
   * `changed` says). A pane redraws at each (`QuarkScope`). */
  readonly changes: { subscribe(hear: () => void): () => void; count(): number };
  dispose(): void;
}

/**
 * A quark run's port, as its windows reach the run: each state member as
 * its frames read into values (`frameReader`), each method as a call over
 * the bridge. What it asks of main names its run, which main refuses for
 * once the quark has started again; gone, it sends nothing more, and ends
 * the calls it had made.
 *
 * The port owns each state member's subscription, and its value: it opens
 * one at the member's first listener and keeps it while one of the run's
 * panes is mounted (`pane`) or anything listens, so a listener may come and
 * go, as React's readers do around a suspended render, and one that comes
 * hears the value at once. A view that waits for a first value listens to
 * nothing: `changed` and `changes` say when to read again. It names each
 * subscription and holds the name before it asks main, so what main sends of
 * it finds it in any order with main's answer.
 *
 * One main refuses or the quark ends, or one a frame went missing from, is
 * lost: its listeners hear why, now and when they come, and so does `lost`,
 * which offers the window's Reload, unless the quark has no such state; a
 * new port is a new binding, so nothing of this one stays current.
 *
 * It ends a subscription at main as its last reader leaves, at once, and
 * one main hasn't lost: main takes what the page sends in the order sent
 * (`answers`), and the quark's process takes an end before what it ends.
 *
 * A state with an input is followed per input while anything listens to
 * that input, panes or not: its quark's work for it runs only while it is
 * read. Its loss is its readers' alone, drawn where its value would be and
 * read again from there, so it never offers Reload, and a listener that
 * comes after it follows it anew. A view that leaves and comes back at once
 * keeps it, since the window's atom registry lets it go only shortly after
 * its last reader; one that comes back after that asks for it anew.
 */
/** What a run's port reaches its quark through: its computer's bridge. */
type PortBridge = Pick<DesktopBridge, "call" | "watch" | "unwatch" | "subscribeServices">;

/** A refusal that says only that its computer is away, before or as it was
 * asked: the state isn't lost, and is followed again once it is back (`rebind`). */
const awayOnly = (error: unknown) =>
  isIpcFailure(error) && (error.code === COMPUTER_AWAY || error.code === COMPUTER_DIDNT_ANSWER);

export function windowPort(
  first: PortBridge,
  quarkId: string,
  /** The quark's run it is bound to. */
  run: number,
  lost: (cause: string) => void,
): RunPort {
  const followed = new Map<string, Followed>();
  /** The bridge it is bound over now. */
  let bridge = first;
  /** Aborted as the port goes: every call it made is cancelled. */
  const gone = new AbortController();
  /** How many calls main has now, and what gives each that waits its place
   * (or none, once its caller or the port left), oldest first. */
  let calling = 0;
  const waiting = new Set<(place: boolean) => void>();
  const placeFor = (ends: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      const leave = () => settle(false);
      const settle = (place: boolean) => {
        waiting.delete(settle);
        ends.removeEventListener("abort", leave);
        resolve(place);
      };
      waiting.add(settle);
      ends.addEventListener("abort", leave, { once: true });
    });
  /** `bridge.call`, once fewer than `CALLS_AT_ONCE` are with main. */
  const callInTurn: PortBridge["call"] = async (quark, call, ends) => {
    if (calling < CALLS_AT_ONCE) calling += 1;
    else if (ends.aborted || !(await placeFor(ends))) return NEVER_SENT;
    try {
      // Its caller may have left as its turn came.
      return ends.aborted ? NEVER_SENT : await bridge.call(quark, call, ends);
    } finally {
      const [next] = waiting;
      if (next) next(true);
      else calling -= 1;
    }
  };
  let panes = 0;
  let disposed = false;
  let changes = 0;
  const changesHeard = new Set<() => void>();
  let nextChange: Promise<void> | undefined;
  /** A state got its first value, was lost, or was let go: whoever waits on
   * one reads it again. Told after the state's listeners heard, so what
   * reads again finds the value in what they hold. */
  const change = () => {
    changes += 1;
    for (const hear of [...changesHeard]) hear();
  };
  const hearChanges = (hear: () => void) => {
    changesHeard.add(hear);
    return () => void changesHeard.delete(hear);
  };

  /** An end the port tells main: one main refuses (`ABORTED` once quit has
   * begun, or the run is gone) is no less ended here, so nothing rejects
   * into the page. */
  const told = (sent: Promise<unknown>) => void sent.catch(() => {});
  /** Ends a subscription at main, unless main lost it: what it lost is
   * ended there already. */
  const end = (state: Followed) => {
    if (state.now.kind !== "lost") told(bridge.unwatch(quarkId, state.name));
  };
  /** Lets a member go once no pane is mounted and nothing listens. A view
   * may still wait on it, one whose pane isn't counted yet: it reads again,
   * which follows it anew. */
  const release = (state: Followed) => {
    const held = state.input === undefined && panes > 0;
    if (held || state.listeners.size > 0 || !followed.delete(state.name)) return;
    end(state);
    change();
  };
  /** Once, and only what the port still follows: one let go since is no
   * one's loss. */
  const lose = (state: Followed, failure: WindowFailure) => {
    if (state.now.kind === "lost" || !followed.has(state.name)) return;
    const first = state.now.kind === "waiting";
    state.now = { kind: "lost", failure };
    for (const listener of [...state.listeners]) listener.lost(failure);
    if (first) change();
    if (state.input !== undefined) {
      followed.delete(state.name);
      return;
    }
    // A state the quark doesn't have is its view's own failure, which binding
    // again would only repeat: the rest of the port goes on.
    if (!quarkLacks(failure)) lost(failure.message);
  };

  const hear: Parameters<PortBridge["subscribeServices"]>[0] = (update) => {
    const state = update.quarkId === quarkId ? followed.get(update.watch) : undefined;
    if (!state || state.now.kind === "lost") return;
    if ("lost" in update) return lose(state, update.lost);
    let value: unknown;
    try {
      value = state.read(update.frame);
    } catch (error) {
      // Lost here, not at main, which still has it.
      end(state);
      return lose(state, {
        code: "LIVE_STATE_LOST",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    const first = state.now.kind === "waiting";
    state.now = { kind: "value", value };
    for (const listener of [...state.listeners]) listener.value(value);
    if (first) change();
  };
  let stopListening = bridge.subscribeServices(hear);

  /** Asks main for `state`'s frames under its name, over the bridge now. */
  const watch = (state: Followed) => {
    // One let go meanwhile is no one's loss; one its computer is away for waits for it.
    const refused = (failure: WindowFailure) => lose(state, failure);
    const address = serviceAddress(quarkId, { name: state.service });
    bridge.watch(quarkId, address, state.member, state.name, run, state.input).then(
      (reply) => {
        if (!reply.ok) refused(reply.error);
      },
      (error: unknown) => {
        if (awayOnly(error)) return;
        refused(
          isIpcFailure(error)
            ? error
            : { message: error instanceof Error ? error.message : String(error) },
        );
      },
    );
  };

  const follow = (service: string, member: string, input: JsonValue | undefined): Followed => {
    const name = crypto.randomUUID();
    const state: Followed = {
      name,
      service,
      member,
      key: inputKey(input),
      input,
      read: frameReader(),
      listeners: new Set(),
      now: { kind: "waiting" },
    };
    followed.set(name, state);
    watch(state);
    return state;
  };
  const followedOf = (service: string, member: string, input: JsonValue | undefined) => {
    const key = inputKey(input);
    for (const state of followed.values())
      if (state.service === service && state.member === member && state.key === key) return state;
    return follow(service, member, input);
  };

  return {
    live(service, member, listener, input) {
      // A port that is gone follows nothing more: its windows are leaving.
      if (disposed) return () => {};
      const state = followedOf(service, member, input as JsonValue | undefined);
      state.listeners.add(listener);
      if (state.now.kind === "value") listener.value(state.now.value);
      else if (state.now.kind === "lost") listener.lost(state.now.failure);
      return () => {
        state.listeners.delete(listener);
        release(state);
      };
    },
    changes: { subscribe: hearChanges, count: () => changes },
    changed() {
      nextChange ??= new Promise((resolve) => {
        const stop = hearChanges(() => {
          stop();
          nextChange = undefined;
          resolve();
        });
      });
      return nextChange;
    },
    rebind(next) {
      if (disposed || next === bridge) return;
      // The old connection's subscriptions ended with its socket, at main.
      stopListening();
      bridge = next;
      stopListening = bridge.subscribeServices(hear);
      for (const state of [...followed.values()]) {
        // One main lost stays so: Reload binds it anew.
        if (state.now.kind === "lost") continue;
        followed.delete(state.name);
        state.name = crypto.randomUUID();
        state.read = frameReader();
        followed.set(state.name, state);
        watch(state);
      }
    },
    pane() {
      panes += 1;
      return () => {
        panes -= 1;
        // After the commit that let this pane go: one that takes the run over
        // in it, as a window turned to another computer does, counts first.
        queueMicrotask(() => {
          for (const state of [...followed.values()]) release(state);
        });
      };
    },
    async call(service, member, input, signal) {
      // A view that left may still call, as its file picker answers: its
      // port is gone, and what it asks goes nowhere.
      if (disposed) return NEVER_SENT;
      try {
        return await callInTurn(
          quarkId,
          {
            service: serviceAddress(quarkId, { name: service }),
            member,
            run,
            ...(input === undefined ? {} : { input: input as never }),
          },
          AbortSignal.any([signal, gone.signal]),
        );
      } catch (error) {
        // A failure that came as data (a socket gone, a call refused) keeps
        // its code and words; anything else is its message.
        if (isIpcFailure(error)) {
          const { code, message, guidance, detail } = error;
          return {
            ok: false,
            error: {
              message,
              ...(code ? { code } : {}),
              ...(guidance ? { guidance } : {}),
              ...(detail ? { detail } : {}),
            },
          };
        }
        return {
          ok: false,
          error: { message: error instanceof Error ? error.message : String(error) },
        };
      }
    },
    dispose() {
      disposed = true;
      stopListening();
      for (const state of followed.values()) end(state);
      followed.clear();
      gone.abort();
    },
  };
}

/**
 * The port of a quark with no backend, which nothing of runs: a state read
 * through it is one the quark lacks, its view's own failure (`quarkLacks`)
 * that offers no Reload, and a call reaches no method. Nothing it holds
 * needs ending.
 */
export function backendlessPort(quarkId: string): RunPort {
  const failure = (code: string) => ({ code, message: `${quarkId} has no backend` });
  return {
    live(_service, _member, listener) {
      listener.lost(failure("UNKNOWN_STATE"));
      return () => {};
    },
    changed: () => new Promise(() => {}),
    changes: { subscribe: () => () => {}, count: () => 0 },
    pane: () => () => {},
    rebind() {},
    call: async () => ({ ok: false, error: failure("UNKNOWN_METHOD") }),
    dispose() {},
  };
}

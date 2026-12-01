import type { KeyEffect } from "../contract/desk-dictation.ts";

/** How long Option is held alone before dictation listens: a shortcut with
 * Option (Option+arrow, an accent) presses its other key well before. */
export const HOLD_MS = 200;
/** How soon after a tap the second must start for the two to be a double-tap. */
export const SECOND_TAP_MS = 400;

export type { KeyEffect };

/** A key as main sees it in `before-input-event`. `dictation`: it is the
 * dictation key (Option, Alt off a Mac); `modified`: another modifier is down
 * with it, which makes it part of a shortcut. */
export interface DictationKey {
  type: "down" | "up";
  dictation: boolean;
  modified: boolean;
  /** ⌘ or Ctrl is down with it: a shortcut, which may change the field. */
  shortcut: boolean;
  repeat: boolean;
  escape: boolean;
}

/** `swallow`: the key ended or cancelled a take, and the page never hears it. */
export interface KeyOutcome {
  effect?: KeyEffect;
  swallow: boolean;
}

interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(timer: unknown): void;
  now(): number;
}

type State =
  /** `tapped`: when a lone tap ended, while a second may follow it. */
  | { kind: "idle"; tapped?: number }
  | { kind: "pressed"; timer: unknown; second: boolean }
  /** Listening while the key is held. */
  | { kind: "held" }
  /** Listening after a double-tap, until the next tap. */
  | { kind: "hands-free" }
  /** A take ended with the key still down: its release is the take's. */
  | { kind: "ended" };

/**
 * Turns presses of the dictation key into starts, writes and cancels: held
 * alone past `HOLD_MS` it listens until released; tapped twice it listens
 * until tapped again; Escape while it listens cancels, and any other key ends
 * it as a release would. `start` comes
 * from a timer, so it reaches `on` rather than a key's outcome.
 */
export function dictationKeys(
  on: (effect: KeyEffect) => void,
  timers: Timers = {
    set: (run, ms) => setTimeout(run, ms),
    clear: (timer) => clearTimeout(timer as NodeJS.Timeout),
    now: () => performance.now(),
  },
) {
  let state: State = { kind: "idle" };
  const listening = () => state.kind === "held" || state.kind === "hands-free";
  const disarm = () => {
    if (state.kind === "pressed") timers.clear(state.timer);
  };
  const press = (second: boolean) => {
    const timer = timers.set(() => {
      state = { kind: "held" };
      on("start-held");
    }, HOLD_MS);
    state = { kind: "pressed", timer, second };
  };
  return {
    key(key: DictationKey): KeyOutcome {
      if (key.repeat) return { swallow: false };
      const own = key.dictation && !key.modified;
      if (key.type === "down" && !own) {
        // Escape throws a take away; any other key ends it, and what was heard
        // is written: a bumped key mustn't lose minutes of speech.
        if (listening()) {
          // Hands-free, the key is up: its next press is a new one.
          state = state.kind === "held" ? { kind: "ended" } : { kind: "idle" };
          const effect = key.escape ? "cancel" : key.shortcut ? "aside" : "write";
          return { effect, swallow: key.escape };
        }
        disarm();
        state = state.kind === "ended" ? state : { kind: "idle" };
        return { swallow: false };
      }
      if (key.type === "down") {
        if (state.kind === "hands-free") {
          state = { kind: "ended" };
          return { effect: "write", swallow: true };
        }
        if (state.kind === "idle") {
          const { tapped } = state;
          press(tapped !== undefined && timers.now() - tapped <= SECOND_TAP_MS);
        }
        return { swallow: false };
      }
      if (!key.dictation) return { swallow: false };
      // The dictation key let go.
      if (state.kind === "held") {
        state = { kind: "idle" };
        return { effect: "write", swallow: true };
      }
      if (state.kind === "ended") {
        state = { kind: "idle" };
        return { swallow: true };
      }
      if (state.kind === "pressed") {
        timers.clear(state.timer);
        if (state.second) {
          state = { kind: "hands-free" };
          on("start-hands-free");
          return { swallow: true };
        }
        state = { kind: "idle", tapped: timers.now() };
      }
      return { swallow: false };
    },
    /** Matter's window lost the keyboard: a take ends, what it heard kept to
     * copy, and a press it didn't see the end of counts for nothing. */
    blur() {
      const was = listening();
      disarm();
      state = { kind: "idle" };
      if (was) on("aside");
    },
    /** The mouse pressed while the key is down: an Option-click or an
     * Alt-drag. Before the hold it never listens; a held take ends with what
     * it heard set aside, as the click may have moved the caret or selected text.
     * Hands-free, a click only moves the caret, and listening goes on. */
    pointer(): KeyEffect | undefined {
      if (state.kind === "pressed") {
        timers.clear(state.timer);
        state = { kind: "ended" };
      } else if (state.kind === "held") {
        state = { kind: "ended" };
        return "aside";
      }
      return undefined;
    },
    /** A take started without a key (the message box's mic): it listens
     * hands-free, so the key's next press writes as after a double-tap. */
    handsFree() {
      disarm();
      state = { kind: "hands-free" };
    },
    /** The take ended without a key (nowhere to write, a failure, its time
     * up): the key's release, if it is down, is the take's. */
    stop() {
      disarm();
      state =
        state.kind === "held" || state.kind === "pressed" ? { kind: "ended" } : { kind: "idle" };
    },
  };
}

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as MutableRef from "effect/MutableRef";
import type * as Scope from "effect/Scope";
import type { Input, WebContents, WebFrameMain } from "electron";
import type { DeskService } from "../contract/desk.ts";
import type { DictationEvent, FieldKind, WriteResult } from "../contract/desk-dictation.ts";
import type { DictationKeyChoice } from "../sdk/dictation.ts";
import { DeskLink } from "./desk-link.ts";
import { inFrame, markField, writeField } from "./dictation-field.ts";
import { dictationKeys } from "./dictation-keys.ts";
import { MainWindow } from "./main-window.ts";

/** What dictation needs of the desktop: the microphone as the system grants
 * it to Matter, and whether this is a Mac. */
export interface DictationSystem {
  readonly microphone: {
    readonly status: Effect.Effect<"granted" | "denied" | "not-determined">;
    readonly ask: Effect.Effect<boolean>;
    /** Opens the system's microphone settings, where it has one place for them. */
    readonly settings: Effect.Effect<void>;
  };
  /** Off a Mac, an Alt release that ended a take is kept from the page,
   * where it would open the hidden menu bar. */
  readonly mac: boolean;
}

/** The field a take marked: the window or page it was in, and its frame. */
interface Marked {
  readonly take: string;
  readonly contents: WebContents;
  readonly frame: WebFrameMain;
}

/**
 * Dictation's half in the shell: the key, answered in Electron's own turn
 * from what the shell holds, where it was pressed, the field each take
 * marked and its write, and the microphone. It tells the server what the
 * key did, in order (`DESK.events.dictation`), and does what the server asks
 * of it (`desk`); the server's half owns the takes, the card and the speech.
 */
export class DictationShell extends Context.Service<
  DictationShell,
  {
    /** A key in Matter's window or a page in it, before the page hears it:
     * true when the page mustn't. Electron's input callback, answered in
     * its turn. */
    readonly key: (contents: WebContents, input: Input) => boolean;
    /** Matter's window lost the keyboard. */
    readonly blur: () => void;
    /** A press of the mouse in Matter's window or a page in it: with the key
     * held, an Option-click or an Alt-drag, never dictation. */
    readonly pointer: () => void;
    /** What the server asks of it: the desk's dictation calls. */
    readonly desk: DeskService<"dictation">;
  }
>()("@matter/DictationShell") {
  static readonly layer = (system: DictationSystem) => Layer.effect(DictationShell, make(system));
}

/** Whether a key is the dictation key, as the person chose it. */
const isKey = (input: Input, choice: DictationKeyChoice) => {
  if (input.key !== "Alt") return false;
  if (choice === "either") return true;
  if (choice === "left") return input.code === "AltLeft";
  if (choice === "right") return input.code === "AltRight";
  return false;
};

/** Writes `text` at the caret of the field `marked` holds, if the page still
 * has the keyboard there. */
const write = ({ take, contents, frame }: Marked, text: string) =>
  Effect.gen(function* () {
    // A frame that went reads as moved: its own fields throw once it's gone.
    const same = yield* Effect.try(() => {
      const focused = contents.isDestroyed() ? undefined : contents.focusedFrame;
      return (
        !frame.detached &&
        focused?.processId === frame.processId &&
        focused?.routingId === frame.routingId
      );
    }).pipe(Effect.orElseSucceed(() => false));
    if (!same) return "moved" as const;
    return yield* Effect.tryPromise(
      () => frame.executeJavaScript(inFrame(writeField, take, text), true) as Promise<WriteResult>,
    ).pipe(Effect.orElseSucceed((): WriteResult => "moved"));
  });

const make = Effect.fn("DictationShell.make")(function* (
  system: DictationSystem,
): Effect.fn.Return<DictationShell["Service"], never, DeskLink | MainWindow | Scope.Scope> {
  const clock = yield* Clock.Clock;
  const runFork = yield* FiberSet.makeRuntime<never>();
  const link = yield* DeskLink;
  const window = yield* MainWindow;
  // The person's keys and clicks, told to the server in order as they come.
  const raise = (event: DictationEvent) => link.tell(link.raise.dictation(event));
  /** The key as the server last said it is. */
  const choice = MutableRef.make<DictationKeyChoice>("off");
  /** Where the last key came in: a take marks its field there. */
  const keyedIn = MutableRef.make<WebContents | undefined>(undefined);
  /** The field the latest take marked, until it is written or another marks. */
  const marked = MutableRef.make<Marked | undefined>(undefined);

  // The key's state machine, its time on the Clock and its timers in this scope.
  const keys = dictationKeys(raise, {
    set: (run, ms) => runFork(Effect.andThen(Effect.sleep(ms), Effect.sync(run))),
    clear: (timer) => (timer as Fiber.Fiber<void>).interruptUnsafe(),
    now: () => clock.currentTimeMillisUnsafe(),
  });

  return DictationShell.of({
    key: (contents, input) => {
      if (input.type !== "keyDown" && input.type !== "keyUp") return false;
      const dictating = isKey(input, MutableRef.get(choice));
      if (input.type === "keyDown" && !dictating && !input.isAutoRepeat) raise("other-key");
      MutableRef.set(keyedIn, contents);
      const outcome = keys.key({
        type: input.type === "keyDown" ? "down" : "up",
        dictation: dictating,
        modified: input.shift || input.control || input.meta,
        shortcut: input.control || input.meta,
        repeat: input.isAutoRepeat,
        escape: input.key === "Escape",
      });
      if (outcome.effect) raise(outcome.effect);
      return outcome.swallow && (input.key !== "Alt" || !system.mac);
    },
    blur: () => keys.blur(),
    pointer: () => {
      const effect = keys.pointer();
      if (effect) raise(effect);
    },
    desk: {
      mark: (take, handsFree) =>
        Effect.gen(function* () {
          if (handsFree) keys.handsFree();
          const contents = MutableRef.get(keyedIn);
          const frame = contents?.focusedFrame;
          MutableRef.set(marked, contents && frame ? { take, contents, frame } : undefined);
          if (!contents || !frame) return "none" as const;
          return yield* Effect.tryPromise(
            () => frame.executeJavaScript(inFrame(markField, take), true) as Promise<FieldKind>,
          ).pipe(Effect.orElseSucceed((): FieldKind => "none"));
        }),
      // Only the field this take marked, and only once.
      write: (take, text) =>
        Effect.suspend(() => {
          const field = MutableRef.get(marked);
          if (field?.take !== take) return Effect.succeed("moved" as const);
          MutableRef.set(marked, undefined);
          return write(field, text);
        }),
      ended: () => Effect.sync(() => keys.stop()),
      keyChoice: (key) =>
        Effect.sync(() => {
          MutableRef.set(choice, key);
          keys.blur();
        }),
      microphone: system.microphone.status,
      askMicrophone: system.microphone.ask,
      // The message box's mic, pressed in Matter's window: its field is the one
      // the person is in. With no window, nothing.
      toggle: Effect.sync(() => {
        const contents = window.current()?.webContents;
        if (!contents) return;
        MutableRef.set(keyedIn, contents);
        raise("toggled");
      }),
      microphoneSettings: system.microphone.settings,
    },
  });
});

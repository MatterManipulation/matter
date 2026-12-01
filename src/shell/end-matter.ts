import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import type { Handoff } from "../contract/desk.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import { checkToOpen } from "../updates/installer.ts";
import type { ServerChild, ServerEnd } from "./server-child.ts";

/** The update's file couldn't be opened: `description`, what the system said. */
class UpdateOpenFailed extends matterFailure<UpdateOpenFailed>()("UPDATE_OPEN_FAILED", {
  fields: { description: Schema.String },
  unsent: ["description"],
  message: "Matter couldn't open the new version's installer.",
  agentGuidance: ({ description }) => `${description}`,
}) {}

/** How long a quit runs before a Quit asked again ends Matter at once: a
 * Quit pressed twice as a quit begins never cuts it short, and past it the
 * next Quit is the way out of a quit that hangs. */
export const QUIT_STALLED_MS = 10_000;

/**
 * How Matter ends once Quit's steps began: the server's stop settles first,
 * then each of the shell's steps before the next, including one that failed;
 * then an Install's installer, checked once more against the size and sha256
 * it was reviewed with, is handed to the system (`open` answers why when it
 * couldn't), the last thing before `quit`. It is opened only when the server
 * stopped in order, so no process of Matter's is left for the installer to
 * find; otherwise the log says why it wasn't. One that can't be opened is said
 * to the person, and once they answer, Matter opens again. The box never holds
 * Matter: a quit asked again while it waits ends Matter as any stalled quit.
 */
interface EndEffects {
  open(file: string): Effect.Effect<string>;
  log(line: string): Effect.Effect<void>;
  /** A box for the person, settled once they answer it. */
  tell(title: string, message: string): Promise<void>;
  relaunch(): void;
  quit(): void;
}

export const endMatter = Effect.fn("Matter.end")(function* (
  stopped: Effect.Effect<ServerEnd>,
  steps: readonly Effect.Effect<unknown>[],
  handoff: () => Handoff | undefined,
  effects: EndEffects,
) {
  const server = yield* stopped;
  // In order: the exact stop calls and their process selection remain with
  // the owners that made them.
  for (const step of steps) yield* Effect.exit(step);
  const installer = handoff();
  if (installer && !server.inOrder)
    yield* effects.log(
      `Install's installer ${installer.file} wasn't opened: Matter's server ${server.how} before its stop settled`,
    );
  else if (installer) {
    const opened = yield* Effect.exit(
      Effect.gen(function* () {
        // The exact file reviewed, refused when it changed since.
        yield* checkToOpen(installer.file, installer);
        const refused = yield* effects.open(installer.file);
        if (refused) return yield* new UpdateOpenFailed({ description: refused });
      }),
    );
    if (Exit.isFailure(opened)) {
      const error = Cause.squash(opened.cause);
      yield* effects.log(`Opening ${installer.file} failed: ${failureAccount(error)}`);
      // Answered, or failed to show, before Matter opens again and quits.
      yield* Effect.exit(
        Effect.promise(() => effects.tell("Matter update", problemOf(error).message)),
      );
      effects.relaunch();
    }
  }
  effects.quit();
}, Effect.uninterruptible);

/** What Matter's one way out does besides `EndEffects`: hides Matter's
 * windows, stops the server and, when a quit stalled, ends its group; the
 * shell's steps in order after the server's stop; and the end of Matter at
 * once, with nothing waited for. */
interface QuitEffects extends EndEffects {
  hide(): void;
  readonly server: Pick<ServerChild, "stop" | "kill">;
  steps(): readonly Effect.Effect<unknown>[];
  exit(): void;
}

/**
 * Matter's one way out, which Apply and Quit share, made on the clock it
 * reads. The first quit asked hides Matter's windows at once, before
 * anything is waited for, then asks the server to stop and waits for its
 * exit, runs the shell's steps in order, and hands over Install's installer
 * as it stood then; only its own last step ends Matter. A quit asked while it
 * runs does nothing until it has run `QUIT_STALLED_MS`; from then the next
 * ends the server's group, waits for that, and ends Matter, opening no
 * installer, and the next start ends what `processes.json` recorded, as after
 * a crash. Once it began no handoff is taken; a handoff is taken once.
 */
export const quitOwner = (effects: QuitEffects) =>
  Effect.map(Effect.context<never>(), (context) => {
    const run = Effect.runForkWith(context);
    const runSync = Effect.runSyncWith(context);
    const now = () => runSync(Clock.currentTimeMillis);
    let phase: "running" | "ending" | "forcing" | "ended" = "running";
    let since = 0;
    let handoff: Handoff | undefined;
    /** Matter was launched again while it quit: it opens once this quit ends. */
    let again = false;
    let relaunched = false;
    /** Matter opens again once it has ended: once, whoever asks. */
    const relaunch = () => {
      if (relaunched) return;
      relaunched = true;
      effects.relaunch();
    };
    /** As Matter ends: opens it again for a launch that came meanwhile,
     * unless it opens Install's installer, which replaces it. */
    const reopen = (installing: boolean) => {
      if (!again) return;
      if (installing)
        runSync(
          effects.log(
            "A launch as Matter quit for Install opens no Matter: it opens the installer instead",
          ),
        );
      else relaunch();
    };
    /** What the quit under way waits on, for the log when it stalls; the
     * installer is reached at `the installer's opening`. */
    let at:
      | "the server's stop"
      | "the shell's steps"
      | "the installer's opening"
      | "the person's answer to its box" = "the server's stop";
    /** The quit stalled and was asked again: the server's group is ended,
     * then Matter, and the installer, if one was handed over and not yet
     * reached, isn't opened. */
    const force = (waited: number) => {
      phase = "forcing";
      const dropped = handoff;
      handoff = undefined;
      // Written before the end, which waits for nothing past the server.
      runSync(
        effects.log(
          `Matter's quit waited ${waited} ms on ${at}: it ends Matter's server, then itself, without waiting for the rest`,
        ),
      );
      if (dropped && (at === "the server's stop" || at === "the shell's steps"))
        runSync(
          effects.log(
            `Install's installer ${dropped.file} wasn't opened: Matter's server was ended before it stopped in order`,
          ),
        );
      run(
        Effect.exit(effects.server.kill).pipe(
          Effect.andThen(
            Effect.sync(() => {
              phase = "ended";
              // No installer opens past a forced end.
              reopen(false);
              effects.exit();
            }),
          ),
        ),
      );
    };
    return {
      /** Whether a quit has begun. */
      get quitting() {
        return phase !== "running";
      },
      /**
       * A launch of Matter while this one runs: false, and nothing asked,
       * before a quit has begun (Matter's window comes forward instead);
       * true once one has, when Matter opens again as its quit ends, however
       * it ends, once however many came, unless it opens Install's
       * installer. A launch never finds a Matter still stopping and opens
       * nothing.
       */
      openAgain(): boolean {
        if (phase === "running") return false;
        again = true;
        // Already ending: it opens as this process exits.
        if (phase === "ended") reopen(handoff !== undefined);
        return true;
      },
      /** Install's installer, opened as Matter ends: false, and not taken,
       * once a quit has begun or one was taken. */
      handOff(next: Handoff): boolean {
        if (phase !== "running" || handoff) return false;
        handoff = next;
        return true;
      },
      /** A quit asked of Electron: true only for this owner's own last step,
       * the one that may end Matter. */
      asked(): boolean {
        if (phase === "ended") return true;
        if (phase === "forcing") return false;
        if (phase === "ending") {
          const waited = now() - since;
          if (waited >= QUIT_STALLED_MS) force(waited);
          return false;
        }
        phase = "ending";
        since = now();
        effects.hide();
        run(
          endMatter(
            Effect.tap(effects.server.stop, () =>
              Effect.sync(() => {
                at = "the shell's steps";
              }),
            ),
            effects.steps(),
            () => {
              at = "the installer's opening";
              return handoff;
            },
            {
              ...effects,
              relaunch,
              tell: (title, message) => {
                at = "the person's answer to its box";
                return effects.tell(title, message);
              },
              quit: () => {
                // A forced end is the server's group's, then Matter's.
                if (phase !== "ending") return;
                phase = "ended";
                reopen(handoff !== undefined);
                effects.quit();
              },
            },
          ),
        );
        return false;
      },
    };
  });

/** Matter's one way out, as `quitOwner` makes it. */
export type QuitOwner = Effect.Success<ReturnType<typeof quitOwner>>;

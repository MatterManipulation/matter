import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type { Connections } from "../door/connections.ts";
import type { Devices } from "../door/devices.ts";
import type { Permissions } from "../home/permissions.ts";
import { MATTER_TOOLS } from "../sdk/matter-names.ts";
import {
  type RecordingEnd,
  SEE_WINDOWS,
  type ShellRequest,
  type WindowRecording,
  type WindowRect,
  type WindowReply,
  windowFailure,
} from "../sdk/windows.ts";
import { windowAnswer } from "../sdk/windows-schema.ts";
import type { Confirmations } from "./confirmations.ts";
import type { WindowDesk } from "./desks.ts";
import type { SecretRequestShown, WindowFailed } from "./window-handlers.ts";

/** Why a recording ended: its agent's stop, what else ended it first and
 * keeps its file (`RecordingEnd`), what ends it and deletes its file (the
 * switch turned off, a pairing sheet or secret request shown, its start
 * cancelled), or its encoder, which answers for itself. */
type Ending = "agent" | RecordingEnd | "off" | "pairing" | "secret" | "cancelled";

/** The one window recording across Matter: being started, recording, or
 * ended and waiting for its agent's stop to take what became of it. */
type Slot =
  | { readonly kind: "none" }
  | { readonly kind: "starting"; readonly id: string }
  | {
      readonly kind: "recording";
      readonly id: string;
      /** Its agent asked to stop it (true), or its start was cancelled (false). */
      readonly stop: Deferred.Deferred<boolean>;
      /** What its agent's stop answers, once it ended. */
      readonly outcome: Deferred.Deferred<WindowReply>;
    }
  | { readonly kind: "ended"; readonly id: string; readonly outcome: WindowReply };

const busy = (id: string) =>
  windowFailure(
    "RECORDING_BUSY",
    `Window ${id} is recording already; one window records at a time.`,
    `Stop it first with ${MATTER_TOOLS.record}.`,
  );
const notRecording = (message: string) =>
  windowFailure("NOT_RECORDING", message, `Start one with ${MATTER_TOOLS.record}.`);
const failed = (message: string) =>
  windowFailure("RECORDING_FAILED", message, "Matter's log says what happened; record again.");

/** What became of a recording, as its agent's stop answers it. */
const outcomeOf = (
  ending: Ending,
  made: Exit.Exit<WindowRecording | undefined, unknown>,
): WindowReply => {
  if (ending === "off")
    return windowFailure(
      "SCREENSHOT_DISABLED",
      "The person turned off seeing Matter's windows, so the recording ended and was deleted.",
      `Only they can turn “${SEE_WINDOWS.title}” back on, in Settings → Allowed actions.`,
    );
  if (ending === "pairing")
    return windowFailure(
      "PAIRING_LINK_SHOWN",
      "A pairing sheet opened, so the recording ended and was deleted.",
      "Record again once the person has closed it.",
    );
  if (ending === "secret")
    return windowFailure(
      "RECORDING_FAILED",
      "Matter asked the person for a secret, so the recording ended and was deleted.",
      "Record again once the person has answered.",
    );
  if (ending === "cancelled")
    return notRecording("Its start was cancelled, so the recording ended and was deleted.");
  if (Exit.isFailure(made) || !made.value) return failed("The recording couldn't be saved.");
  return {
    ok: true,
    recording: { ...made.value, ...(ending === "agent" ? {} : { ended: ending }) },
  };
};

/**
 * Recording one of Matter's windows (`matter_record`), one at a time across
 * Matter. Starting checks the allowed action, the pairing sheets and that
 * Matter is on screen, has the page bring the window to the front and mark
 * it, and has the desk record its rectangle. While it records, the page
 * follows the window, each move passed to the desk, and the first of these
 * ends it: its agent's stop, the person's Stop, the window minimized, behind
 * another's tab or closed, the desk's own bounds (time and size), which keep
 * what was captured; the switch turned off or a pairing sheet shown, which
 * delete it. Its agent's stop answers what became of it, once.
 */
export const windowRecordings = (parts: {
  readonly desk: WindowDesk["Service"];
  readonly connections: Connections["Service"];
  readonly switches: Permissions["Service"];
  readonly devices: Devices["Service"];
  readonly confirmations: Confirmations["Service"];
  /** Asks Matter's page, within the shell's time. */
  readonly ask: (request: ShellRequest) => Effect.Effect<WindowReply, WindowFailed>;
  /** Asks Matter's page, for as long as it takes to answer. */
  readonly follow: (request: ShellRequest) => Effect.Effect<WindowReply, WindowFailed>;
  /** The refusal, while windows may not be seen now. */
  readonly off: Effect.Effect<WindowReply | undefined, SecretRequestShown>;
  /** Matter is on screen, as the desktop last said. */
  readonly onScreen: () => boolean;
  /** The refusal while it isn't. */
  readonly hidden: () => WindowReply;
}) =>
  Effect.gen(function* () {
    const { desk, connections, switches, devices, confirmations, ask, follow, off } = parts;
    const own = yield* Effect.scope;
    const slot = yield* Ref.make<Slot>({ kind: "none" });

    /** The page takes the window's mark off; whether it did changes nothing. */
    const unmark = Effect.suspend(() => {
      const shown = connections.window();
      return shown
        ? Effect.asVoid(Effect.forkIn(Effect.ignore(ask({ action: "unmark" })), shown.scope))
        : Effect.void;
    });

    /** The window as the page follows it, each move given to the desk, until
     * it is seen no more or the person stops it. A page that went, or a
     * window it no longer knows, is seen no more. */
    const following = (id: string, first: WindowRect) =>
      Effect.gen(function* () {
        let last = first;
        for (;;) {
          const answer = yield* follow({ action: "area", id, rect: last });
          if (!answer.ok) return "hidden" as const;
          const area = windowAnswer("area", answer);
          if ("ended" in area) return area.ended === "stopped" ? ("person" as const) : "hidden";
          last = area.rect;
          yield* Effect.ignore(desk.recordArea(last));
        }
      }).pipe(Effect.catch(() => Effect.succeed("hidden" as const)));

    /** The switch turned off, a pairing sheet shown, or a secret request shown:
     * checked at once and at each change of any of them. */
    const endingFor = (code: string) =>
      code === "PAIRING_LINK_SHOWN"
        ? ("pairing" as const)
        : code === "SECRET_REQUEST_SHOWN"
          ? ("secret" as const)
          : ("off" as const);
    const watched = Effect.gen(function* () {
      // One check waiting covers every change told before it runs.
      const changed = yield* Queue.dropping<void>(1);
      Queue.offerUnsafe(changed, undefined);
      yield* switches.heard(() => Queue.offerUnsafe(changed, undefined));
      yield* devices.showing(() => Queue.offerUnsafe(changed, undefined));
      yield* confirmations.changes.pipe(
        Stream.runForEach(() => Effect.sync(() => void Queue.offerUnsafe(changed, undefined))),
        Effect.forkScoped,
      );
      for (;;) {
        yield* Queue.take(changed);
        const refused = yield* off.pipe(Effect.catch(() => Effect.succeed("secret" as const)));
        if (refused === "secret") return "secret" as const;
        if (refused && !refused.ok) return endingFor(refused.code);
      }
    });

    /** The recording from its start to its end: what ended it, its file
     * kept or discarded, the window unmarked, and its outcome kept for its
     * agent's stop. */
    const recording = (
      id: string,
      rect: WindowRect,
      stop: Deferred.Deferred<boolean>,
      outcome: Deferred.Deferred<WindowReply>,
    ) =>
      Effect.gen(function* () {
        const made = yield* Effect.forkScoped(desk.recorded);
        let ending: Ending = yield* Effect.raceAll([
          Effect.as(Fiber.await(made), "limit" as const),
          following(id, rect),
          watched,
          Effect.map(Deferred.await(stop), (agent) => (agent ? "agent" : "cancelled")),
        ]);
        const keeps = (now: Ending) =>
          now !== "off" && now !== "pairing" && now !== "secret" && now !== "cancelled";
        if (ending !== "limit") yield* Effect.ignore(desk.stopRecording(keeps(ending)));
        const exit = yield* Fiber.await(made);
        if (Exit.isFailure(exit)) yield* Effect.logWarning("A window recording failed", exit.cause);
        // The switch or a sheet that came as its recorder ended, after
        // another end won, still keeps no file.
        const late = keeps(ending)
          ? yield* off.pipe(Effect.catch(() => Effect.succeed("secret" as const)))
          : undefined;
        if (late === "secret") {
          ending = "secret";
          yield* Effect.ignore(desk.stopRecording(false));
        } else if (late && !late.ok) {
          ending = endingFor(late.code);
          yield* Effect.ignore(desk.stopRecording(false));
        }
        return outcomeOf(ending, exit);
      }).pipe(
        Effect.scoped,
        // However it ended, Matter quitting among it: the window unmarked
        // and its agent's stop answered.
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const reply = Exit.isSuccess(exit)
              ? exit.value
              : failed("The recording ended before it was saved.");
            yield* unmark;
            yield* Ref.update(
              slot,
              (now): Slot =>
                now.kind === "recording" && now.outcome === outcome
                  ? { kind: "ended", id, outcome: reply }
                  : now,
            );
            yield* Deferred.succeed(outcome, reply);
          }),
        ),
      );

    /** Marks the window, then has the desk record it; any refusal on the way
     * takes the mark off. */
    const starting = (id: string) =>
      Effect.gen(function* () {
        const marked = yield* ask({ action: "mark", id });
        // A page that answered late, past the shell's time, may mark it still.
        if (!marked.ok) {
          yield* unmark;
          return marked;
        }
        const { rect } = windowAnswer("mark", marked);
        const refused = yield* off;
        if (refused) {
          yield* unmark;
          return refused;
        }
        const began = yield* Effect.exit(desk.record(rect));
        if (Exit.isFailure(began)) {
          yield* unmark;
          yield* Effect.logWarning("A window recording didn't start", began.cause);
          return failed("The window's recording couldn't start.");
        }
        const stop = yield* Deferred.make<boolean>();
        const outcome = yield* Deferred.make<WindowReply>();
        yield* Ref.set(slot, { kind: "recording", id, stop, outcome });
        yield* Effect.forkIn(recording(id, rect, stop, outcome), own);
        return { ok: true as const } satisfies WindowReply;
      });

    return {
      start: Effect.fn("WindowRecordings.start")(function* (id: string) {
        const refused = yield* off;
        if (refused) return refused;
        if (!parts.onScreen()) return parts.hidden();
        // Claimed before the first wait: two starts at once get one recording.
        const holder = yield* Ref.modify(slot, (now): [Slot | undefined, Slot] =>
          now.kind === "starting" || now.kind === "recording"
            ? [now, now]
            : [undefined, { kind: "starting", id }],
        );
        if (holder?.kind === "starting" || holder?.kind === "recording") return busy(holder.id);
        // Its mark, the desk's start and the watch on what it began are one
        // step, which a cancel waits for (within the page's and the
        // recorder's own times): none of them is ever left alone.
        return yield* Effect.uninterruptible(starting(id)).pipe(
          Effect.onExit((exit) =>
            Effect.flatMap(Ref.get(slot), (now) => {
              if (now.kind === "none" || now.id !== id) return Effect.void;
              // A start that ended without recording gives the slot back.
              if (now.kind === "starting") return Ref.set(slot, { kind: "none" });
              // Cancelled meanwhile: what it began ends, its file discarded.
              return now.kind === "recording" && Exit.hasInterrupts(exit)
                ? Deferred.succeed(now.stop, false)
                : Effect.void;
            }),
          ),
        );
      }),
      stop: Effect.fn("WindowRecordings.stop")(function* (id: string) {
        const now = yield* Ref.get(slot);
        if (now.kind === "none" || now.id !== id)
          return notRecording(
            now.kind === "none"
              ? "No window is recording."
              : `Window ${id} isn't recording; window ${now.id} is.`,
          );
        if (now.kind === "starting")
          return windowFailure(
            "NOT_RECORDING",
            `Window ${id}'s recording is still starting.`,
            "Stop it once its start has answered.",
          );
        const reply =
          now.kind === "ended"
            ? now.outcome
            : yield* Effect.andThen(Deferred.succeed(now.stop, true), Deferred.await(now.outcome));
        // Taken once: the slot is free for the next.
        yield* Ref.update(
          slot,
          (after): Slot => (after.kind === "ended" && after.id === id ? { kind: "none" } : after),
        );
        return reply;
      }),
    };
  });

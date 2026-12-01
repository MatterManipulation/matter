// One take: the key's hold (or the mic's press) in a field, from marking the
// field to writing what was heard there, as one fiber whose end is the
// take's. The shell marks and writes the field when asked (`DictationDesk`).
// Every wait has its bound on the Clock; ending the take any way takes its
// card off, which stops the window's recording and its preview.
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { FieldKind } from "../contract/desk-dictation.ts";
import type { DeskGone } from "../door/desk.ts";
import { DICTATION_MAX_SECONDS, type DictationCard } from "../sdk/dictation.ts";
import { problemOf } from "../sdk/errors.ts";
import type { DictationNow, Parts } from "./dictation.ts";
import { MicrophoneRefused, NotRecorded } from "./dictation-failures.ts";
import { modelPath } from "./dictation-model.ts";

/** How long a note stays when no key takes it away. */
const NOTE_MS = 3_000;
/** How long a take's recording may take to arrive once it stopped. */
export const ARRIVE_MS = 15_000;
/** How long a frame may take to write what was heard: one that stopped
 * answering leaves the words to copy. */
export const WRITE_MS = 5_000;

/** The take under way, as the window and the keys reach it. */
export interface Take {
  readonly id: string;
  /** `copying`: it ended in a way that may have changed the field (a
   * shortcut, the window left), so what it heard is only offered to copy. */
  readonly phase: "listening" | "writing" | "copying";
  /** The key ended its listening: write it, or set it aside to copy. */
  readonly said: (how: "write" | "aside") => Effect.Effect<void>;
  /** The window's recording of it arrived. */
  readonly arrived: (pcm: Float32Array) => Effect.Effect<void>;
}

/** Ends the take, showing `card`. */
const ended = (parts: Parts, card: DictationCard) =>
  Effect.andThen(
    SubscriptionRef.update(parts.state, (now): DictationNow => ({ ...now, take: undefined })),
    parts.setCard(card, card.kind === "note" ? NOTE_MS : undefined),
  );

/** Leaves without a take: nothing listened. */
const declined = (parts: Parts, id: string, card?: DictationCard, forMs?: number) =>
  Effect.gen(function* () {
    yield* SubscriptionRef.update(
      parts.state,
      (now): DictationNow => ({ ...now, take: undefined }),
    );
    yield* parts.desk.ended(id);
    if (card) yield* parts.setCard(card, forMs);
  });

/** Whether the take may listen: the field is text, the model is here, and
 * the microphone is Matter's. Answers false having said why. */
const mayListen = (parts: Parts, id: string, kind: FieldKind) =>
  Effect.gen(function* () {
    if (kind !== "text") {
      yield* declined(
        parts,
        id,
        kind === "secret" ? { kind: "note", note: "secret-field" } : undefined,
        NOTE_MS,
      );
      return false;
    }
    if ((yield* SubscriptionRef.get(parts.state)).model.kind !== "present") {
      yield* declined(parts, id, { kind: "model" });
      // Whether this machine runs the engine is known before any download is offered.
      yield* parts.engineReady.pipe(
        Effect.catch((failure) =>
          Effect.flatMap(SubscriptionRef.get(parts.state), (now) =>
            now.card.kind === "model"
              ? parts.setCard({ kind: "failed", problem: problemOf(failure) })
              : Effect.void,
          ),
        ),
        Effect.forkIn(parts.scope),
      );
      return false;
    }
    const microphone = yield* parts.desk.microphone;
    if (microphone === "granted") return true;
    yield* declined(parts, id);
    // The system's question takes the keyboard, which would cancel the take:
    // the hold after the answer listens.
    if (microphone === "not-determined" && (yield* parts.desk.askMicrophone)) return false;
    yield* parts.setCard({ kind: "failed", problem: problemOf(new MicrophoneRefused()) });
    return false;
  });

/** Writes `text` at the caret of the field the take marked, if the page
 * still has the keyboard there; a page that never answers leaves the outcome
 * unknown: it may yet write. */
const write = (parts: Parts, id: string, text: string) =>
  parts.desk.write(id, text).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(WRITE_MS),
      orElse: () => Effect.succeed("unanswered" as const),
    }),
  );

/** A take, start to end, as the fiber it runs in. */
export const takeOf = (
  parts: Parts,
  { id, handsFree }: { readonly id: string; readonly handsFree: boolean },
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const said = yield* Deferred.make<"write" | "aside">();
    const recording = yield* Deferred.make<Float32Array>();
    const phaseOf = (phase: Take["phase"]): Take => ({
      id,
      phase,
      said: (how) => Effect.asVoid(Deferred.succeed(said, how)),
      arrived: (pcm) => Effect.asVoid(Deferred.succeed(recording, pcm)),
    });
    yield* SubscriptionRef.update(
      parts.state,
      (now): DictationNow => ({ ...now, take: phaseOf("listening") }),
    );
    const kind = yield* parts.desk.mark(id, handsFree);
    // Let go before the field answered: nothing was recorded.
    if (Deferred.isDoneUnsafe(said)) return yield* ended(parts, { kind: "none" });
    if (!(yield* mayListen(parts, id, kind))) return;
    yield* parts.setCard({ kind: "listening", take: id, handsFree });
    // The engine and its model load while the person speaks; a load that
    // fails ends the take. Its longest: past it, it writes what it has.
    const loading = yield* Effect.forkScoped(parts.engine.load(modelPath(parts.home)));
    const how = yield* Effect.raceFirst(
      Deferred.await(said).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(DICTATION_MAX_SECONDS),
          orElse: () => Effect.as(parts.desk.ended(id), "write" as const),
        }),
      ),
      Effect.andThen(Fiber.join(loading), Effect.never),
    ).pipe(
      Effect.tapError((failure) =>
        Effect.andThen(
          parts.desk.ended(id),
          ended(parts, { kind: "failed", problem: problemOf(failure) }),
        ),
      ),
      Effect.option,
    );
    if (Option.isNone(how)) return;
    const phase = how.value === "aside" ? "copying" : "writing";
    yield* SubscriptionRef.update(
      parts.state,
      (now): DictationNow => ({ ...now, take: phaseOf(phase) }),
    );
    yield* parts.setCard({ kind: "writing", take: id });
    yield* heard(parts, { id, phase, recording });
  }).pipe(
    // The desk went, as Matter quits: the take ends with nothing to show.
    Effect.catch((_gone: DeskGone) => ended(parts, { kind: "none" })),
    Effect.scoped,
    Effect.onInterrupt(() => letGo(parts)),
  );

/** A take ended from outside (a new one, Escape, Matter quitting): it is
 * the take no more, and its card goes, which stops the window recording. */
const letGo = (parts: Parts) =>
  SubscriptionRef.get(parts.state).pipe(
    Effect.flatMap((now) =>
      Effect.andThen(
        SubscriptionRef.update(parts.state, (then): DictationNow => ({ ...then, take: undefined })),
        now.card.kind === "listening" || now.card.kind === "writing"
          ? parts.setCard({ kind: "none" })
          : Effect.void,
      ),
    ),
  );

/** What was heard, once the recording came, written or offered to copy. */
const heard = (
  parts: Parts,
  take: {
    id: string;
    phase: Take["phase"];
    recording: Deferred.Deferred<Float32Array>;
  },
) =>
  Effect.gen(function* () {
    const pcm = yield* Deferred.await(take.recording).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(ARRIVE_MS),
        orElse: () => Effect.fail(new NotRecorded()),
      }),
    );
    const text = yield* parts.engine.transcribe(modelPath(parts.home), pcm);
    if (!text) return yield* ended(parts, { kind: "note", note: "heard-nothing" });
    if (take.phase === "copying")
      return yield* ended(parts, { kind: "unwritten", text, why: "interrupted" });
    const result = yield* write(parts, take.id, text);
    yield* ended(
      parts,
      result === "written" ? { kind: "none" } : { kind: "unwritten", text, why: result },
    );
  }).pipe(Effect.catch((failure) => ended(parts, { kind: "failed", problem: problemOf(failure) })));

import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { DictationEvent, KeyEffect } from "../contract/desk-dictation.ts";
import { readDictationKey, writeDictationKey } from "../home/dictation.ts";
import type { Unsaved } from "../home/file.ts";
import { HomeFiles } from "../home/home-files.ts";
import type {
  DictationCard,
  DictationKeyChoice,
  DictationModel,
  DictationState,
  RecordingFailure,
} from "../sdk/dictation.ts";
import { failureAccount, problemOf } from "../sdk/errors.ts";
import { DictationDesk } from "./dictation-desk.ts";
import { DictationEngine } from "./dictation-engine.ts";
import {
  type EngineFailure,
  EngineNotStopped,
  MicrophoneRefused,
  NoMicrophone,
} from "./dictation-failures.ts";
import {
  downloadModel,
  modelPath,
  modelPresent,
  removeModel,
  removeParts,
} from "./dictation-model.ts";
import { type Take, takeOf } from "./dictation-take.ts";

/** Dictation as it stands, and the take under way. */
export interface DictationNow {
  readonly card: DictationCard;
  readonly model: DictationModel;
  readonly key: DictationState["key"];
  readonly available: boolean;
  readonly take: Take | undefined;
}

/** What a take works with. */
export interface Parts {
  readonly home: string;
  /** The service's scope: work a take starts that outlives it. */
  readonly scope: Scope.Scope;
  readonly state: SubscriptionRef.SubscriptionRef<DictationNow>;
  readonly engine: DictationEngine["Service"];
  /** The shell's half: the key, the field and the microphone. */
  readonly desk: DictationDesk["Service"];
  /** Shows `card`, for `forMs` where it goes by itself. */
  readonly setCard: (card: DictationCard, forMs?: number) => Effect.Effect<void>;
  /** Asks the engine whether this machine runs it, kept as `available`
   * once it says it doesn't. */
  readonly engineReady: Effect.Effect<void, EngineFailure>;
}

/**
 * Dictation in Matter's window: the key held in a field records, and its
 * release writes what the engine heard at the caret. This is the server's
 * half: the takes, the card, the model and the speech; the shell's half
 * (`DictationShell`) hears the key, marks and writes the field, and tells
 * this one what the key did. The window draws `card` and records while a
 * take listens. Its scope's end, as Matter quits, ends a take, a download
 * and the engine where they are, and nothing starts again; the key's
 * setting is written in the home's lane, which quit waits for.
 */
export class Dictation extends Context.Service<
  Dictation,
  {
    readonly view: Effect.Effect<DictationState>;
    /** The view now, then each one after it. */
    readonly views: Stream.Stream<DictationState>;
    /** The samples the window recorded for `take`, which writes them if it
     * is still the take that is writing; answers once that take has ended. */
    readonly recorded: (take: string, pcm: Float32Array) => Effect.Effect<void>;
    /** The latest seconds of `take`'s recording, while it listens: the card
     * shows what the engine makes of them. One at a time; a preview never
     * writes, and its failure is the final transcription's to report. */
    readonly preview: (take: string, pcm: Float32Array) => Effect.Effect<void>;
    /** The window couldn't record `take`. */
    readonly recordingFailed: (take: string, why: RecordingFailure) => Effect.Effect<void>;
    /** The card's Not now and ×: it goes, and nothing else changes. */
    readonly dismiss: Effect.Effect<void>;
    readonly setKey: (choice: DictationKeyChoice) => Effect.Effect<void, Unsaved>;
    /** Downloads the speech model, once the engine says this machine runs it. */
    readonly downloadModel: Effect.Effect<void, EngineFailure>;
    readonly cancelDownload: Effect.Effect<void>;
    /** Removes the model, after the engine that holds it open has ended. It
     * reads as absent at once, so no hold meanwhile loads it. */
    readonly removeModel: Effect.Effect<void, EngineNotStopped>;
  }
>()("@matter/Dictation") {
  static readonly layer = (home: string) => Layer.effect(Dictation, make(home));
}

const viewOf = ({ card, model, key, available }: DictationNow): DictationState => ({
  card,
  model,
  key,
  available,
});

/** The key as the shell hears it: a setting that couldn't be read is off. */
export const keyChoiceOf = (key: DictationNow["key"]) => ("choice" in key ? key.choice : "off");

/** A key or a dismissal takes away what the card says, never a take's own
 * nor, for a key, what wasn't written or a download's card. */
const clearable = (now: DictationNow, dismissed: boolean) => {
  const { card } = now;
  if (card.kind === "listening" || card.kind === "writing" || card.kind === "none") return false;
  // Words that weren't written, and what stopped dictation, stay until closed.
  if (!dismissed && (card.kind === "unwritten" || card.kind === "failed")) return false;
  // A download stays on its card until it ends, unless dismissed.
  return dismissed || card.kind !== "model" || now.model.kind !== "downloading";
};

const opening = (home: string) =>
  Effect.gen(function* () {
    const key: DictationNow["key"] = yield* readDictationKey.pipe(
      Effect.map((choice) => ({ choice })),
      Effect.catch((failure) =>
        Effect.as(Effect.log(`Dictation's setting couldn't be read: ${failureAccount(failure)}`), {
          problem: problemOf(failure),
        }),
      ),
    );
    // What a download cut short by a crash left goes before anything downloads.
    yield* removeParts(home);
    // A model Matter can't look at says so in Settings; Matter opens all the same.
    const model: DictationModel = yield* modelPresent(home).pipe(
      Effect.map((present): DictationModel => ({ kind: present ? "present" : "absent" })),
      Effect.catch((failure) =>
        Effect.succeed<DictationModel>({ kind: "failed", problem: problemOf(failure) }),
      ),
    );
    return { key, model };
  });

const make = Effect.fn("Dictation.make")(function* (
  home: string,
): Effect.fn.Return<
  Dictation["Service"],
  never,
  DictationEngine | DictationDesk | HomeFiles | Scope.Scope
> {
  const engine = yield* DictationEngine;
  const desk = yield* DictationDesk;
  const files = yield* HomeFiles;
  const opened = yield* opening(home);
  const state = yield* SubscriptionRef.make<DictationNow>({
    card: { kind: "none" },
    model: opened.model,
    key: opened.key,
    available: true,
    take: undefined,
  });
  const notes = yield* FiberHandle.make<void, never>();
  const takes = yield* FiberHandle.make<void, never>();
  const downloads = yield* FiberHandle.make<void, EngineFailure>();
  const previewing = yield* Semaphore.make(1);

  const setCard: Parts["setCard"] = (card, forMs) =>
    Effect.andThen(
      SubscriptionRef.update(state, (now): DictationNow => ({ ...now, card })),
      forMs === undefined
        ? FiberHandle.clear(notes)
        : FiberHandle.run(notes, Effect.andThen(Effect.sleep(forMs), setCard({ kind: "none" }))),
    ).pipe(Effect.asVoid);

  const parts: Parts = {
    home,
    scope: yield* Effect.scope,
    state,
    engine,
    desk,
    setCard,
    engineReady: engine.ready.pipe(
      Effect.tapError((failure) =>
        failure._tag === "DICTATION_UNAVAILABLE"
          ? SubscriptionRef.update(state, (now): DictationNow => ({ ...now, available: false }))
          : Effect.void,
      ),
    ),
  };

  /** Ends the take under way, if any, its card going with it (`takeOf`). */
  const cancelTake = FiberHandle.clear(takes);

  const start = (handsFree: boolean) =>
    Effect.gen(function* () {
      const id = randomUUID();
      const now = yield* SubscriptionRef.get(state);
      // What a take is writing is the person's words: a hold meanwhile waits for it.
      if (now.take && now.take.phase !== "listening") return yield* Effect.ignore(desk.ended(id));
      yield* cancelTake;
      yield* FiberHandle.run(takes, takeOf(parts, { id, handsFree }), {
        startImmediately: true,
      });
    });

  /** The message box's mic: listens hands-free in the focused field, or,
   * while a take listens, writes it. */
  const toggled = Effect.gen(function* () {
    const now = yield* SubscriptionRef.get(state);
    if (now.take && now.take.phase !== "listening") return;
    // Off is all of dictation: the mic as well as the key.
    if (keyChoiceOf(now.key) === "off") return;
    if (now.take) {
      yield* Effect.ignore(desk.ended(now.take.id));
      return yield* onKey("write");
    }
    yield* start(true);
  });

  function onKey(effect: KeyEffect): Effect.Effect<void> {
    if (effect === "start-held" || effect === "start-hands-free")
      return start(effect === "start-hands-free");
    return Effect.gen(function* () {
      const { take } = yield* SubscriptionRef.get(state);
      if (take?.phase !== "listening") return;
      if (effect === "cancel") return yield* cancelTake;
      yield* take.said(effect === "aside" ? "aside" : "write");
    });
  }

  function onEvent(event: DictationEvent): Effect.Effect<void> {
    if (event === "other-key") return clearCard(false);
    if (event === "toggled") return toggled;
    return onKey(event);
  }

  /** The take named `id`, while it is the one under way. */
  const takeNamed = (id: string) =>
    Effect.map(SubscriptionRef.get(state), ({ take }) => (take?.id === id ? take : undefined));

  const cancelDownload = Effect.andThen(
    FiberHandle.clear(downloads),
    SubscriptionRef.update(
      state,
      (now): DictationNow =>
        now.model.kind === "downloading" ? { ...now, model: { kind: "absent" } } : now,
    ),
  );

  function clearCard(dismissed: boolean) {
    return Effect.flatMap(SubscriptionRef.get(state), (now) =>
      clearable(now, dismissed) ? setCard({ kind: "none" }) : Effect.void,
    );
  }

  /** The model's download, after the engine says this machine runs it. What
   * is on disk decides at its end, even for a cancel as the file was put in place. */
  const downloading: Effect.Effect<void, EngineFailure> = Effect.gen(function* () {
    yield* parts.engineReady.pipe(
      Effect.tapError((failure) =>
        Effect.gen(function* () {
          const now = yield* SubscriptionRef.get(state);
          yield* SubscriptionRef.update(
            state,
            (then): DictationNow => ({ ...then, model: { kind: "absent" } }),
          );
          if (now.card.kind === "model")
            yield* setCard({ kind: "failed", problem: problemOf(failure) });
        }),
      ),
    );
    const failed = yield* downloadModel(modelPath(home), (received) =>
      SubscriptionRef.update(
        state,
        (now): DictationNow => ({ ...now, model: { kind: "downloading", received } }),
      ),
    ).pipe(
      Effect.as(false),
      Effect.catch((failure) =>
        Effect.as(
          Effect.andThen(
            SubscriptionRef.update(
              state,
              (now): DictationNow => ({
                ...now,
                model: { kind: "failed", problem: problemOf(failure) },
              }),
            ),
            Effect.log(`The speech model's download failed: ${failureAccount(failure)}`),
          ),
          true,
        ),
      ),
    );
    if (failed) return;
    const present = yield* Effect.orElseSucceed(modelPresent(home), () => false);
    yield* SubscriptionRef.update(
      state,
      (now): DictationNow => ({
        ...now,
        model: { kind: present ? "present" : "absent" },
      }),
    );
  });

  // What the shell heard, in the order it heard it, for as long as dictation runs.
  yield* desk.events.pipe(Stream.runForEach(onEvent), Effect.forkScoped);

  return {
    view: Effect.map(SubscriptionRef.get(state), viewOf),
    views: SubscriptionRef.changes(state).pipe(
      Stream.map(viewOf),
      Stream.changesWith(
        (a, b) =>
          a.card === b.card &&
          a.model === b.model &&
          a.key === b.key &&
          a.available === b.available,
      ),
    ),
    recorded: (id, pcm) =>
      Effect.gen(function* () {
        const take = yield* takeNamed(id);
        if (!take || take.phase === "listening") return;
        yield* take.arrived(pcm);
        const running = yield* FiberHandle.get(takes);
        if (Option.isSome(running)) yield* Fiber.await(running.value);
      }),
    preview: (id, pcm) =>
      previewing
        .withPermitsIfAvailable(1)(
          Effect.gen(function* () {
            const take = yield* takeNamed(id);
            if (take?.phase !== "listening") return;
            const heard = yield* Effect.option(engine.transcribe(modelPath(home), pcm));
            const now = yield* SubscriptionRef.get(state);
            const { card } = now;
            if (Option.isNone(heard) || now.take?.id !== id || now.take?.phase !== "listening")
              return;
            if (card.kind !== "listening" || card.take !== id) return;
            yield* setCard({ ...card, heard: heard.value });
          }),
        )
        .pipe(Effect.asVoid),
    recordingFailed: (id, why) =>
      Effect.gen(function* () {
        if (!(yield* takeNamed(id))) return;
        yield* Effect.ignore(desk.ended(id));
        yield* FiberHandle.clear(takes);
        yield* SubscriptionRef.update(state, (now): DictationNow => ({ ...now, take: undefined }));
        yield* setCard({
          kind: "failed",
          problem: problemOf(
            why === "denied"
              ? new MicrophoneRefused()
              : new NoMicrophone({ device: why === "no-device" ? "missing" : "unopened" }),
          ),
        });
      }),
    dismiss: clearCard(true),
    setKey: (choice) =>
      Effect.gen(function* () {
        yield* writeDictationKey(choice).pipe(Effect.provideService(HomeFiles, files));
        yield* SubscriptionRef.update(state, (now): DictationNow => ({ ...now, key: { choice } }));
        // Held on both sides: with no desk, the next one has it at connect.
        yield* Effect.ignore(desk.keyChoice(choice));
      }),
    downloadModel: Effect.gen(function* () {
      const now = yield* SubscriptionRef.get(state);
      if (now.model.kind === "present" || now.model.kind === "downloading") return;
      // Marked at once: a second Download, from the card or Settings, finds it.
      yield* SubscriptionRef.update(
        state,
        (then): DictationNow => ({
          ...then,
          model: { kind: "downloading", received: 0 },
        }),
      );
      const fiber = yield* FiberHandle.run(downloads, downloading);
      const exit = yield* Fiber.await(fiber);
      if (Exit.isFailure(exit) && !Exit.hasInterrupts(exit)) return yield* exit;
    }),
    cancelDownload,
    removeModel: Effect.gen(function* () {
      yield* cancelDownload;
      yield* cancelTake;
      yield* SubscriptionRef.update(
        state,
        (now): DictationNow => ({
          ...now,
          model: { kind: "absent" },
          card: now.card.kind === "model" ? { kind: "none" } : now.card,
        }),
      );
      // An engine whose end couldn't be verified may hold the model open: it stays.
      yield* engine.stop
        .pipe(
          Effect.mapError((failure) => new EngineNotStopped({ report: failureAccount(failure) })),
          Effect.andThen(removeModel(home)),
        )
        .pipe(
          Effect.onError(() =>
            Effect.flatMap(
              Effect.orElseSucceed(modelPresent(home), () => false),
              (present) =>
                SubscriptionRef.update(
                  state,
                  (now): DictationNow => ({
                    ...now,
                    model: { kind: present ? "present" : "absent" },
                  }),
                ),
            ),
          ),
        );
    }),
  };
});

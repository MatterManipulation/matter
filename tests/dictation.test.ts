import { mkdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { Input, WebContents, WebFrameMain } from "electron";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { StopFailed } from "../src/owned-process.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { DictationCard } from "../src/sdk/dictation.ts";
import { Dictation, keyChoiceOf } from "../src/server/dictation.ts";
import { DictationDesk } from "../src/server/dictation-desk.ts";
import { DictationEngine } from "../src/server/dictation-engine.ts";
import { DictationUnavailable } from "../src/server/dictation-failures.ts";
import { MODEL, modelPath } from "../src/server/dictation-model.ts";
import { ARRIVE_MS, WRITE_MS } from "../src/server/dictation-take.ts";
import { HOLD_MS } from "../src/shell/dictation-keys.ts";
import { DictationShell } from "../src/shell/dictation-shell.ts";
import { dictationHalves } from "./desk-link-fake.ts";
import { tempFolder } from "./temp-folder.ts";

/** A frame whose field answers as `field` says, keeping each text written
 * into it; `asked` settles once a write was asked of it. */
function frameOf(field: {
  kind: "text" | "secret" | "none";
  answer?: Promise<void>;
  /** The write never answers: a frame that stopped. */
  stuck?: boolean;
}) {
  const written: string[] = [];
  let writeAsked = () => {};
  const asked = new Promise<void>((done) => {
    writeAsked = done;
  });
  const frame = {
    processId: 1,
    routingId: 2,
    detached: false,
    async executeJavaScript(code: string) {
      if (code.startsWith("(function markField")) {
        await field.answer;
        return field.kind;
      }
      writeAsked();
      if (field.stuck) return new Promise(() => {});
      // The second argument is the text, as JSON.
      written.push(JSON.parse(code.slice(code.indexOf('", "') + 3, -1)) as string);
      return "written";
    },
  };
  return { frame: frame as unknown as WebFrameMain, written, asked };
}

const model = (home: string) =>
  Effect.promise(async () => {
    await mkdir(join(home, "dictation"));
    await writeFile(modelPath(home), "");
    await truncate(modelPath(home), MODEL.bytes);
  });

/** Dictation's two halves over `home`, with a speech engine that hears
 * `heard`, for a scope the test closes as Matter quitting would. */
const openedOn = (
  home: string,
  field: () => WebContents | undefined,
  heard = "fix the login test",
  ready: Effect.Effect<void, DictationUnavailable> = Effect.void,
  stop: Effect.Effect<void, StopFailed> = Effect.void,
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const context = yield* Layer.build(
      Dictation.layer(home).pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(DictationEngine, {
              ready,
              load: () => Effect.void,
              transcribe: () => Effect.succeed(heard),
              stop,
            }),
            dictationHalves(
              {
                microphone: {
                  status: Effect.succeed("granted" as const),
                  ask: Effect.succeed(true),
                  settings: Effect.void,
                },
                mac: true,
              },
              field,
            ),
            HomeFiles.layer.pipe(Layer.provide(Home.layerTest(home))),
          ),
        ),
      ),
    ).pipe(Scope.provide(scope));
    // The desk's snapshot: the key, as saved.
    const { key } = yield* Context.get(context, Dictation).view;
    yield* Context.get(context, DictationShell).desk.keyChoice(keyChoiceOf(key));
    return {
      dictating: Context.get(context, Dictation),
      shell: Context.get(context, DictationShell),
      /** The message box's mic, pressed in Matter's window. */
      toggle: Context.get(context, DictationDesk).toggle,
      quit: Scope.close(scope, Exit.void),
    };
  });

const dictation = (field: Parameters<typeof frameOf>[0], heard?: string) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("dictation"));
    yield* model(home);
    const { frame, written, asked } = frameOf(field);
    const contents = { focusedFrame: frame as WebFrameMain | null, isDestroyed: () => false };
    const { dictating, shell, toggle, quit } = yield* openedOn(
      home,
      () => contents as unknown as WebContents,
      heard,
    );
    const key = (type: "keyDown" | "keyUp", which = "Alt", meta = false) =>
      shell.key(
        contents as unknown as WebContents,
        {
          type,
          key: which,
          code: which === "Alt" ? "AltLeft" : which,
          isAutoRepeat: false,
          shift: false,
          control: false,
          meta,
          alt: which === "Alt",
        } as Input,
      );
    const card = Effect.map(dictating.view, (view) => view.card);
    /** The card once `done` holds of it. */
    const until = (done: (card: DictationCard) => boolean) =>
      dictating.views.pipe(
        Stream.map((view) => view.card),
        Stream.filter(done),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    const listening = Effect.map(
      until((shown) => shown.kind === "listening"),
      (shown) => (shown.kind === "listening" ? shown.take : ""),
    );
    const writing = until((shown) => shown.kind === "writing");
    /** Holds the key past its hold, and answers the take that listens. */
    const hold = Effect.gen(function* () {
      key("keyDown");
      yield* TestClock.adjust(HOLD_MS);
      return yield* listening;
    });
    const pcm = new Float32Array(16);
    return {
      dictating,
      shell,
      toggle,
      key,
      card,
      until,
      listening,
      writing,
      hold,
      pcm,
      written,
      asked,
      contents,
      quit,
      home,
    };
  });

it.effect("a hold in a field listens, and its release writes what was heard there", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const take = yield* test.hold;
    expect(yield* test.card).toMatchObject({ kind: "listening", handsFree: false });
    // On a Mac the page hears Option's release: there's no menu bar it opens.
    expect(test.key("keyUp")).toBe(false);
    expect(yield* test.writing).toEqual({ kind: "writing", take });
    yield* test.dictating.recorded(take, test.pcm);
    expect(test.written).toEqual(["fix the login test"]);
    expect(yield* test.card).toEqual({ kind: "none" });
  }),
);

it.effect("a recording for another take writes nothing", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const take = yield* test.hold;
    test.key("keyUp");
    yield* test.writing;
    yield* test.dictating.recorded("00000000-0000-4000-8000-000000000000", test.pcm);
    expect(test.written).toEqual([]);
    yield* test.dictating.recorded(take, test.pcm);
    expect(test.written).toEqual(["fix the login test"]);
  }),
);

it.effect("a hold while a take writes leaves that take to write", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const first = yield* test.hold;
    test.key("keyUp");
    yield* test.writing;
    test.key("keyDown");
    yield* TestClock.adjust(HOLD_MS);
    expect(yield* test.card).toEqual({ kind: "writing", take: first });
    yield* test.dictating.recorded(first, test.pcm);
    expect(test.written).toEqual(["fix the login test"]);
  }),
);

it.effect("let go before the field answered, nothing listens", () =>
  Effect.gen(function* () {
    let answer = () => {};
    const test = yield* dictation({
      kind: "text",
      answer: new Promise<void>((resolve) => {
        answer = resolve;
      }),
    });
    test.key("keyDown");
    yield* TestClock.adjust(HOLD_MS);
    test.key("keyUp");
    answer();
    yield* test.until((shown) => shown.kind === "none");
    expect(yield* Effect.map(test.dictating.view, (view) => view.card)).toEqual({ kind: "none" });
  }),
);

it.effect("text for a field that lost the keyboard stays on the card, past other keys", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const take = yield* test.hold;
    test.key("keyUp");
    yield* test.writing;
    test.contents.focusedFrame = null;
    yield* test.dictating.recorded(take, test.pcm);
    expect(yield* test.card).toEqual({
      kind: "unwritten",
      text: "fix the login test",
      why: "moved",
    });
    test.key("keyDown", "Tab");
    expect(yield* test.card).toMatchObject({ kind: "unwritten" });
    yield* test.dictating.dismiss;
    expect(yield* test.card).toEqual({ kind: "none" });
  }),
);

it.effect("a password field says dictation doesn't write there, and nothing listens", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "secret" });
    test.key("keyDown");
    yield* TestClock.adjust(HOLD_MS);
    expect(yield* test.until((shown) => shown.kind === "note")).toEqual({
      kind: "note",
      note: "secret-field",
    });
  }),
);

it.effect("nothing heard writes nothing and says so", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" }, "");
    const take = yield* test.hold;
    test.key("keyUp");
    yield* test.writing;
    yield* test.dictating.recorded(take, test.pcm);
    expect(test.written).toEqual([]);
    expect(yield* test.card).toEqual({ kind: "note", note: "heard-nothing" });
  }),
);

it.effect("once Matter quits, a hold armed before never listens", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    test.key("keyDown");
    yield* test.quit;
    yield* TestClock.adjust(HOLD_MS);
    expect(yield* test.card).toEqual({ kind: "none" });
  }),
);

it.effect("a stray key ends a take and writes what was heard; Escape throws it away", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const first = yield* test.hold;
    test.key("keyDown", "a");
    expect(yield* test.writing).toEqual({ kind: "writing", take: first });
    yield* test.dictating.recorded(first, test.pcm);
    expect(test.written).toEqual(["fix the login test"]);
    test.key("keyUp");
    yield* test.hold;
    expect(test.key("keyDown", "Escape")).toBe(true);
    expect(yield* test.until((shown) => shown.kind === "none")).toEqual({ kind: "none" });
  }),
);

it.effect(
  "leaving Matter ends a take, and what was heard is only offered to copy, even back in the field",
  () =>
    Effect.gen(function* () {
      const test = yield* dictation({ kind: "text" });
      const take = yield* test.hold;
      test.shell.blur();
      yield* test.writing;
      // Back in the same field before the words arrive.
      yield* test.dictating.recorded(take, test.pcm);
      expect(test.written).toEqual([]);
      expect(yield* test.card).toEqual({
        kind: "unwritten",
        text: "fix the login test",
        why: "interrupted",
      });
    }),
);

it.effect(
  "a shortcut that ends a take only offers what was heard, which the field may no longer hold",
  () =>
    Effect.gen(function* () {
      const test = yield* dictation({ kind: "text" });
      const take = yield* test.hold;
      // ⌘A, which selects the field's text the words would replace.
      test.key("keyDown", "a", true);
      yield* test.writing;
      yield* test.dictating.recorded(take, test.pcm);
      expect(test.written).toEqual([]);
      expect(yield* test.card).toEqual({
        kind: "unwritten",
        text: "fix the login test",
        why: "interrupted",
      });
    }),
);

it.effect("the message box's mic listens hands-free, and pressed again, or Option, writes", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    yield* test.toggle;
    const first = yield* test.listening;
    expect(yield* test.card).toMatchObject({ kind: "listening", handsFree: true });
    yield* test.toggle;
    expect(yield* test.writing).toEqual({ kind: "writing", take: first });
    yield* test.dictating.recorded(first, test.pcm);
    yield* test.toggle;
    const second = yield* test.listening;
    test.key("keyDown");
    expect(yield* test.writing).toEqual({ kind: "writing", take: second });
    yield* test.dictating.recorded(second, test.pcm);
    expect(test.written).toEqual(["fix the login test", "fix the login test"]);
  }),
);

it.effect("with dictation off, the mic starts nothing", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    yield* test.dictating.setKey("off");
    yield* test.toggle;
    expect(yield* test.card).toEqual({ kind: "none" });
  }),
);

it.effect("a frame that stops answering leaves what was heard to copy, its outcome unknown", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text", stuck: true });
    const take = yield* test.hold;
    test.key("keyUp");
    yield* test.writing;
    const writing = yield* Effect.forkScoped(test.dictating.recorded(take, test.pcm));
    yield* Effect.promise(() => test.asked);
    yield* TestClock.adjust(WRITE_MS);
    yield* Fiber.join(writing);
    // It may yet write: the card doesn't claim the field refused.
    expect(yield* test.card).toEqual({
      kind: "unwritten",
      text: "fix the login test",
      why: "unanswered",
    });
  }),
);

it.effect(
  "a take whose recording never arrives ends at 15 s, the card and the microphone with it",
  () =>
    Effect.gen(function* () {
      const test = yield* dictation({ kind: "text" });
      yield* test.hold;
      test.key("keyUp");
      yield* test.writing;
      yield* TestClock.adjust(ARRIVE_MS - 1);
      expect((yield* test.card).kind).toBe("writing");
      yield* TestClock.adjust(1);
      expect(yield* test.until((shown) => shown.kind === "failed")).toMatchObject({
        kind: "failed",
        problem: { code: "DICTATION_NOT_RECORDED" },
      });
    }),
);

it.effect("a take ended by Matter quitting, listening or writing, takes its card off", () =>
  Effect.gen(function* () {
    const listening = yield* dictation({ kind: "text" });
    yield* listening.hold;
    yield* listening.quit;
    expect(yield* listening.card).toEqual({ kind: "none" });

    const writing = yield* dictation({ kind: "text" });
    yield* writing.hold;
    writing.key("keyUp");
    yield* writing.writing;
    yield* writing.quit;
    expect(yield* writing.card).toEqual({ kind: "none" });
  }),
);

// Windows reads a path under a file as missing, which is an absent model there.
it.effect.skipIf(process.platform === "win32")(
  "a model Matter can't look at is a failure Settings shows, and Matter opens",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("dictation"));
      // A file where the model's folder goes.
      yield* Effect.promise(() => writeFile(join(home, "dictation"), ""));
      const { dictating } = yield* openedOn(home, () => undefined);
      expect((yield* dictating.view).model).toMatchObject({
        kind: "failed",
        problem: { code: "DICTATION_MODEL_UNREADABLE" },
      });
    }),
);

it.effect("while a take listens, the card shows the words so far, and a preview never writes", () =>
  Effect.gen(function* () {
    const test = yield* dictation({ kind: "text" });
    const take = yield* test.hold;
    yield* test.dictating.preview(take, test.pcm);
    expect(yield* test.card).toMatchObject({
      kind: "listening",
      take,
      heard: "fix the login test",
    });
    expect(test.written).toEqual([]);
    // Once the take writes, a late preview changes nothing.
    test.key("keyUp");
    yield* test.writing;
    yield* test.dictating.preview(take, test.pcm);
    expect(yield* test.card).toEqual({ kind: "writing", take });
  }),
);

it.effect(
  "a download on a computer dictation doesn't run on refuses, and the model stays absent",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("dictation"));
      const { dictating } = yield* openedOn(
        home,
        () => undefined,
        "",
        Effect.fail(new DictationUnavailable()),
      );
      const failure = yield* Effect.flip(dictating.downloadModel);
      expect(failure).toMatchObject({ code: "DICTATION_UNAVAILABLE" });
      expect(yield* dictating.view).toMatchObject({ model: { kind: "absent" }, available: false });
    }),
);

it.effect(
  "a model the engine still holds, whose end couldn't be verified, stays, and says the engine couldn't be stopped",
  () =>
    Effect.gen(function* () {
      const home = yield* Effect.promise(() => tempFolder("dictation"));
      yield* model(home);
      const stuck = matterFailureOf({
        code: "PROCESS_STOP_FAILED",
        message: "Matter couldn't confirm the process ended",
        agentGuidance: "Restart Matter. Engine 421 may hold /data/speech.bin.",
      });
      const { dictating } = yield* openedOn(
        home,
        () => undefined,
        "",
        Effect.void,
        Effect.fail(stuck),
      );
      expect(yield* Effect.flip(dictating.removeModel)).toMatchObject({
        code: "DICTATION_ENGINE_NOT_STOPPED",
        detail: { report: expect.stringContaining("Engine 421 may hold /data/speech.bin.") },
      });
      expect((yield* dictating.view).model).toEqual({ kind: "present" });
    }),
);

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";
import type {
  CallFailure,
  EngineEvent,
  InputPart,
  Speaker,
  SteerOutcome,
  ToolReport,
  TurnEnd,
} from "../src/agent/drivers/engine.ts";
import type { EngineId } from "../src/agent/engines.ts";
import { type TurnSink, waitingNow } from "../src/agent/turns/state.ts";
import { idle, makeTurns, type TurnPort, type Turns } from "../src/agent/turns.ts";
import type { Entry } from "../src/home/transcript.ts";
import { SEND_NOW_MAX } from "../src/sdk/agent-controls.ts";
import type { ToolCard } from "../src/sdk/cards.ts";
import { isCodedFailure } from "../src/sdk/coded-error.ts";
import type { ToolImage } from "../src/sdk/images.ts";
import { withoutTime } from "./sent-time.ts";

/** A conversation as the sink saw it: the latest of each entry, in order, and what was written.
 * `hold()` makes durable writes wait until `release()`, as a slow disk would. */
export function conversation(options: { failWrites?: boolean } = {}) {
  const entries = new Map<string, Entry>();
  const written: Entry[] = [];
  /** What went to Matter's log. */
  const logs: string[] = [];
  /** What the view heard of a turn running, in order. */
  const running: boolean[] = [];
  /** What the view heard waits in the running turn for Send now, in order. */
  const sendNow: string[][] = [];
  /** The turns the plan's usage limit ended, as their owner heard them. */
  const limited: string[] = [];
  /** What was written and heard of running, in the order it came. */
  const heard: (Entry | boolean)[] = [];
  /** The last place handed out in the queue. */
  let places = 0;
  /** How many pictures were kept. */
  let kept = 0;

  const of = <Kind extends Entry["kind"]>(kind: Kind) =>
    [...entries.values()].filter(
      (entry): entry is Extract<Entry, { kind: Kind }> => entry.kind === kind,
    );

  let held: Promise<void> | undefined;
  let release = () => {};
  const sink: TurnSink = {
    record: (entry, durable) =>
      Effect.gen(function* () {
        const waiting = held;
        if (durable && waiting) yield* Effect.promise(() => waiting);
        if (durable && options.failWrites) return false;
        entries.set(entry.id, entry);
        if (durable) written.push(entry);
        if (durable) heard.push(entry);
        return true;
      }),
    recorded: (id) => Effect.sync(() => entries.get(id)),
    lastEnded: () => Effect.sync(() => of("turn").at(-1)),
    place: () =>
      Effect.sync(() => {
        places += 1;
        return { position: [places] };
      }),
    openPlans: () => Effect.sync(() => of("proposal").filter((entry) => entry.state === "open")),
    // What the view reads of the turn's standing, heard as it changes.
    moved: (now) =>
      Effect.sync(() => {
        const value = now.turn._tag !== "None";
        if (value !== running.at(-1)) {
          running.push(value);
          heard.push(value);
        }
        const ids = waitingNow(now, SEND_NOW_MAX);
        if (ids.join("\0") !== (sendNow.at(-1) ?? []).join("\0")) sendNow.push(ids);
      }),
    // Each picture kept but one the disk can't take, named for its place
    // among those the session kept.
    keepImages: (images) =>
      Effect.promise(async () =>
        images.flatMap((image): ToolImage[] => {
          if ("base64" in image && image.base64 === "unwritable") return [];
          kept += 1;
          return [{ id: String(kept).padStart(64, "0"), type: "image/png" }];
        }),
      ),
    log: (text) => void logs.push(text),
    // Heard once its end is written.
    limited: (turn) =>
      Effect.sync(() => {
        if (entries.get(turn)?.kind === "turn") limited.push(turn);
      }),
    checkpoint: (at) => Effect.succeed({ engine: "claude", session: "s1", at }),
    front: () => Effect.succeed({ position: [0] }),
    settled: () => Effect.void,
    personSteered: () => Effect.void,
  };
  return {
    entries,
    written,
    logs,
    running,
    sendNow,
    limited,
    heard,
    hold() {
      held = new Promise((resolve) => {
        release = () => {
          held = undefined;
          resolve();
        };
      });
    },
    release: () => release(),
    sink,
    of,
  };
}

/** Where a message waits in the queue it starts from. */
export const place = { position: [1] };
/** The turn a message went as or into. */
export const turnOf = (entry: Entry | undefined) =>
  (entry?.kind === "user" || entry?.kind === "matter") && "turn" in entry.delivery
    ? entry.delivery.turn
    : undefined;

const textOf = (input: InputPart[]) =>
  withoutTime(input.map((part) => (part.kind === "text" ? part.text : "")).join(""));

/** The Turns a test drives, and the order its calls and its engine's
 * reports run in, as `EngineSession` keeps them. */
export let testScope: Scope.Scope;
let driven:
  | { turns: Turns; lane: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E> }
  | undefined;
const reports: Fiber.Fiber<void, unknown>[] = [];
export const test = (name: string, body: () => Effect.Effect<unknown, unknown>) =>
  it.effect(name, () =>
    Effect.gen(function* () {
      testScope = yield* Effect.scope;
      driven = undefined;
      reports.length = 0;
      yield* body();
    }),
  );

export function turnsOf(sink: TurnSink, session: string, engine: EngineId): Turns {
  const semaphore = Semaphore.makeUnsafe(1);
  const lane = <A, E>(work: Effect.Effect<A, E>) => semaphore.withPermit(work);
  const turns = makeTurns(
    sink,
    Ref.makeUnsafe(idle),
    Effect.succeed(session),
    engine,
    testScope,
    lane,
  );
  driven = { turns, lane };
  return new Proxy(turns, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "planOf" || key === "underRunningSubagent") return value.bind(target);
      if (key === "stop")
        return () =>
          Effect.gen(function* () {
            yield* target.stop();
            yield* lane(target.stopped());
          });
      return (...args: unknown[]) =>
        lane(
          Effect.gen(function* (): Effect.fn.Return<unknown, unknown> {
            return yield* value.apply(
              target,
              key === "update" ? [yield* running(args[0]), args[1]] : args,
            );
          }),
        );
    },
  });
}

/** `event`, its turn `"running"` naming the turn the driven Turns runs now. */
const running = Effect.fn(function* (event: unknown) {
  const now = driven ? yield* driven.turns.turn : undefined;
  return typeof event === "object" && event !== null && "turn" in event && event.turn === "running"
    ? { ...event, turn: now ?? null }
    : event;
});

/** A session whose answers the test gives. It takes each prompt in at once,
 * starting its turn, unless it `holds` them: then the test starts one
 * (`start`), or the engine refuses it (`fail`). `answer` ends the turn. */
export function connection({
  steer,
  attach,
  holds,
}: {
  steer?: (text: string, held: () => void) => Promise<SteerOutcome>;
  attach?: (
    attachments: readonly import("../src/sdk/attachments.ts").Attachment[],
  ) => Promise<InputPart[]>;
  holds?: true;
} = {}) {
  const speakers: Speaker[] = [];
  const prompts: {
    text: string;
    turn: string;
    start(): void;
    answer(end: TurnEnd): void;
    fail(error: CallFailure): void;
  }[] = [];
  const state = {
    cancelled: 0,
    killed: undefined as string | undefined,
    ended: false,
  };
  /** What the engine reports reaches the Turns driven now, in their order. */
  const report = (event: EngineEvent) => {
    const to = driven;
    if (to)
      reports.push(
        Effect.runSync(
          to
            .lane(to.turns.update(event, port))
            .pipe(Effect.forkIn(testScope, { startImmediately: true })),
        ),
      );
  };
  const port: TurnPort = {
    scope: testScope,
    prompt: (input, turn, _command, speaker) =>
      Effect.callback<void, CallFailure>((resume) => {
        speakers.push(speaker);
        let started = false;
        const start = () => {
          if (started) return;
          started = true;
          report({ kind: "turn-started", turn });
          resume(Effect.void);
        };
        prompts.push({
          text: textOf(input),
          turn,
          start,
          answer: (end) => {
            start();
            report({ kind: "turn-ended", turn, end });
          },
          fail: (error) => resume(Effect.fail(error)),
        });
        if (!holds) start();
      }),
    cancel: Effect.sync(() => {
      state.cancelled++;
    }),
    // Without one, as an engine with no turn to take a message into answers.
    steer: (input: InputPart[], _id: string, speaker: Speaker, held: Effect.Effect<void>) =>
      steer
        ? Effect.promise(async () => {
            speakers.push(speaker);
            return steer(textOf(input), () => {
              reports.push(
                Effect.runSync(held.pipe(Effect.forkIn(testScope, { startImmediately: true }))),
              );
            });
          })
        : Effect.succeed({ kind: "not-taken" as const }),
    // As the session's own: what Matter's kept copies answer, coded when one can't be read.
    attach: (items) =>
      Effect.tryPromise({
        try: () => (attach ? attach(items) : Promise.resolve([])),
        catch: (error) => {
          if (isCodedFailure(error)) return error;
          throw error;
        },
      }),
    kill: (reason: string) =>
      Effect.sync(() => {
        state.killed = reason;
        state.ended = true;
      }),
    get ended() {
      return state.ended;
    },
  };
  return { port, prompts, speakers, state };
}

/** Engine reports are acknowledged in the same lane as commands before assertions. */
export const acknowledged = () =>
  Effect.gen(function* () {
    yield* TestClock.adjust(0);
    for (const fiber of reports.splice(0)) yield* Fiber.join(fiber);
    if (driven) yield* driven.lane(Effect.void);
  });
/** The running turn's words (`"running"`, which the harness names); `turn:
 * null` is the engine's own work. */
export const text = (
  delta: string,
  message = "m",
  turn: string | null = "running",
): EngineEvent => ({
  kind: "text",
  turn,
  message,
  delta,
});
export const tool = (
  call: string,
  report: ToolReport,
  turn: string | null = "running",
): EngineEvent => ({
  kind: "tool",
  turn,
  call,
  report,
});
export const done: TurnEnd = { outcome: "completed" };

export const chart: ToolCard = {
  quark: { id: "graph", title: "Graph" },
  view: "chart",
  revision: "r1",
  caller: { kind: "matter-agent", address: "matter-agent" },
  call: "call-chart",
  data: { input: { days: 7 }, result: { points: [1, 2] } },
};

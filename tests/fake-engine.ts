import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { Sdk, SdkSource } from "../src/agent/drivers/claude-sdk.ts";
import {
  type Catalogue,
  type DriverHost,
  type DriverSession,
  type EngineDriver,
  EngineEnded,
  type EngineEvent,
  type ForkStart,
  ModeRefused,
  type OpenFailure,
  type Prompt,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import type { AgentEngine } from "../src/sdk/agents.ts";

/** `sdk` as Claude's driver gets it: at hand, so a listing reads it too. */
export const sdkSource = (sdk: Sdk): SdkSource => ({
  download: () => Effect.succeed(sdk),
  here: Effect.succeed(Option.some(sdk)),
});

/** Claude's SDK for a test whose driver never calls it: a call fails the test. */
export const unusedClaudeSdk = sdkSource({
  query: () => {
    throw new Error("This test starts no query of Claude's SDK");
  },
  getSessionInfo: () => Promise.reject(new Error("This test reads no session of Claude's")),
});

/** A host for a real driver's tests: every request is turned away unless the
 * test gives the answer, so a request the scenario didn't expect shows. */
export function fakeHost(answers: Partial<DriverHost> = {}): DriverHost {
  return {
    approve: () => Effect.succeed({ cancelled: true }),
    ask: () => Effect.succeed({ action: "cancel" }),
    askAsync: () => Effect.void,
    ...answers,
  };
}

/** The person's prompt `text`, as the turn `turn`. */
export const say = (session: DriverSession, turn: string, text: string) =>
  session.prompt({ input: [{ kind: "text", text }], turn, speaker: "person" });
/** The session's events up to and including its `count`th turn's end. */
export const turnsOf = (session: DriverSession, count = 1) =>
  Effect.gen(function* () {
    let ends = 0;
    const events = yield* session.events.pipe(
      Stream.takeUntil((event) => event.kind === "turn-ended" && ++ends === count),
      Stream.runCollect,
    );
    return [...events];
  }).pipe(Effect.forkScoped);
export const ofKind = <K extends EngineEvent["kind"]>(events: readonly EngineEvent[], kind: K) =>
  events.filter((event): event is Extract<EngineEvent, { kind: K }> => event.kind === kind);

/** One session the fake opened, from the engine's side. */
export interface FakeConnection {
  /** What it was opened with: `from` on a fork, `resume` on a resume. */
  readonly start: SessionStart | ForkStart;
  readonly host: DriverHost;
  readonly emit: (event: EngineEvent) => Effect.Effect<void>;
  /** The engine ends on its own, `report` saying how: a running turn fails first. */
  readonly end: (report: string) => Effect.Effect<void>;
  /** Each prompt the session took, once its turn has started. */
  readonly prompts: Queue.Dequeue<Prompt>;
  /** Done once the session's scope has ended. */
  readonly released: Deferred.Deferred<void>;
}

type Members = Partial<
  Pick<
    DriverSession,
    | "underCall"
    | "steer"
    | "compact"
    | "setAutoCompactTarget"
    | "stopSubagent"
    | "stopCommand"
    | "implement"
    | "mcpApps"
    | "matterTools"
    | "relist"
    | "setMode"
    | "setOption"
    | "prompt"
    | "catalogue"
    | "carriesInstructions"
  >
>;

interface Script {
  readonly generate?: EngineDriver["generate"];
  readonly engine?: AgentEngine;
  readonly catalogue?: Catalogue;
  readonly identity?: EngineDriver["identity"];
  readonly declineNotes?: boolean;
  readonly questionNotes?: boolean;
  /** Whether it starts in a folder without the folder's own programs; it does unless told. */
  readonly untrustedFolders?: boolean;
  /** Work the engine acknowledges when Stop returns its unread messages. */
  readonly interrupted?: Effect.Effect<void>;
  /** The test will emit the turn end after the engine acknowledges Stop. */
  readonly holdsStop?: true;
  /** Runs as each session opens, in its scope: what it emits is the session's
   * first events and what it fails with is `open`'s failure. Returned members
   * override the fake's defaults; optional members are absent unless supplied. */
  readonly session?: (
    connection: FakeConnection,
  ) => Effect.Effect<Members, OpenFailure, Scope.Scope>;
}

const PLAIN: Catalogue = {
  mode: "default",
  modes: [{ id: "default", name: "Default" }],
  options: [],
  commands: [],
  images: false,
};

/** An engine for the runtime's tests, driven by hand: a prompt starts its
 * turn, Stop cancels it, and everything else (text, tools, turn ends, the
 * engine's own end) is what the test emits through `opened`'s connections. */
export const fakeEngine = Effect.fn("FakeEngine.make")(function* (script: Script = {}) {
  const opened = yield* Effect.acquireRelease(Queue.bounded<FakeConnection>(16), Queue.shutdown);
  const sessions = yield* Ref.make(0);
  const initial = script.catalogue ?? PLAIN;

  const acquire = Effect.fn("FakeEngine.acquire")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    const released = yield* Deferred.make<void>();
    yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
    const events = yield* Effect.acquireRelease(
      Queue.bounded<EngineEvent, EngineEnded>(64),
      Queue.shutdown,
    );
    const prompts = yield* Effect.acquireRelease(Queue.bounded<Prompt>(16), Queue.shutdown);
    const catalogue = yield* Ref.make({ ...initial, mode: start.mode });
    const running = yield* Ref.make<string | null>(null);
    const emit = Effect.fn("FakeEngine.emit")(function* (event: EngineEvent) {
      if (event.kind === "turn-started") yield* Ref.set(running, event.turn);
      else if (event.kind === "turn-ended") yield* Ref.set(running, null);
      yield* Queue.offer(events, event);
    });
    const connection: FakeConnection = {
      start,
      host,
      emit,
      end: Effect.fn("FakeEngine.end")(function* (report) {
        const turn = yield* Ref.get(running);
        if (turn !== null)
          yield* emit({ kind: "turn-ended", turn, end: { outcome: "failed", ended: true } });
        yield* Queue.fail(
          events,
          new EngineEnded({ message: "The engine stopped", detail: { report } }),
        );
      }),
      prompts,
      released,
    };
    yield* Queue.offer(opened, connection);
    const members = script.session ? yield* script.session(connection) : {};
    const resumed = "resume" in start ? start.resume : undefined;
    const forked = "from" in start;
    const session: DriverSession = {
      id: resumed ?? `fake-${yield* Ref.updateAndGet(sessions, (n) => n + 1)}`,
      fresh: resumed === undefined && !forked,
      events: Stream.fromQueue(events),
      catalogue: Ref.get(catalogue),
      prompt: Effect.fn("FakeEngine.prompt")(function* (input) {
        yield* emit({ kind: "turn-started", turn: input.turn });
        yield* Queue.offer(prompts, input);
      }),
      interrupt: Effect.gen(function* () {
        if (script.interrupted) yield* script.interrupted;
        const turn = yield* Ref.get(running);
        if (turn !== null && !script.holdsStop)
          yield* emit({ kind: "turn-ended", turn, end: { outcome: "cancelled" } });
      }),
      setMode: (mode) =>
        initial.modes.some((offered) => offered.id === mode)
          ? Ref.update(catalogue, (now) => ({ ...now, mode }))
          : Effect.fail(new ModeRefused({ message: "This engine does not offer that mode" })),
      setOption: ({ id, value }) =>
        Ref.update(catalogue, (now) => ({
          ...now,
          options: now.options.map((option) =>
            option.id === id ? { ...option, current: value } : option,
          ),
        })),
      // As an engine with no turn to take a message into answers.
      steer: () => Effect.succeed({ kind: "not-taken" }),
      compact: Effect.void,
      ...members,
    };
    return session;
  });
  // A start that fails or is interrupted leaves nothing behind by the time it
  // returns, though the caller's scope stays open: the session's own scope ends.
  const open = Effect.fn("FakeEngine.open")(function* (
    start: SessionStart | ForkStart,
    host: DriverHost,
  ) {
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* acquire(start, host).pipe(
      Scope.provide(scope),
      Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
    );
  });

  const driver: EngineDriver = {
    generate: script.generate ?? (() => Effect.die(new Error("This fake engine gives no answer"))),
    engine: script.engine ?? "claude",
    modes: initial.modes.map((mode) => mode.id),
    declineNotes: script.declineNotes ?? false,
    questionNotes: script.questionNotes ?? false,
    untrustedFolders: script.untrustedFolders ?? true,
    identity: script.identity ?? Effect.succeed({ signedIn: true, label: "Test account" }),
    catalogue: ({ mode }) => Effect.succeed({ ...initial, mode }),
    open,
    fork: open,
  };
  return { driver, opened: Queue.asDequeue(opened) };
});

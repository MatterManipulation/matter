import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type { CodedFailure } from "../sdk/coded-error.ts";
import { failureAccount, type Problem, problemOf } from "../sdk/errors.ts";
import { engineFailure } from "./agent-replies.ts";
import type { EngineFailure } from "./drivers/engine.ts";
import { type EngineCommand, keptTail, lastLine, signInUrl } from "./engine-command.ts";
import { loggedAccount } from "./engine-failures.ts";
import { type EngineId, engineSpec } from "./engines.ts";
import { makePace } from "./pace.ts";
import { type InstallFailed, SignInCodeRefused } from "./service-failures.ts";
import type { EngineView, GetView, ProgramView } from "./view.ts";

/** Every failure an engine's own setup can end with, each in its own words. */
export type SetupFailure = InstallFailed | EngineFailure | CodedFailure;

/** How a person signs in to an engine, as Matter starts it: the binary's own
 * command, started in the sign-in's scope, whose end ends it; `acceptsCode`
 * where its page shows a code to paste. */
export interface SignInWay {
  readonly acceptsCode: boolean;
  readonly start: Effect.Effect<EngineCommand, SetupFailure, Scope.Scope>;
  readonly checks?: SignInChecks;
}

/** An engine's own checks of its sign-in, where it has them (Antigravity's):
 * a link that fails `link` is never shown and ends the sign-in, and a pasted
 * code is typed only as `code` answers it for the link shown. */
export interface SignInChecks {
  link(url: string): boolean;
  code(pasted: string, link: string): string | undefined;
}

/** Where an engine's own installer is, by its last line. */
export type InstallProgress = { state: "installing"; line?: string };

/** Everything an engine reaches outside itself, so tests can give fakes. */
interface EngineDeps {
  engine: EngineId;
  /** The version of its program here; none while it has none. */
  version?: string;
  /** The program it runs on, as Settings → Providers says it. */
  shown: ProgramView;
  /** How a person without its program gets it. */
  get: GetView;
  /** Gets its program by its own installer, and answers the version found
   * then; interrupting it cancels. None where the person installs it
   * themselves. */
  install?(progress: (update: InstallProgress) => void): Effect.Effect<string, SetupFailure>;
  /** None for an engine a person signs in to somewhere else, or not at all. */
  signIn?: SignInWay;
  /** For one a person signs in to in its own program: the command that opens it. */
  signInCommand?: EngineView["signInCommand"];
  /** Who is signed in, as the engine says without a session. */
  identity: Effect.Effect<NonNullable<EngineView["identity"]>, SetupFailure>;
  /** The view changed. */
  changed(): void;
  /** A sign-in finished: the conversation, when it runs on this engine,
   * connects again, as whoever signed in. */
  reconnect: Effect.Effect<void>;
  /** A line for Matter's log: what an install or a sign-in said as it failed. */
  log(text: string): void;
}

const NOT_SIGNED_IN = "Sign-in didn't finish";

/** The least wait after a check of who is signed in made behind an answer,
 * and the longest its backoff grows after failures. */
export const CHECK_GAP_MS = 60_000;
const CHECK_BACKOFF_MAX_MS = 15 * 60_000;

/**
 * One engine on this computer: its install and its sign-in, which need no
 * conversation, so Settings sets up either engine whichever is chosen. One
 * install and one sign-in at a time, each a fiber of its own that Cancel
 * interrupts and the engine's end ends: whatever one started (the command it
 * runs) lives in that fiber's scope and goes with it.
 */
export const makeEngine = Effect.fn("Engine.make")(function* (deps: EngineDeps) {
  const scope = yield* Scope.fork(yield* Effect.scope);
  const state = yield* Ref.make<EngineView>({
    program: deps.shown,
    install:
      deps.version === undefined
        ? { state: "absent" }
        : { state: "installed", version: deps.version },
    get: deps.get,
    signIn: { state: "idle" },
    ...(deps.signInCommand ? { signInCommand: deps.signInCommand } : {}),
  });
  const oneFiber = FiberHandle.make<void, never>().pipe(Scope.provide(scope));
  const [installing, signingIn] = yield* Effect.all([oneFiber, oneFiber]);
  /** The read of who is signed in whose answer is applied. A superseded one
   * runs on in the handle it has, and what it answers is dropped. */
  const identifying = yield* Ref.make(yield* oneFiber);
  /** The running command sign-in's stdin, for a pasted code. */
  const typing = yield* Ref.make<EngineCommand["write"] | undefined>(undefined);
  const { title } = engineSpec(deps.engine);
  const set = (patch: Partial<EngineView>) =>
    Ref.update(state, (view) => ({ ...view, ...patch })).pipe(
      Effect.andThen(Effect.sync(deps.changed)),
    );
  /** A failure as the person reads it: its own code and words. */
  const shown = (error: SetupFailure): Problem => problemOf(engineFailure(error));
  /** Runs `work` as `handle`'s one fiber unless one runs already, and waits
   * for whichever runs: its failures are its own to show, so only a bug
   * reaches the caller. Installed before it starts: a second ask never runs
   * a step of its own. */
  const once = Effect.fn("Engine.once")(function* (
    handle: FiberHandle.FiberHandle<void, never>,
    work: Effect.Effect<void>,
  ) {
    yield* FiberHandle.run(handle, work, { onlyIfMissing: true, startImmediately: false });
    const running = yield* FiberHandle.get(handle);
    if (Option.isNone(running)) return;
    const exit = yield* Fiber.await(running.value);
    if (Exit.isFailure(exit) && Cause.hasDies(exit.cause))
      return yield* Effect.failCause(exit.cause);
  });
  /** A bug leaves no wait turning: what it interrupted says it failed. */
  const settling =
    (failed: Effect.Effect<void>) =>
    <A, E>(work: Effect.Effect<A, E>) =>
      work.pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) && Cause.hasDies(exit.cause) ? failed : Effect.void,
        ),
      );

  /** Whether the last read of who is signed in failed, which paces the next
   * one made behind an answer (`checkBehind`). */
  const lastFailed = yield* Ref.make(false);
  /** Who is signed in, read from the engine itself, which starts it: only
   * when something that shows it asks, and when its own sign-in ends, never
   * for every engine as Matter starts. One that can't be read stays unknown,
   * and the log says why. */
  const identify = Effect.flatMap(Ref.get(identifying), (reading) =>
    once(
      reading,
      deps.identity.pipe(
        Effect.catchTag("ENGINE_SIGNED_OUT", () => Effect.succeed({ signedIn: false })),
        Effect.flatMap((identity) =>
          Effect.gen(function* () {
            yield* Ref.set(lastFailed, false);
            if ((yield* Ref.get(identifying)) !== reading) return;
            const before = yield* Ref.get(state);
            yield* set({ identity });
            // The identity worker is shared: one outside sign-in reconnects once.
            if (
              before.identity?.signedIn === false &&
              identity.signedIn &&
              before.signIn.state !== "running"
            )
              yield* deps.reconnect.pipe(Effect.forkIn(scope));
          }),
        ),
        Effect.catch((error) =>
          Ref.set(lastFailed, true).pipe(
            Effect.andThen(
              Effect.sync(() =>
                deps.log(`it didn't say who is signed in: ${loggedAccount(error)}`),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  /** The same read, made behind an answer Matter already gave (a held
   * catalogue), on its pace: one at a time, none sooner than `CHECK_GAP_MS`
   * after the last, and after a failure a backoff. A read the person asks
   * for (`identify`) runs at once whatever this says. */
  const behind = yield* makePace(CHECK_GAP_MS, CHECK_BACKOFF_MAX_MS);
  const checkBehind = behind(
    identify.pipe(
      Effect.andThen(Ref.get(lastFailed)),
      Effect.map((failed) => !failed),
    ),
  );

  const installFailed = (problem: Problem) => set({ install: { state: "failed", problem } });
  const install = (get: NonNullable<EngineDeps["install"]>) =>
    Effect.gen(function* () {
      yield* set({ install: { state: "installing" } });
      const version = yield* Effect.scoped(
        Effect.gen(function* () {
          // Progress comes from plain callbacks: its steps reach the view in order.
          const steps = yield* Effect.acquireRelease(
            Queue.unbounded<InstallProgress>(),
            Queue.shutdown,
          );
          yield* Queue.take(steps).pipe(
            Effect.flatMap((progress) => set({ install: progress })),
            Effect.forever,
            Effect.forkScoped,
          );
          return yield* get((progress) => Queue.offerUnsafe(steps, progress));
        }),
      );
      yield* set({ install: { state: "installed", version } });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => deps.log(`its install failed: ${failureAccount(error)}`)).pipe(
          Effect.andThen(installFailed(shown(error))),
        ),
      ),
      settling(
        installFailed({ code: "ENGINE_INSTALL_FAILED", message: `${title} couldn't be installed` }),
      ),
    );
  /** Gets its program, once at a time: a second press while one runs starts nothing. */
  const installEngine = Effect.fn("Engine.install")(function* () {
    if (!deps.install || (yield* Ref.get(state)).install.state === "installed") return;
    yield* once(installing, install(deps.install));
  });

  const signInFailed = (problem: Problem) => set({ signIn: { state: "failed", problem } });
  const signedIn = Ref.get(identifying).pipe(
    Effect.flatMap(FiberHandle.clear),
    Effect.andThen(identify),
    Effect.andThen(set({ signIn: { state: "idle" } })),
    Effect.andThen(deps.reconnect),
  );
  /** The engine's own command, to its end: its page's link as it prints it,
   * a pasted code to its stdin, and how it exited. */
  const byCommand = (way: SignInWay) =>
    Effect.scoped(
      Effect.gen(function* () {
        const process = yield* way.start;
        yield* set({ signIn: { state: "running", acceptsCode: way.acceptsCode } });
        yield* Effect.acquireRelease(Ref.set(typing, process.write), () =>
          Ref.set(typing, undefined),
        );
        const said = yield* Ref.make("");
        const strange = yield* Deferred.make<void>();
        const reading = yield* process.output.pipe(
          Stream.runForEach((text) =>
            Effect.gen(function* () {
              const output = yield* Ref.updateAndGet(said, (before) => keptTail(before, text));
              const { signIn } = yield* Ref.get(state);
              const url = signIn.state === "running" && !signIn.url ? signInUrl(output) : undefined;
              if (url && way.checks && !way.checks.link(url))
                return yield* Deferred.succeed(strange, undefined);
              if (url && signIn.state === "running") yield* set({ signIn: { ...signIn, url } });
            }),
          ),
          Effect.forkScoped,
        );
        const code = yield* Effect.raceFirst(
          process.exited,
          Effect.as(Deferred.await(strange), "strange" as const),
        );
        if (code === "strange") {
          deps.log("its sign-in printed a link that isn't its own sign-in page, and was ended");
          return yield* signInFailed({ code: "SIGN_IN_FAILED", message: NOT_SIGNED_IN });
        }
        if (code === 0) return yield* signedIn;
        // Read to its last word: why it failed is what it printed last.
        yield* Fiber.join(reading);
        const last = lastLine(yield* Ref.get(said));
        deps.log(`its sign-in ended (${code ?? "stopped"})${last ? `: ${last}` : ""}`);
        yield* signInFailed({ code: "SIGN_IN_FAILED", message: NOT_SIGNED_IN });
      }),
    );
  const signIn = Effect.fn("Engine.signIn")(function* () {
    const way = deps.signIn;
    if (!way || (yield* Ref.get(state)).install.state !== "installed") return;
    yield* once(
      signingIn,
      byCommand(way).pipe(
        Effect.catch((error) =>
          // Such as Windows refusing its group: the person sees why, not a dead button.
          Effect.sync(() => deps.log(`its sign-in failed: ${failureAccount(error)}`)).pipe(
            Effect.andThen(signInFailed(shown(error))),
          ),
        ),
        settling(signInFailed({ code: "SIGN_IN_FAILED", message: NOT_SIGNED_IN })),
      ),
    );
  });

  return {
    /** The view as it is now. */
    get view(): EngineView {
      return Ref.getUnsafe(state);
    },

    get installed(): boolean {
      return Ref.getUnsafe(state).install.state === "installed";
    },

    installEngine,

    /** The person's Cancel: the install ends where it is, its installer's
     * group with it, and the engine is where it was before. */
    cancelInstall: Effect.fn("Engine.cancelInstall")(function* () {
      yield* FiberHandle.clear(installing);
      // One that finished first stays installed.
      const { install } = yield* Ref.get(state);
      if (install.state !== "installed" && install.state !== "absent")
        yield* set({ install: { state: "absent" } });
    }),

    signIn,

    /** The code a sign-in page shows when its browser can't call back:
     * refused untyped where the engine's checks don't take it. */
    submitCode: Effect.fn("Engine.submitCode")(function* (code: string) {
      const write = yield* Ref.get(typing);
      if (!write) return;
      const checks = deps.signIn?.checks;
      const { signIn } = yield* Ref.get(state);
      const link = signIn.state === "running" ? signIn.url : undefined;
      const typed = !checks ? code.trim() : link ? checks.code(code, link) : undefined;
      if (typed === undefined) return yield* new SignInCodeRefused();
      yield* write(`${typed}\n`);
    }),

    /** The person's Cancel: it reads idle at once, then what it started ends. */
    cancelSignIn: Effect.fn("Engine.cancelSignIn")(function* () {
      yield* set({ signIn: { state: "idle" } });
      yield* FiberHandle.clear(signingIn);
    }),

    identify,
    checkBehind,

    /** A conversation or a probe heard this identity: keep its account after
     * the conversation leaves, superseding an older identity read, which still
     * ends by itself: Claude's may be renewing the login. */
    identified: Effect.fn("Engine.identified")(function* (
      identity: NonNullable<EngineView["identity"]>,
    ) {
      // Before the identity is set, so no older answer lands over it.
      if (Option.isSome(yield* FiberHandle.get(yield* Ref.get(identifying))))
        yield* Ref.set(identifying, yield* oneFiber);
      yield* set({ identity });
      if (identity.signedIn && (yield* Ref.get(state)).signIn.state === "failed")
        yield* set({ signIn: { state: "idle" } });
    }),

    /** Ends its install and its sign-in, with all either started. */
    dispose: Scope.close(scope, Exit.void),
  };
});

export type Engine = Effect.Success<ReturnType<typeof makeEngine>>;

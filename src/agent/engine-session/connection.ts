import { createHash } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { type AgentChoice, DEFAULT_CHOICE } from "../../sdk/agent-state.ts";
import { isCodedFailure } from "../../sdk/coded-error.ts";
import type { CutOffKind } from "../../sdk/cut-off.ts";
import type { UnreadCatchUp } from "../catch-up.ts";
import { ReadOnlyFolderUnsupported } from "../conversation-failures.ts";
import {
  type Catalogue,
  type DriverHost,
  type DriverSession,
  type EngineEvent,
  type Use,
  usedFor,
} from "../drivers/engine.ts";
import {
  loggedAccount as failureAccount,
  isEngineFailure,
  engineProblem as problemOf,
  turnFailure,
} from "../engine-failures.ts";
import { CHOICE_MS, SETUP_MS, type SessionFile } from "../engine-session.ts";
import { engineSpec } from "../engines.ts";
import { isQueued } from "../view.ts";
import { type Link, makeLink } from "./link.ts";

/** A start's work no longer carries the person's use once Claude said who
 * is signed in: it rests, having downloaded nothing. */
class NoUseLeft extends Data.TaggedError("NoUseLeft") {}

export interface Live {
  link: Link;
  session: DriverSession;
  catalogue: Catalogue;
  /** The mode the engine is in, as it opened in it; written after that only
   * by `SessionOptions.landed`, once Matter has applied one or followed one
   * it reported. Matter answers the engine by the person's mode, never this. */
  mode: Ref.Ref<string>;
  /** Its engine works outside any turn. */
  background?: boolean;
  /** Its ID is saved for the engine to take it up again: one taken up
   * again, or a new one once it is sent its first prompt; before that the
   * engine keeps nothing of it a resume could find. */
  resumable: boolean;
  /** The engine's session now: the one it opened, or one it began of its
   * own since (`session` event, Claude's `/clear`), which is what is saved. */
  id: string;
  /** What pokes its watcher of Matter's tools, once it has one (`matter-tools.ts`). */
  toolsPokes?: Queue.Queue<void>;
  /** Its watcher has answered once: till then a line it took over reads as reconnecting. */
  toolsAnswered?: true;
  /** How many times Matter's tools had moved (`SessionDeps.toolsMoved`) as
   * its engine last listed them: as it opened, or as it last relisted. */
  toolsListed: number;
  /** Exact profile instructions currently active via this connection's native
   * system prompt (`session.carriesInstructions`); cleared once a later prompt
   * overrides or clears them so restoring the original text sends an update. */
  nativeInstructions?: string;
}

import type { AdvertisedOptions } from "../../home/engine-options.ts";
import type { Entry } from "../../home/transcript.ts";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  EngineOption,
  QuestionReply,
  QuestionRequest,
} from "../drivers/engine.ts";
import type { Turns } from "../turns.ts";
import { type SessionError, type SessionFailure, failure as sessionFailure } from "./failures.ts";
import type { ChoiceTarget } from "./options.ts";
import type { ConnectionState, Rest, SessionState } from "./state.ts";

interface Port
  extends Pick<
    SessionState,
    | "deps"
    | "scope"
    | "connectionNow"
    | "moveConnection"
    | "move"
    | "live"
    | "closed"
    | "rest"
    | "view"
    | "title"
    | "lane"
    | "spawn"
    | "set"
    | "unread"
    | "told"
    | "heardAnnounced"
    | "updateSession"
    | "chosenMode"
  > {
  readonly turns: Turns;
  readonly pending: Effect.Effect<ReadonlyMap<string, Entry>>;
  readonly skills: Effect.Effect<readonly string[], SessionError>;
  cachedFrom(at: number): Effect.Effect<void>;
  missedSince(seen: string | null | undefined): UnreadCatchUp | undefined;
  setChoice(target: ChoiceTarget, choice: AgentChoice | undefined): Effect.Effect<void>;
  showQueue(): Effect.Effect<void>;
  identified(event: Extract<EngineEvent, { kind: "identity" }>): Effect.Effect<void>;
  didntStart(error: unknown): SessionFailure<"ENGINE_START_FAILED">;
  summarizeFirst(link: Link): Effect.Effect<void, SessionError>;
  drain(): Effect.Effect<void, SessionError>;
  update(live: Live, event: EngineEvent): Effect.Effect<void, SessionError>;
  note(tone: "info" | "problem", text: string): Effect.Effect<void, SessionError>;
  catalogued(live: Live): Effect.Effect<void>;
  advertised(options: readonly EngineOption[]): Effect.Effect<void, SessionError>;
  applyChoices(live: Live, saved: SessionFile): Effect.Effect<void, SessionError>;
  cacheAdvertised(): Effect.Effect<void, SessionError>;
  cancelAsks(): Effect.Effect<void>;
  subagentRecords(): Effect.Effect<Entry[]>;
  endSubagents(records?: Entry[]): Effect.Effect<void, SessionError>;
  permission(request: ApprovalRequest): Effect.Effect<ApprovalAnswer>;
  question(request: QuestionRequest): Effect.Effect<QuestionReply>;
  questionAsync(request: QuestionRequest): Effect.Effect<void>;
  unheard(): Effect.Effect<void>;
  flush(): Effect.Effect<void>;
  cancelCheckpoint(): Effect.Effect<void>;
  /** The person's use their messages waiting carry (`SessionRecords.carried`). */
  carried(): Effect.Effect<{ readonly use: Use } | undefined, SessionError>;
  /** A readying failed for what waits now: their uses are spent. */
  spend(): Effect.Effect<void, SessionError>;
}

/** The connection's state, start fibers and resources share the session's scope. */
export const makeSessionConnection = Effect.fn("SessionConnection.make")(function* (port: Port) {
  /** The last start's number: each connect takes the next. */
  const latest = yield* Ref.make(0);
  const noticed = yield* Ref.make(false);
  const read = port.connectionNow;
  const write = (next: ConnectionState) => port.move(() => next);
  const liveNow = port.live;
  const closed = port.closed;
  const endLink = (link: Link) =>
    Scope.close(link.scope, Exit.void).pipe(
      Effect.tap(() => Effect.sync(() => link.early.splice(0))),
    );

  /** What waits in the conversation's queue shows, and goes once the engine
   * is ready. What the session hasn't read is the file's to say until it
   * connects. Called once, before anything else. A session file that can't
   * be read fails visibly without starting the engine. */
  const load = Effect.gen(function* () {
    const ended = port.deps.transcript.list().findLast((entry) => entry.kind === "turn");
    if (ended) yield* port.cachedFrom(ended.at);
    const saved = yield* port.deps
      .changeSession((file) => file)
      .pipe(
        Effect.catch((error) =>
          port.rest({ state: "failed", problem: problemOf(error) }).pipe(Effect.as(undefined)),
        ),
      );
    if (saved) {
      yield* Ref.set(port.unread, port.missedSince(saved.seen));
      yield* Ref.set(port.told, saved.told);
      if (saved.advertised) yield* offer(saved.advertised, saved);
    }
    // Never connected, it offers its engine's catalogue: a pick before the first
    // turn is then a choice of its own, kept and applied as it connects. Nothing
    // starts for it.
    if (!saved?.advertised && port.deps.catalogue) yield* port.spawn(offerCatalogue());
    yield* port.showQueue();
  }).pipe(Effect.withSpan("SessionConnection.load"));
  /** What its engine advertises, shown while it rests, with each saved choice
   * the engine hasn't taken waiting for the connection. */
  const offer = Effect.fn("SessionConnection.offer")(function* (
    advertised: AdvertisedOptions,
    saved: Pick<SessionFile, "choices" | "mode">,
  ) {
    const { options, mode } = advertised;
    yield* port.set({ options, mode, optionsProblem: undefined });
    for (const [id, value] of Object.entries(saved.choices))
      if (options.find((option) => option.id === id)?.current !== value)
        yield* port.setChoice(
          { kind: "option", id },
          { state: "pending", when: "connection", value },
        );
    if (saved.mode && saved.mode !== mode?.current)
      yield* port.setChoice(
        { kind: "mode" },
        { state: "pending", when: "connection", value: saved.mode },
      );
  });
  /** The engine's catalogue, offered unless the engine said its own meanwhile;
   * why it couldn't be read stands in its place. Read outside the lane, which a
   * message sent meanwhile needs. */
  const offerCatalogue = Effect.fn("SessionConnection.offerCatalogue")(function* () {
    const read = yield* Effect.result(port.deps.catalogue?.() ?? Effect.never);
    yield* port.lane(offerRead(read));
  });
  const offerRead = Effect.fn("SessionConnection.offerRead")(function* (
    read: Result.Result<AdvertisedOptions, SessionError>,
  ) {
    if ((yield* liveNow) || (yield* port.view).options.length > 0) return;
    if (Result.isFailure(read)) return yield* port.set({ optionsProblem: problemOf(read.failure) });
    const saved = yield* port.deps.changeSession((file) => file);
    // Its first turn runs on the engine's own, not the last session's.
    const options = read.success.options.map((option) => ({
      ...option,
      current: DEFAULT_CHOICE,
    }));
    yield* offer({ ...read.success, options }, saved);
  });

  /** The one way out of a start, its caller naming why: its cards are
   * cancelled, its scope ends (its driver's requests with it), then its turn
   * and its engine's own subagents settle. Only the live start ends, once. An
   * engine that ends while its saved choices are applied didn't start: that
   * start reports it. The engine's end is called in the lane, behind what it
   * said before it ended (`engineEnded`), and a restart from outside it: both
   * settle in a lane task of their own; Matter's holds and the close are in
   * the lane already and settle there. */
  const end = Effect.fn("SessionConnection.end")(function* (
    live: Live | undefined,
    ending: Ending,
  ) {
    if (ending.how !== "closed") {
      const now = yield* read;
      if (now.kind !== "live" || now.live !== live) return;
      if (ending.how === "ended" && now.gate.state === "applying")
        return yield* endLink(now.live.link);
      yield* write({
        kind: "idle",
        view: ending.how === "held" ? ending.view : { state: "stopped" },
      });
    }
    if (ending.how === "ended") port.deps.log(`${port.title} stopped: ${ending.report}`);
    const records = live ? yield* port.subagentRecords() : [];
    yield* port.cancelAsks();
    yield* port.set({
      engineBackground: undefined,
      backgroundCommands: undefined,
      ...(ending.how === "replaced" ? { auth: { state: "unknown" as const } } : {}),
    });
    // A turn running in what Matter ended stops, so it ends cancelled.
    if (ending.how === "held" && (yield* port.turns.running)) yield* port.turns.stop();
    // Its scope reads closed at once, though a process may take a while to
    // wind down: what settles goes in the lane now, so a close comes after it.
    const scopeEnd = live
      ? yield* Effect.forkIn(endLink(live.link), port.scope, { startImmediately: true })
      : undefined;
    const settle = Effect.gen(function* () {
      yield* port.endSubagents(records);
      switch (ending.how) {
        case "ended": {
          const line = turnFailure(port.deps.engine, { ended: true });
          // Said once: by the turn it ended, or here when none ran.
          if (!(yield* port.turns.connectionEnded(line))) yield* port.note("problem", line);
          return;
        }
        case "closed":
          yield* port.turns.interrupt(ending.reason, ending.cutOff);
          yield* port.cancelCheckpoint();
          return yield* port.flush();
        default:
          yield* port.turns.connectionEnded(ending.reason);
          if (ending.how === "held" && ending.note) yield* port.note("problem", ending.note);
      }
    });
    if (ending.how === "ended" || ending.how === "replaced") {
      yield* port.spawn(port.lane(settle));
      return;
    }
    if (scopeEnd) yield* Fiber.await(scopeEnd);
    yield* settle;
  });
  /** Its requests end at once, as its process has. Live and past its
   * choices, what it said before it ended is in the lane already, so its end
   * settles behind that there: its last words and how its turn ended apply
   * first. */
  const engineEnded = Effect.fn("SessionConnection.engineEnded")(function* (
    link: Link,
    report: string,
  ) {
    const live = yield* liveNow;
    // A start that ends as it opens is a setup problem, which its connect reports.
    if (live?.link !== link) return yield* endLink(link);
    const now = yield* read;
    if (now.kind === "live" && now.live === live && now.gate.state === "applying")
      return yield* end(live, { how: "ended", report });
    link.exited = true;
    yield* endLink(link);
    yield* port.lane(end(live, { how: "ended", report }));
  });
  /** What a start's engine reaches: everything it says is dropped once that
   * start isn't the live one, and what it says while it starts is held for
   * the session it opens (`Link.early`). */
  const event = Effect.fn("SessionConnection.event")(function* (
    start: number,
    link: Link,
    event: EngineEvent,
  ) {
    if (link.ended) return;
    const opening = (now: ConnectionState) => now.kind === "opening" && now.start === start;
    if (event.kind === "identity" && (opening(yield* read) || (yield* liveNow)?.link === link)) {
      yield* port.identified(event);
      return;
    }
    yield* port.spawn(
      port.lane(
        Effect.gen(function* () {
          if (link.ended && !link.exited) return;
          const live = yield* liveNow;
          if (live?.link === link) yield* port.update(live, event);
          else if (opening(yield* read)) link.early.push(event);
        }),
      ),
    );
  });
  const host = (link: Link): DriverHost => {
    const mine = Effect.gen(function* () {
      return (yield* liveNow)?.link === link && !link.ended;
    });
    return {
      approve: (request) =>
        Effect.gen(function* () {
          return yield* (yield* mine)
            ? port.permission(request)
            : Effect.succeed({ cancelled: true as const });
        }),
      ask: (question) =>
        Effect.gen(function* () {
          return yield* (yield* mine)
            ? port.question(question)
            : Effect.succeed({ action: "cancel" as const });
        }),
      askAsync: (question) =>
        Effect.gen(function* () {
          if (yield* mine) yield* port.questionAsync(question);
        }),
    };
  };

  /** Start `start`'s session is handed over: it is live, applying what was
   * saved, unless a restart or a close replaced it meanwhile. */
  const attach = Effect.fn("SessionConnection.attach")(function* (
    start: number,
    link: Link,
    session: DriverSession,
    saved: SessionFile,
    refused: boolean,
    toolsListed: number,
    appliedTarget: number | undefined,
  ) {
    if (link.ended) return yield* Effect.fail(port.didntStart(new Error("It ended as it started")));
    const catalogue = yield* session.catalogue;
    // The stream can end the link while the catalogue is read.
    if (link.ended) return yield* Effect.fail(port.didntStart(new Error("It ended as it started")));
    const live: Live = {
      catalogue,
      link,
      session,
      // The engine's own mode, which applyChoices then moves to the person's.
      mode: yield* Ref.make(catalogue.mode),
      resumable: !session.fresh && saved.origin.kind !== "fork",
      id: session.id,
      toolsListed,
      ...(session.carriesInstructions ? { nativeInstructions: session.carriesInstructions } : {}),
    };
    const summarize = saved.origin.kind === "fork" && saved.origin.compactFirst === true;
    const attached = yield* port.moveConnection((now) =>
      Effect.succeed<readonly [boolean, ConnectionState]>(
        now.kind === "opening" && now.start === start
          ? [true, { ...now, kind: "live", live, gate: { state: "applying", summarize } }]
          : [false, now],
      ),
    );
    if (!attached) return yield* Effect.fail(port.didntStart(new Error("It ended as it started")));
    const fresh = session.fresh;
    // A new session has none of the conversation; a resume reads what it missed.
    yield* Ref.set(port.unread, port.missedSince(fresh ? null : saved.seen));
    const carried =
      fresh && session.carriesInstructions
        ? createHash("sha256")
            .update([port.deps.announced, session.carriesInstructions].filter(Boolean).join("\n\n"))
            .digest("hex")
        : undefined;
    if (fresh) yield* Ref.set(port.told, carried);
    yield* Ref.set(port.heardAnnounced, fresh);
    for (const event of link.early.splice(0)) yield* port.update(live, event);
    // A refused resume or fork is visible, rather than silently losing its work.
    if (fresh && refused && saved.seen !== null)
      yield* port.note(
        "info",
        saved.origin.kind === "fork"
          ? `${port.title} couldn't fork its session, so it starts a new one that reads the conversation first`
          : `${port.title} couldn't pick up its earlier session, so it starts a new one that reads the conversation first`,
      );
    if (fresh)
      yield* port.updateSession(({ seen: _seen, told: _told, ...file }) => ({
        ...file,
        ...(carried ? { told: carried } : {}),
        origin: { kind: "fresh" },
      }));
    yield* port.catalogued(live);
    yield* port.advertised(live.catalogue.options);
    const current = yield* port.updateSession((file) => file);
    yield* port.applyChoices(live, current);
    yield* port.cacheAdvertised();
    // Reconcile if the person changed this engine's auto-compact target while connecting.
    if (port.deps.compactionPrefs && session.setAutoCompactTarget) {
      const latestTarget = (yield* port.deps.compactionPrefs.current).target;
      if (latestTarget !== appliedTarget) yield* session.setAutoCompactTarget(latestTarget);
    }
  });

  /** Takes the saved session up again, or starts a new one when the engine
   * refuses it (saying why), in the person's mode, then checks the saved
   * choices against what the session offers. A mode the engine doesn't have,
   * as one carried from another engine may be, is known before it starts: it
   * opens in its read-only mode, where it changes nothing, and applying the
   * person's then holds it at `needsChoice`, its engine ended. */
  const establish = Effect.fn("SessionConnection.establish")(function* (
    start: number,
    link: Link,
    saved: SessionFile,
    mode: string,
  ) {
    // No session starts in the folder on an engine that can't leave the
    // folder's own setup out.
    const { untrustedFolder } = port.deps;
    if (untrustedFolder && !port.deps.driver.untrustedFolders)
      return yield* new ReadOnlyFolderUnsupported({ engine: engineSpec(port.deps.engine).title });
    // Main's skills answer is covered by the same setup deadline.
    const skills = yield* port.skills.pipe(Effect.mapError(port.didntStart));
    const instructions = port.deps.instructions?.();
    const autoCompactTarget = port.deps.compactionPrefs
      ? (yield* port.deps.compactionPrefs.current).target
      : undefined;
    const input = {
      folder: port.deps.cwd,
      ...(untrustedFolder ? { untrustedFolder } : {}),
      ...(port.deps.endpoint ? { endpoint: port.deps.endpoint } : {}),
      ...(port.deps.declinePlans ? { declinePlans: port.deps.declinePlans } : {}),
      // A helper's, or a quark's read-only agent's until the person moves it out of
      // its mode: a Plan they go back to plans. A side question has no endpoint.
      ...(port.deps.bound ||
      (port.deps.readOnly &&
        port.deps.endpoint &&
        mode === engineSpec(port.deps.engine).readOnlyMode &&
        saved.beforePlan === undefined)
        ? { doesTask: true as const }
        : {}),
      choices: saved.choices,
      ...(skills.length ? { skills } : {}),
      ...(instructions ? { instructions } : {}),
      ...(autoCompactTarget !== undefined ? { autoCompactTarget } : {}),
    };
    const at = port.deps.driver.modes.includes(mode)
      ? mode
      : engineSpec(port.deps.engine).readOnlyMode;
    const driverHost = host(link);
    const origin = saved.origin;
    let refused = false;
    // Taken before the engine lists them: a move while it opens is one it may not have.
    const toolsListed = yield* port.deps.toolsMoved ?? Effect.succeed(0);
    const fresh = () => port.deps.driver.open({ ...input, mode: at }, driverHost);
    const operation =
      origin.kind === "fresh"
        ? fresh()
        : (origin.kind === "resume"
            ? port.deps.driver.open({ ...input, mode: at, resume: origin.session }, driverHost)
            : port.deps.driver.fork(
                {
                  ...input,
                  mode: at,
                  from: {
                    session: origin.session,
                    at: origin.at,
                    folder: origin.folder ?? port.deps.cwd,
                  },
                  ...(origin.ephemeral ? { ephemeral: true as const } : {}),
                },
                driverHost,
              )
          ).pipe(
            Effect.catchTag("ENGINE_SESSION_GONE", (error) => {
              refused = true;
              port.deps.log(`${origin.kind} refused: ${failureAccount(error)}`);
              return fresh();
            }),
          );
    const session = yield* Scope.provide(operation, link.scope);
    yield* Stream.runForEach(session.events, (value) => event(start, link, value)).pipe(
      Effect.catchTag("ENGINE_ENDED", (error) =>
        port.spawn(engineEnded(link, String(error.detail?.report ?? error.message))),
      ),
      Effect.forkIn(link.scope, { startImmediately: true }),
    );
    yield* port.lane(attach(start, link, session, saved, refused, toolsListed, autoCompactTarget));
  });

  /** A start's state now leaves for `view`, if it is still opening. */
  const stopStart = (start: number, view: Rest) =>
    port.move(
      (now): ConnectionState =>
        now.kind === "opening" && now.start === start ? { kind: "idle", view } : now,
    );
  const connect = Effect.fn("SessionConnection.connect")(function* (
    start: number,
    requested: Use | undefined,
    silent = false,
  ) {
    // Commands and identity belong to this connection, even after sign-in elsewhere.
    yield* port.set({
      auth: { state: "unknown" },
      commands: [],
      engineBackground: undefined,
      backgroundCommands: undefined,
    });
    const saved = yield* port
      .lane(port.updateSession((file) => file))
      .pipe(
        Effect.catch((error) =>
          stopStart(start, { state: "failed", problem: problemOf(error) }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
    if (!saved) return;
    // Resuming must wait for a permission choice, unless this session has one.
    let mode = port.chosenMode(saved);
    if (!mode) {
      const who = yield* port.deps.driver.identity.pipe(
        Effect.catch(() => Effect.succeed(undefined)),
      );
      if (who) yield* port.identified({ kind: "identity", ...who });
      // A choice made while the engine said who is signed in found this start
      // under way, so following it started nothing: this start takes it up.
      // Read in the step that would publish the wait, so a choice can't land
      // between seeing none and saying so.
      const rested = who?.signedIn === false ? ({ state: "needsSignIn" } as const) : undefined;
      mode = yield* port.moveConnection((now) => {
        // Another start or a close took over meanwhile: this one ends here.
        if (now.kind !== "opening" || now.start !== start)
          return Effect.succeed([undefined, now] as const);
        const chosen = rested ? undefined : port.chosenMode(saved);
        return Effect.succeed(
          chosen
            ? ([chosen, now] as const)
            : ([undefined, { kind: "idle", view: rested ?? { state: "needsAccess" } }] as const),
        );
      });
      if (!mode) return;
    }
    // What the engine needs before its first use is readied only for work
    // that carries the person's use: the request this start is for, or their
    // messages waiting. Without one, it connects only if that is here, and
    // otherwise rests till they send (`EngineView.firstUse` says so).
    const firstUse = port.deps.driver.firstUse;
    const use = firstUse ? (requested ?? (yield* port.carried())?.use) : undefined;
    if (firstUse && !use && !(yield* firstUse.ready))
      return yield* stopStart(start, { state: "stopped" });
    // Said as the conversation first starts on this engine, before the start,
    // so one that fails has it said too; a session taken up again was told.
    if (
      port.deps.notice &&
      saved.origin.kind !== "resume" &&
      !(yield* Ref.getAndSet(noticed, true))
    )
      yield* port.lane(port.note("info", port.deps.notice));
    const link = yield* makeLink(port.scope);
    // Readying it, as a download, has a bound of its own: the start's
    // deadline begins once it is ready.
    // One that fails spends the uses of what waits, which shared it: only
    // the person's next use readies again. Signed out, or interrupted, it
    // leaves them as they were, for the start after. Once Claude says who
    // is signed in, the work is asked again whether it still carries a use:
    // taken back or stopped meanwhile, nothing downloads and it rests.
    const still: Effect.Effect<Use | undefined> = requested
      ? Effect.succeed(requested)
      : port.carried().pipe(
          Effect.map((carried) => carried?.use),
          Effect.orElseSucceed(() => undefined),
        );
    const prepared =
      firstUse && use
        ? firstUse
            .prepare(use, still)
            .pipe(
              Effect.tapError((error) =>
                error._tag === "ENGINE_SIGNED_OUT" ? Effect.void : port.spend(),
              ),
            )
        : Effect.succeed(true);
    yield* prepared.pipe(
      Effect.flatMap((readied) => (readied ? Effect.void : Effect.fail(new NoUseLeft()))),
      Effect.andThen(
        establish(start, link, saved, mode).pipe(
          Effect.timeoutOrElse({
            duration: SETUP_MS,
            orElse: () =>
              Effect.gen(function* () {
                const why = `It didn't finish starting within ${SETUP_MS / 1000} s`;
                port.deps.log(why);
                yield* endLink(link);
                return yield* Effect.fail(port.didntStart(new Error(why)));
              }),
          }),
        ),
      ),
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* endLink(link);
          if (error instanceof NoUseLeft) return yield* stopStart(start, { state: "stopped" });
          const signedOut = isEngineFailure(error) && error._tag === "ENGINE_SIGNED_OUT";
          if (signedOut) yield* port.identified({ kind: "identity", signedIn: false });
          const failure =
            isCodedFailure(error) || isEngineFailure(error) ? error : port.didntStart(error);
          if (!signedOut) port.deps.log(`it didn't connect: ${failureAccount(failure)}`);
          const view: Rest = silent
            ? { state: "stopped" }
            : signedOut
              ? { state: "needsSignIn" }
              : { state: "failed", problem: problemOf(failure) };
          const live = yield* liveNow;
          // Attached, it ends as any start does; still opening, it rests.
          if (live?.link === link)
            yield* port.lane(end(live, { how: "held", reason: problemOf(failure).message, view }));
          else yield* stopStart(start, view);
        }),
      ),
      // Interrupted, a start that never attached releases what it opened;
      // one attached is its restart's or close's to end.
      Effect.onInterrupt(() =>
        Effect.gen(function* () {
          if ((yield* liveNow)?.link !== link) yield* endLink(link);
        }),
      ),
    );
    if ((yield* liveNow)?.link === link) yield* port.spawn(goOn);
  });
  /** What a live start does next: a fork that owes its summary compacts, and
   * then, or else, what waits goes. */
  const goOn = Effect.gen(function* () {
    const now = yield* read;
    if (now.kind === "live" && now.gate.state === "summarizing")
      return yield* port.summarizeFirst(now.live.link);
    yield* port.drain();
  });
  /** Starts number `start`, for `requested`, the request's own use, unless
   * one is under way, live or closed: whether this start was its own, and
   * whether it was interrupted, once it ends. */
  const begin = (
    start: number,
    requested?: Use,
    silent = false,
  ): Effect.Effect<{ readonly own: boolean; readonly interrupted: boolean }, SessionError> =>
    port
      .moveConnection<
        { readonly fiber: Fiber.Fiber<void, SessionError>; readonly own: boolean } | undefined,
        never
      >((now) =>
        now.kind === "opening"
          ? Effect.succeed([{ fiber: now.fiber, own: false }, now] as const)
          : now.kind !== "idle"
            ? Effect.succeed([undefined, now] as const)
            : connect(start, requested, silent).pipe(
                Effect.ensuring(stopStart(start, { state: "stopped" })),
                Effect.forkIn(port.scope, { startImmediately: false }),
                Effect.map(
                  (fiber) =>
                    [
                      { fiber, own: true },
                      { kind: "opening", start, fiber },
                    ] as const,
                ),
              ),
      )
      .pipe(
        Effect.flatMap((started) =>
          started
            ? Fiber.await(started.fiber).pipe(
                Effect.flatMap((exit) =>
                  Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
                    ? Effect.failCause(exit.cause)
                    : Effect.succeed({ own: started.own, interrupted: Exit.isFailure(exit) }),
                ),
              )
            : Effect.succeed({ own: false, interrupted: false }),
        ),
      );

  /** Connects for the work that asks, if it can and hasn't: open, installed,
   * not already connecting or live. Work carrying the person's use (a
   * request's own, `requested`, or their messages waiting) that a start
   * under way didn't take for it, as one that had passed its gate or was
   * interrupted, gets a start of its own; a start for work carrying none
   * readies nothing. */
  const openFor = Effect.fn("SessionConnection.openFor")(function* (
    requested?: Use,
    silent = false,
  ): Effect.fn.Return<void, SessionError> {
    for (let tries = 0; tries < 3; tries++) {
      if ((yield* closed) || (yield* liveNow)) return;
      if (!port.deps.installed()) {
        if (silent) return;
        return yield* port.rest({ state: "needsSetup" });
      }
      // A superseding Reconnect interrupts the start, not the caller waiting on it.
      const ended = yield* begin(
        yield* Ref.updateAndGet(latest, (last) => last + 1),
        requested,
        silent,
      );
      if (ended.own && !ended.interrupted) return;
      const carrying = requested ?? (yield* port.carried())?.use;
      if (!carrying || (yield* liveNow)) return;
      // Resting for nothing but a use: one that failed or asks the person
      // keeps that, till they act.
      const now = yield* read;
      if (now.kind !== "idle" && now.kind !== "opening") return;
      if (now.kind === "idle" && (yield* port.view).connection.state !== "stopped") return;
    }
  });
  const open = openFor().pipe(Effect.withSpan("SessionConnection.open"));
  const openSilent = openFor(undefined, true).pipe(Effect.withSpan("SessionConnection.openSilent"));
  /** Ends the connection and connects again, as after signing in: the start
   * under way is interrupted, the live one ends, and a newer restart, or a
   * connect that began meanwhile, leaves this one nothing to start. */
  const restart = Effect.fn("SessionConnection.restart")(function* (
    reason: string,
    fresh = false,
    requested?: Use,
  ): Effect.fn.Return<void, SessionError> {
    if (yield* closed) return;
    if (fresh)
      yield* port.updateSession(({ seen: _seen, told: _told, ...file }) => ({
        ...file,
        origin: { kind: "fresh" },
      }));
    const start = yield* Ref.updateAndGet(latest, (last) => last + 1);
    const now = yield* read;
    if (now.kind === "opening" || now.kind === "live") yield* Fiber.interrupt(now.fiber);
    if (now.kind === "live") yield* end(now.live, { how: "replaced", reason });
    else {
      yield* port.cancelAsks();
      yield* port.set({
        auth: { state: "unknown" },
        engineBackground: undefined,
        backgroundCommands: undefined,
      });
      yield* port.move(
        (now): ConnectionState =>
          now.kind === "idle" ? { kind: "idle", view: { state: "stopped" } } : now,
      );
    }
    if ((yield* closed) || !port.deps.installed() || (yield* Ref.get(latest)) !== start) return;
    yield* begin(start, requested);
  });
  /** The person's Reconnect, as their Try again on a start that failed: the
   * engine's process ends, a turn it ran ends with it, and a new one starts
   * on the same session when the engine can resume it. It uses the engine,
   * so what that needs before its first use downloads again if it must. */
  const reconnect = Effect.gen(function* () {
    if (port.deps.installed()) yield* restart("Reconnected", false, usedFor("try-again"));
  }).pipe(Effect.withSpan("SessionConnection.reconnect"));

  /** Saves the session's ID as a prompt goes, for the engine to take it up
   * again; one that couldn't be saved is saved with the next prompt. It has
   * read none of the conversation until a turn's end says otherwise (`seen`,
   * which a save after that end keeps), so a resume refused before then
   * loses nothing. */
  const resumable = Effect.fn("SessionConnection.resumable")(function* (live: Live) {
    if (live.resumable || (yield* liveNow) !== live) return;
    yield* port
      .updateSession((file) =>
        file.origin.kind === "fork" && file.origin.ephemeral
          ? file
          : {
              ...file,
              origin: { kind: "resume", session: live.id },
              seen: file.seen ?? null,
            },
      )
      .pipe(
        Effect.match({
          onSuccess: () => {
            live.resumable = true;
          },
          onFailure: (error) =>
            port.deps.log(`it didn't save its session to take up again: ${failureAccount(error)}`),
        }),
      );
  });
  /** A choice the engine never answers ends its start: one it never answers
   * would hold the choice, and its quark's stop, for good. */
  const answered = <T, E>(live: Live, request: Effect.Effect<T, E>) =>
    live.link.scoped(request).pipe(
      Effect.timeoutOrElse({
        duration: CHOICE_MS,
        orElse: () =>
          Effect.gen(function* () {
            const why = `It didn't answer a choice within ${CHOICE_MS / 1000} s`;
            yield* end(live, { how: "ended", report: why });
            yield* endLink(live.link);
            return yield* Effect.fail(sessionFailure("ENGINE_ENDED", why));
          }),
      }),
    );

  /** Closes, after what waits in the lane (an engine's events of a turn it
   * started are kept): a start under way is interrupted at once, then in
   * the lane nothing is live any more, what ran ends, and the file is sealed
   * for the next owner, who may already be waiting. */
  const closing = Effect.fn("SessionConnection.closing")(function* (
    reason: string,
    cutOff: CutOffKind | undefined,
    after: Effect.Effect<void>,
  ) {
    const started = yield* read;
    if (started.kind === "opening" || started.kind === "live")
      yield* Fiber.interrupt(started.fiber);
    yield* port.lane(
      Effect.gen(function* () {
        const now = yield* read;
        if (now.kind === "opening") yield* Fiber.interrupt(now.fiber);
        yield* write({ kind: "closed", sealed: false });
        yield* port.unheard();
        yield* end(now.kind === "live" ? now.live : undefined, { how: "closed", reason, cutOff });
        yield* after;
      }),
    );
    yield* port.lane(write({ kind: "closed", sealed: true }));
    yield* Scope.close(port.scope, Exit.void);
  });
  /** Matter quits, its quark stops, or another engine is chosen, as `reason`
   * says: a turn is interrupted, what streamed is written, the connection
   * ends, a connect on its way ends what it opens, and nothing connects again.
   * `cutOff`: Matter is ending, so a turn it interrupts carries on once it
   * starts again. */
  const close = Effect.fn("SessionConnection.close")(function* (
    reason: string,
    cutOff?: CutOffKind,
  ) {
    if (yield* closed) return;
    yield* closing(reason, cutOff, Effect.void);
  });
  /** Another engine is chosen: the conversation closes, and what waits in
   * its queue goes to the engine chosen, whose session reads the same
   * conversation. This one marks how far it has read. */
  const leave = Effect.gen(function* () {
    if (yield* closed) return;
    yield* closing(
      "Another engine was chosen",
      undefined,
      Effect.gen(function* () {
        // Unwritten user messages return to the window which still holds them.
        for (const entry of (yield* port.pending).values())
          if (entry.kind === "user" && isQueued(entry))
            port.deps.kept(entry.id, {
              code: "MESSAGE_NOT_SENT",
              message: "Another engine was chosen before the message could be saved",
            });
        // Queued messages move with the next engine; the read mark stays behind.
        const seen =
          (yield* Ref.get(port.unread)) === undefined
            ? port.deps.transcript.list().findLast((entry) => !isQueued(entry))?.id
            : undefined;
        if (seen)
          yield* port
            .updateSession((file) => ({ ...file, seen }))
            .pipe(
              Effect.catch((error) =>
                Effect.sync(() =>
                  port.deps.log(`it didn't save how far it read: ${failureAccount(error)}`),
                ),
              ),
            );
      }),
    );
  }).pipe(Effect.withSpan("SessionConnection.leave"));
  return {
    load,
    open,
    openSilent,
    use: openFor,
    restart,
    reconnect,
    close,
    leave,
    end,
    goOn,
    resumable,
    answered,
  };
});

/** How a start ends, as its caller names it. */
export type Ending =
  /** The engine ended by itself, or never answered a choice: its turn fails, said once. */
  | { readonly how: "ended"; readonly report: string }
  /** Matter starts it again, or it had nothing to do: its session is kept to take up. */
  | { readonly how: "replaced"; readonly reason: string }
  /** Matter ended it until the person acts (`view`): a turn running stops;
   * `note` says why in the conversation. */
  | { readonly how: "held"; readonly reason: string; readonly view: Rest; readonly note?: string }
  /** The session closes: a turn is cut off (`cutOff`: Matter or its quark stopped) and what streamed is written. */
  | { readonly how: "closed"; readonly reason: string; readonly cutOff?: CutOffKind };

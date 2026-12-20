/**
 * OpenCode 2 as an engine Matter's agent runs on, over the server
 * `opencode serve` runs for each session (`opencode-server.ts`), on the
 * person's own OpenCode configuration, sign-ins and history. OpenCode runs
 * on its free models with no sign-in; one the person connects adds its own.
 *
 * Matter's modes are OpenCode permission rules (`opencode-modes.ts`): every
 * action a mode doesn't let run alone asks, and the ask is Matter's approval,
 * a subagent's included, since its session copies its parent's rules.
 *
 * A steer is OpenCode's own: its inbox holds the message for the running
 * execution's next step, and its delivery, in the execution or as the start
 * of one of its own, says what became of it (`opencode-events.ts`). Compact
 * is its manual compaction, run as an execution of its own between turns.
 *
 * What OpenCode doesn't give, and so isn't here:
 * - no `implement`: its plan agent writes plans to a file, and no request holds one;
 * - no `mcpApps`;
 * - commands typed after `/` aren't offered: OpenCode runs one without
 *   taking Matter's ID for its turn;
 * - a command's output comes whole, as it ends;
 * - a fork is made only in its source's folder, and is never ephemeral.
 */

import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { offers } from "../../sdk/agent-choices.ts";
import { failureAccount } from "../../sdk/errors.ts";
import { MATTER_SERVER } from "../../sdk/matter-names.ts";
import { TOOLS_FOLLOW_HEADER } from "../../sdk/tool-names.ts";
import {
  type Catalogue,
  CompactFailed,
  DEFAULT_CHOICE,
  type DriverHost,
  type DriverSession,
  EngineBusy,
  type EngineDriver,
  EngineEnded,
  type EngineEvent,
  EngineLauncher,
  EngineRefused,
  EngineSessionGone,
  EngineStartFailed,
  type ForkStart,
  MODEL_OPTION,
  ModeRefused,
  type OpenFailure,
  OptionRefused,
  type SessionStart,
  type SteerOutcome,
  SubagentNotStoppable,
} from "./engine.ts";
import {
  call,
  catalogueOf,
  Done,
  EFFORT_OPTION,
  type Failure,
  goneWhen,
  listedModels,
  located,
  modelRef,
  modelValue,
  promptBody,
  refusedAs,
  refusing,
  unreadable,
} from "./opencode-calls.ts";
import {
  type Action,
  compacting,
  cutShort,
  sent,
  steering,
  step,
  type Table,
  tableOf,
  unsent,
  unsteered,
} from "./opencode-events.ts";
import { opencodeGenerate } from "./opencode-generate.ts";
import { ENGINE_MODES, planRules, postureOf } from "./opencode-modes.ts";
import { afterRefusedAnswer, formReply, replyOf } from "./opencode-requests.ts";
import { type Connection, OpenCodeServer, serverLayer } from "./opencode-server.ts";
import * as Wire from "./opencode-wire.ts";

const STOP_ROUNDS = 8;

/** A new ID for something Matter hands OpenCode's inbox. */
const inboxId = () => `msg_matter_${randomUUID().replaceAll("-", "")}`;

/** The most pages of a session's history Matter reads to count its turns. */
const HISTORY_PAGES = 500;
const PAGE = 200;

/** A session's history, oldest first, as far as `HISTORY_PAGES` go. */
const history = (connection: Connection, session: string) =>
  Effect.gen(function* () {
    const messages: { id: string; type: string }[] = [];
    let path = `/api/session/${session}/message?order=asc&limit=${PAGE}`;
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const read = yield* call(connection, "GET", path, undefined, Wire.Messages);
      messages.push(...read.data);
      const next = read.cursor.next;
      if (!next || !read.data.length) return messages;
      // A cursor's page keeps the first page's order, which OpenCode refuses to be told again.
      path = `/api/session/${session}/message?limit=${PAGE}&cursor=${encodeURIComponent(next)}`;
    }
    return yield* Effect.fail(unreadable(`${session}'s history is longer than Matter reads`));
  });

const idles = (messages: readonly { type: string }[]) =>
  messages.filter((message) => message.type === "idle").length;

/** Where a fork of `messages` at checkpoint `at`, the `at`-th ended
 * execution, is cut: before the message after that execution's `idle`, or
 * nowhere when nothing follows it. None when there is no such checkpoint. */
export function cutAt(
  messages: readonly { id: string; type: string }[],
  at: string,
): { before?: string } | undefined {
  if (!/^[1-9]\d*$/.test(at)) return undefined;
  let left = Number(at);
  for (const [index, message] of messages.entries()) {
    if (message.type !== "idle" || --left > 0) continue;
    const next = messages[index + 1];
    return next ? { before: next.id } : {};
  }
  return undefined;
}

export const driverFromServer = Effect.gen(function* () {
  const server = yield* OpenCodeServer;

  /** Models and the MCP servers in `folder`, as a session there reads them. */
  const offered = (connection: Connection, folder: string) =>
    Effect.all([
      listedModels(connection, folder),
      call(connection, "GET", `/api/mcp?${located(folder)}`, undefined, Wire.McpServers),
    ]).pipe(
      Effect.map(([models, mcp]) => ({
        models: models.data,
        servers: mcp.data.map((each) => each.name),
      })),
    );
  /** The model OpenCode runs in `folder` when none is chosen; none where it
   * has no default configured. */
  const ownModel = (connection: Connection, folder: string) =>
    call(
      connection,
      "GET",
      `/api/model/default?${located(folder)}`,
      undefined,
      Wire.DefaultModel,
    ).pipe(
      Effect.map(({ data }) => (data === null ? undefined : modelValue(data))),
      Effect.catchTag("Refused", () => Effect.succeed(undefined)),
    );

  const open = (start: SessionStart, host: DriverHost) =>
    opened(start, host, (connection, rules, agent) =>
      start.resume === undefined
        ? call(
            connection,
            "POST",
            "/api/session",
            {
              location: { directory: start.folder },
              agent,
              permissions: rules,
              ...chosenModel(start.choices),
            },
            Wire.SessionInfo,
          ).pipe(
            refusedAs("OpenCode didn't start a session"),
            Effect.map(({ data }) => ({ info: data, fresh: true, ended: 0 })),
          )
        : resumed(connection, start.resume, start.folder, rules, agent),
    );

  const resumed = (
    connection: Connection,
    id: string,
    folder: string,
    rules: unknown,
    agent: string,
  ) =>
    Effect.gen(function* () {
      const gone = "OpenCode no longer has this conversation";
      const { data } = yield* call(
        connection,
        "GET",
        `/api/session/${id}`,
        undefined,
        Wire.SessionInfo,
      ).pipe(goneWhen(gone));
      if (data.parentID !== undefined || data.location.directory !== folder)
        return yield* new EngineSessionGone({
          message: gone,
          detail: {
            report: data.parentID ? "it is a subagent's session" : "it ran in another folder",
          },
        });
      yield* settle(connection, id, rules, agent).pipe(
        refusedAs("OpenCode didn't take Matter's mode"),
      );
      const ended = idles(yield* history(connection, id).pipe(goneWhen(gone)));
      return { info: data, fresh: false, ended };
    });

  /** `posture`'s rules in `folder`, its plan agent's own plan file kept. */
  const rulesIn = (
    connection: Connection,
    folder: string,
    posture: NonNullable<ReturnType<typeof postureOf>>,
  ) =>
    posture.agent === "plan"
      ? call(connection, "GET", `/api/agent?${located(folder)}`, undefined, Wire.Agents).pipe(
          Effect.map(({ data }) =>
            planRules(posture, data.find((agent) => agent.id === "plan")?.permissions ?? []),
          ),
        )
      : Effect.succeed(posture.rules);

  /** The session's rules and agent, as its mode has them. */
  const settle = (connection: Connection, id: string, rules: unknown, agent: string) =>
    Effect.all([
      call(connection, "PATCH", `/api/session/${id}`, { permissions: rules }, Done),
      call(connection, "POST", `/api/session/${id}/agent`, { agent }, Done),
    ]).pipe(Effect.asVoid);

  const fork = (start: ForkStart, host: DriverHost) =>
    Effect.gen(function* () {
      if (start.ephemeral)
        return yield* new EngineRefused({ message: "OpenCode keeps every fork it makes" });
      if (start.folder !== start.from.folder)
        return yield* new EngineRefused({
          message: "OpenCode forks a conversation only in its own folder",
        });
      return yield* opened(start, host, (connection, rules, agent) =>
        Effect.gen(function* () {
          const gone = "OpenCode no longer has that point of the conversation";
          const source = start.from.session;
          const cut = cutAt(yield* history(connection, source).pipe(goneWhen(gone)), start.from.at);
          if (!cut) return yield* new EngineSessionGone({ message: gone });
          const { data } = yield* call(
            connection,
            "POST",
            `/api/session/${source}/fork`,
            cut,
            Wire.SessionInfo,
          ).pipe(goneWhen(gone));
          yield* settle(connection, data.id, rules, agent).pipe(
            refusedAs("OpenCode didn't take Matter's mode"),
          );
          return { info: data, fresh: false, ended: Number(start.from.at) };
        }),
      );
    });

  /** A session's server, the session itself as `session` makes it, and the
   * session's life until its scope ends. One that fails or is interrupted
   * on its way ends its own scope, so nothing of it is left. */
  const opened = (
    start: SessionStart,
    host: DriverHost,
    session: (
      connection: Connection,
      rules: unknown,
      agent: string,
    ) => Effect.Effect<
      { info: (typeof Wire.SessionInfo.Type)["data"]; fresh: boolean; ended: number },
      OpenFailure | Failure
    >,
  ) =>
    Effect.gen(function* () {
      const posture = postureOf(start.mode);
      if (!posture)
        return yield* new ModeRefused({ message: `OpenCode has no mode "${start.mode}"` });
      const scope = yield* Scope.fork(yield* Effect.scope);
      return yield* live(start, host, posture, session).pipe(
        Scope.provide(scope),
        Effect.catchTag("Refused", (refused) =>
          Effect.fail(
            new EngineRefused({ message: "OpenCode said no", detail: { report: refused.report } }),
          ),
        ),
        Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)),
      );
    });

  const live = (
    start: SessionStart,
    host: DriverHost,
    posture: NonNullable<ReturnType<typeof postureOf>>,
    session: Parameters<typeof opened>[2],
  ) =>
    Effect.gen(function* () {
      const connection = yield* server.start(start.folder, {
        ...(start.skills?.length ? { skills: start.skills } : {}),
        ...(start.untrustedFolder ? { untrustedFolder: true as const } : {}),
      });
      // Read from before the session exists, so none of its events is missed.
      const raw = yield* Effect.acquireRelease(
        Queue.bounded<unknown, Cause.Done>(256),
        Queue.shutdown,
      );
      const connected = yield* Deferred.make<void, EngineStartFailed>();
      const notConnected = (report: string) =>
        Deferred.fail(
          connected,
          new EngineStartFailed({ message: "OpenCode didn't start", detail: { report } }),
        );
      yield* connection.events.pipe(
        Stream.runForEach((event) =>
          Schema.is(Wire.Envelope)(event) && event.type === "server.connected"
            ? Deferred.succeed(connected, undefined)
            : Queue.offer(raw, event),
        ),
        // A stream that closes before it opened fails the start; after, its end is the session's.
        Effect.ensuring(Effect.andThen(notConnected("its event stream closed"), Queue.end(raw))),
        Effect.forkScoped,
      );
      yield* Effect.raceFirst(
        Deferred.await(connected),
        connection.exited.pipe(
          Effect.flatMap((how) =>
            notConnected(how).pipe(Effect.andThen(Deferred.await(connected))),
          ),
        ),
      ).pipe(
        Effect.timeoutOrElse({
          duration: "60 seconds",
          orElse: () =>
            Effect.fail(
              new EngineStartFailed({
                message: "OpenCode didn't start",
                detail: { report: "its event stream didn't open within a minute" },
              }),
            ),
        }),
      );
      if (start.endpoint)
        yield* call(
          connection,
          "PUT",
          `/api/experimental/mcp/${MATTER_SERVER}?${located(start.folder)}`,
          {
            config: {
              type: "remote",
              url: start.endpoint.url,
              // OpenCode lists Matter's tools again on MCP's notification.
              headers: {
                Authorization: `Bearer ${start.endpoint.token}`,
                [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
              },
              oauth: false,
              // Code Mode reports only execute: quark calls would lose their own row and card.
              codemode: false,
            },
          },
          Done,
        ).pipe(refusedAs("OpenCode didn't take Matter's tools"));
      const { models, servers } = yield* offered(connection, start.folder);
      const rules = yield* rulesIn(connection, start.folder, posture);
      const made = yield* session(connection, rules, posture.agent);
      const root = made.info.id;
      // A session taken up again runs on the person's choice, as a new one starts on it.
      const wanted = chosenModel(start.choices).model;
      const running = made.info.model;
      const model =
        wanted &&
        !made.fresh &&
        (wanted.id !== running?.id ||
          wanted.providerID !== running.providerID ||
          (wanted.variant ?? DEFAULT_CHOICE) !== (running.variant ?? DEFAULT_CHOICE))
          ? yield* call(
              connection,
              "POST",
              `/api/session/${root}/model`,
              { model: wanted },
              Done,
            ).pipe(refusedAs("OpenCode didn't take the model"), Effect.as(wanted))
          : running;
      // Fresh sessions may name no model. Ask OpenCode once at open when
      // neither the person nor the session named one.
      const own = wanted
        ? undefined
        : running
          ? modelValue(running)
          : yield* ownModel(connection, start.folder);
      const windows = new Map(models.map((model) => [modelValue(model), model.limit.context]));
      const chosen = wanted ? modelValue(wanted) : model ? modelValue(model) : own;
      const table = yield* Ref.make<Table>({
        ...tableOf(
          root,
          made.ended,
          windows,
          servers,
          start.folder,
          new Map(models.map((model) => [modelValue(model), model.name])),
        ),
        ...(chosen ? { model: chosen } : {}),
      });
      // What the session runs on, as OpenCode says it.
      const catalogue = yield* Ref.make(
        catalogueOf(
          models,
          model ? modelValue(model) : undefined,
          model?.variant ?? DEFAULT_CHOICE,
          start.mode,
          own,
        ),
      );
      const events = yield* Effect.acquireRelease(
        Queue.bounded<EngineEvent, EngineEnded>(256),
        Queue.shutdown,
      );
      const prompts = yield* Ref.make(
        new Map<string, Deferred.Deferred<void, EngineRefused | EngineEnded>>(),
      );
      const steers = yield* Ref.make(new Map<string, Deferred.Deferred<SteerOutcome>>());
      /** What Matter sends into OpenCode's inbox and Stop take turns, so Stop
       * never takes back a message before OpenCode could hold it: it waits
       * for what is being sent to be answered. A steer that comes to its turn
       * after a Stop isn't sent (`stops` counts them). */
      const inboxLane = yield* Semaphore.make(1);
      const stops = yield* Ref.make(0);
      /** The compaction Matter asked for, until it ends. */
      const compaction = yield* Ref.make<
        Deferred.Deferred<void, CompactFailed | EngineEnded> | undefined
      >(undefined);
      const requests = yield* FiberMap.make<string>();
      const asked = yield* Ref.make(new Map<string, { session: string; call?: string }>());

      const withdraw = (
        pick: (request: { session: string; call?: string }, id: string) => boolean,
      ) =>
        Effect.gen(function* () {
          const now = yield* Ref.get(asked);
          for (const [id, request] of now)
            if (pick(request, id)) yield* FiberMap.remove(requests, id);
          yield* Ref.update(
            asked,
            (all) => new Map([...all].filter(([id, request]) => !pick(request, id))),
          );
        });

      const request = <A>(
        id: string,
        of: { session: string; call?: string },
        answer: Effect.Effect<A>,
      ) =>
        Effect.gen(function* () {
          yield* Ref.update(asked, (all) => new Map(all).set(id, of));
          yield* FiberMap.run(
            requests,
            id,
            answer.pipe(
              Effect.ensuring(
                Ref.update(asked, (all) => {
                  const left = new Map(all);
                  left.delete(id);
                  return left;
                }),
              ),
            ),
          );
        });

      // A reply OpenCode no longer waits for finds its request gone: nothing to do.
      const quietly = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.ignoreCause(effect, { log: "Debug" });

      const perform = (action: Exclude<Action, { kind: "interrupt" }>): Effect.Effect<void> => {
        switch (action.kind) {
          case "started":
          case "dropped":
            return Ref.modify(prompts, (all) => {
              const left = new Map(all);
              left.delete(action.inbox);
              return [all.get(action.inbox), left] as const;
            }).pipe(
              Effect.flatMap((done) =>
                done === undefined
                  ? Effect.void
                  : action.kind === "started"
                    ? Deferred.succeed(done, undefined)
                    : Deferred.fail(
                        done,
                        new EngineRefused({ message: "OpenCode took the message back" }),
                      ),
              ),
              Effect.asVoid,
            );
          case "steered":
            return Ref.modify(steers, (all) => {
              const left = new Map(all);
              left.delete(action.inbox);
              return [all.get(action.inbox), left] as const;
            }).pipe(
              Effect.flatMap((done) =>
                done === undefined ? Effect.void : Deferred.succeed(done, action.outcome),
              ),
              Effect.asVoid,
            );
          case "compacted":
            return Ref.getAndSet(compaction, undefined).pipe(
              Effect.flatMap((done) =>
                done === undefined
                  ? Effect.void
                  : action.failed === undefined
                    ? Deferred.succeed(done, undefined)
                    : Deferred.fail(
                        done,
                        new CompactFailed({
                          message: "OpenCode didn't compact the conversation",
                          detail: { report: action.failed },
                        }),
                      ),
              ),
              Effect.asVoid,
            );
          case "approve": {
            const { session, request: asking } = action;
            return request(
              asking.id,
              { session, ...(asking.call ? { call: asking.call } : {}) },
              host
                .approve(asking)
                .pipe(
                  Effect.flatMap((answer) =>
                    quietly(
                      call(
                        connection,
                        "POST",
                        `/api/session/${session}/permission/${asking.id}/reply`,
                        replyOf(answer),
                        Done,
                      ),
                    ),
                  ),
                ),
            );
          }
          case "ask": {
            const { session, question } = action;
            return request(
              question.id,
              { session },
              host.ask(question).pipe(
                Effect.flatMap((reply) => {
                  const form = `/api/session/${session}/form/${question.id}`;
                  const told = formReply(form, reply);
                  return call(connection, told.method, told.path, told.body, Done).pipe(
                    Effect.catchTag("Refused", (refused) =>
                      told.method === "POST"
                        ? afterRefusedAnswer(
                            form,
                            refused,
                            (path) => call(connection, "DELETE", path, undefined, Done),
                            failureAccount,
                          ).pipe(
                            Effect.flatMap((notice) =>
                              notice ? Queue.offer(events, notice) : Effect.void,
                            ),
                          )
                        : Effect.void,
                    ),
                    quietly,
                  );
                }),
              ),
            );
          }
          case "refuse-form":
            return quietly(
              call(
                connection,
                "DELETE",
                `/api/session/${action.session}/form/${action.form}`,
                undefined,
                Done,
              ),
            );
          case "withdraw":
            return withdraw((_, id) => id === action.id);
          case "withdraw-call":
            return withdraw((of) => of.call === action.call);
          case "withdraw-session":
            return withdraw((of) => of.session === action.session);
          case "track":
            return connection.track;
        }
      };

      const emit = (step: { events: readonly EngineEvent[] }) =>
        Effect.forEach(step.events, (event) => Queue.offer(events, event), { discard: true });

      /** OpenCode's next event: what Matter hears of it, then what it asks. */
      const handle = (event: unknown) =>
        Effect.gen(function* () {
          const envelope = Schema.decodeUnknownOption(Wire.Envelope)(event);
          if (Option.isNone(envelope) || !Wire.reads(envelope.value.type)) return;
          const decoded = Schema.decodeUnknownOption(Wire.Event)(event);
          if (Option.isNone(decoded))
            return yield* Effect.fail(
              `OpenCode sent a ${envelope.value.type} event Matter can't read`,
            );
          const next = yield* Ref.modify(table, (now) => {
            const moved = step(now, decoded.value);
            return [moved, moved.table] as const;
          });
          // End the native retry before the failed turn frees the next prompt.
          // A failed interrupt ends the connection through the stream's failure path.
          for (const action of next.actions)
            if (action.kind === "interrupt")
              yield* call(
                connection,
                "POST",
                `/api/session/${action.session}/interrupt`,
                undefined,
                Done,
              ).pipe(Effect.mapError(failureAccount));
          yield* emit(next);
          for (const action of next.actions)
            if (action.kind !== "interrupt") yield* perform(action);
        });

      /** The engine ended without Matter ending it: the turn it cut short, then the stream's end. */
      const ended = (report: string) =>
        Effect.gen(function* () {
          const short = yield* Ref.modify(table, (now) => {
            const moved = cutShort(now, report);
            return [moved, moved.table] as const;
          });
          yield* emit(short);
          const failure = new EngineEnded({ message: "OpenCode stopped", detail: { report } });
          for (const done of (yield* Ref.get(prompts)).values())
            yield* Deferred.fail(done, failure);
          // A steer it never said anything of: what became of it is unknown.
          const unknown: SteerOutcome = { kind: "unknown" };
          for (const done of (yield* Ref.get(steers)).values())
            yield* Deferred.succeed(done, unknown);
          const compactingNow = yield* Ref.getAndSet(compaction, undefined);
          if (compactingNow) yield* Deferred.fail(compactingNow, failure);
          yield* FiberMap.clear(requests);
          yield* Queue.fail(events, failure);
        });

      yield* Stream.fromQueue(raw).pipe(
        Stream.runForEach(handle),
        Effect.matchEffect({
          onFailure: (report) => ended(report),
          onSuccess: () =>
            connection.exited.pipe(
              Effect.timeoutOption("2 seconds"),
              Effect.flatMap((how) =>
                ended(
                  Option.match(how, {
                    onNone: () => "its event stream closed",
                    onSome: (how) => `OpenCode's server: ${how}`,
                  }),
                ),
              ),
            ),
        }),
        Effect.forkScoped,
      );

      const sessionCall = <A, E>(effect: Effect.Effect<A, E | Failure>, message: string) =>
        effect.pipe(refusedAs(message));

      const prompt: DriverSession["prompt"] = (input) =>
        Effect.gen(function* () {
          const inbox = inboxId();
          const done = yield* Deferred.make<void, EngineRefused | EngineEnded>();
          yield* Ref.update(prompts, (all) => new Map(all).set(inbox, done));
          // A compaction asked for and not yet heard of counts as running:
          // a steer would overtake it.
          const before = yield* Ref.get(table);
          const idle = before.turn.kind === "idle" && before.compaction === undefined;
          yield* Ref.update(table, (now) => sent(now, inbox, input.turn));
          const taken = yield* call(
            connection,
            "POST",
            `/api/session/${root}/prompt`,
            // With nothing running, it goes with what OpenCode holds for the
            // next step, as its plan agent's "Plan mode" reminder: queued
            // behind that, the model would answer the reminder alone first.
            promptBody(inbox, input.input, idle ? "steer" : "queue"),
            Done,
          ).pipe(
            Semaphore.withPermits(inboxLane, 1),
            Effect.catchTag("Refused", (refused) =>
              Effect.gen(function* () {
                yield* Ref.update(table, (now) => unsent(now, inbox));
                yield* perform({ kind: "dropped", inbox });
                return yield* new EngineRefused({
                  message: "OpenCode didn't take the message",
                  detail: { report: refused.report },
                });
              }),
            ),
            Effect.exit,
          );
          if (Exit.isFailure(taken)) return yield* taken;
          return yield* Deferred.await(done);
        });

      /** OpenCode holds the message for the running execution's next step; its
       * delivery or cancellation says what became of it (`opencode-events.ts`). */
      const steer: NonNullable<DriverSession["steer"]> = (input) =>
        Effect.gen(function* () {
          const inbox = inboxId();
          const done = yield* Deferred.make<SteerOutcome>();
          const asked = yield* Ref.get(stops);
          yield* Ref.update(steers, (all) => new Map(all).set(inbox, done));
          yield* Ref.update(table, (now) => steering(now, inbox, input.message));
          const failed = yield* Effect.gen(function* () {
            // A Stop came first: the turn it was for is going, and nothing was sent.
            if ((yield* Ref.get(stops)) !== asked) return "not-taken" as const;
            return yield* call(
              connection,
              "POST",
              `/api/session/${root}/prompt`,
              promptBody(inbox, input.input, "steer"),
              Done,
            ).pipe(
              Effect.as(undefined),
              // Refused, OpenCode never held it; unanswered or unread, it may have.
              Effect.catch((error) =>
                Effect.succeed(
                  error._tag === "Refused" ? ("not-taken" as const) : ("unknown" as const),
                ),
              ),
            );
          }).pipe(Semaphore.withPermits(inboxLane, 1));
          if (failed) {
            yield* Ref.update(table, (now) => unsteered(now, inbox));
            yield* perform({ kind: "steered", inbox, outcome: { kind: failed } });
          } else if (input.held && !(yield* Deferred.isDone(done))) yield* input.held;
          return yield* Deferred.await(done);
        });

      /** OpenCode's manual compaction, between turns: it answers once the
       * compaction has ended. */
      const compact: NonNullable<DriverSession["compact"]> = Effect.gen(function* () {
        const now = yield* Ref.get(table);
        if (now.turn.kind !== "idle" || (yield* Ref.get(compaction)))
          return yield* new EngineBusy({ message: "OpenCode compacts between turns" });
        const inbox = inboxId();
        const done = yield* Deferred.make<void, CompactFailed | EngineEnded>();
        yield* Ref.set(compaction, done);
        yield* Ref.update(table, (now) => compacting(now, inbox));
        yield* call(
          connection,
          "POST",
          `/api/session/${root}/compact`,
          { id: inbox, delivery: "queue" },
          Done,
        ).pipe(
          Effect.catch((error) =>
            Effect.andThen(
              Effect.andThen(
                Ref.update(table, (now) => compacting(now, undefined)),
                Ref.set(compaction, undefined),
              ),
              Effect.fail(
                error._tag === "ENGINE_ENDED"
                  ? error
                  : new CompactFailed({
                      message: "OpenCode didn't compact the conversation",
                      detail: {
                        report: error._tag === "Refused" ? error.report : failureAccount(error),
                      },
                    }),
              ),
            ),
          ),
        );
        return yield* Deferred.await(done);
      });

      /** In the inbox's lane, after what was being sent was answered. OpenCode
       * running a steer as a turn of its own before answering it would have
       * that turn stopped too: it was sent into the turn Stop was for. */
      const stopping = Effect.gen(function* () {
        const now = yield* Ref.get(table);
        // A steer waiting for a step is taken back: OpenCode would otherwise
        // run it next, after the stop. Its cancellation, or its delivery if it
        // came first, says what became of it; OpenCode answers taking back
        // one it no longer holds as done.
        for (const inbox of now.steers.keys())
          yield* call(
            connection,
            "DELETE",
            `/api/session/${root}/inbox/${inbox}`,
            undefined,
            Done,
          ).pipe(Effect.catchTag("Refused", () => Effect.void));
        // A message no turn took yet is taken back, then the turns stop: a
        // subagent's too, which the root's stopping leaves running.
        for (const inbox of now.prompts.keys())
          yield* call(
            connection,
            "DELETE",
            `/api/session/${root}/inbox/${inbox}`,
            undefined,
            Done,
          ).pipe(
            Effect.flatMap(() => perform({ kind: "dropped", inbox })),
            Effect.catchTag("Refused", () => Effect.void),
          );
        yield* sessionCall(
          call(connection, "POST", `/api/session/${root}/interrupt`, undefined, Done),
          "OpenCode didn't stop",
        );
        // Then each subagent running, read again after every stop: one that
        // started meanwhile, a subagent's own too, is stopped as well.
        const stopped = new Set<string>();
        for (let round = 0; round < STOP_ROUNDS; round++) {
          const left = [...(yield* Ref.get(table)).running].filter((child) => !stopped.has(child));
          if (!left.length) return;
          for (const child of left) {
            stopped.add(child);
            yield* quietly(
              call(connection, "POST", `/api/session/${child}/interrupt`, undefined, Done),
            );
          }
        }
      });
      const interrupt: DriverSession["interrupt"] = Ref.update(stops, (count) => count + 1).pipe(
        Effect.andThen(stopping.pipe(Semaphore.withPermits(inboxLane, 1))),
      );

      const setMode: DriverSession["setMode"] = (mode) =>
        Effect.gen(function* () {
          const posture = postureOf(mode);
          if (!posture)
            return yield* new ModeRefused({ message: `OpenCode has no mode "${mode}"` });
          const refused = refusing(
            (refused) =>
              new ModeRefused({
                message: "OpenCode didn't take the mode",
                detail: { report: refused.report },
              }),
          );
          const rules = yield* rulesIn(connection, start.folder, posture).pipe(refused);
          yield* settle(connection, root, rules, posture.agent).pipe(refused);
          // Subagents copied the old rules as they started; a mode one of them
          // didn't take isn't the session's.
          for (const child of (yield* Ref.get(table)).subagents.keys())
            yield* call(
              connection,
              "PATCH",
              `/api/session/${child}`,
              { permissions: rules },
              Done,
            ).pipe(refused);
          yield* Ref.update(catalogue, (now) => ({ ...now, mode }));
        });

      const setOption: DriverSession["setOption"] = ({ id, value }) =>
        Effect.gen(function* () {
          const now = yield* Ref.get(catalogue);
          const option = now.options.find((each) => each.id === id);
          if (!(option && offers(option.values, value)))
            return yield* new OptionRefused({ message: `OpenCode has no ${id} "${value}"` });
          const model = id === MODEL_OPTION ? value : current(now, MODEL_OPTION);
          const variant = id === EFFORT_OPTION ? value : current(now, EFFORT_OPTION);
          const ref =
            model === DEFAULT_CHOICE
              ? (yield* call(
                  connection,
                  "GET",
                  `/api/model/default?${located(start.folder)}`,
                  undefined,
                  Wire.DefaultModel,
                ).pipe(refusedAs("OpenCode has no default model"))).data
              : modelRef(model);
          if (ref === null)
            return yield* new OptionRefused({ message: "OpenCode has no default model" });
          if (!ref)
            return yield* new OptionRefused({ message: `OpenCode has no model "${model}"` });
          yield* call(
            connection,
            "POST",
            `/api/session/${root}/model`,
            { model: modelRef(modelValue(ref), variant) },
            Done,
          ).pipe(
            Effect.catchTag("Refused", (refused) =>
              Effect.fail(
                new OptionRefused({
                  message: "OpenCode didn't take the choice",
                  detail: { report: refused.report },
                }),
              ),
            ),
          );
          yield* Ref.set(
            catalogue,
            catalogueOf(
              models,
              model === DEFAULT_CHOICE ? undefined : model,
              variant,
              now.mode,
              own,
            ),
          );
        });

      const stopSubagent: NonNullable<DriverSession["stopSubagent"]> = (callId) =>
        Effect.gen(function* () {
          const now = yield* Ref.get(table);
          const child = [...now.subagents].find(([, of]) => of === callId)?.[0];
          if (child === undefined || !now.running.has(child))
            return yield* new SubagentNotStoppable({ message: "That subagent isn't running" });
          yield* sessionCall(
            call(connection, "POST", `/api/session/${child}/interrupt`, undefined, Done),
            "OpenCode didn't stop the subagent",
          );
          return { told: false };
        });

      return {
        id: root,
        fresh: made.fresh,
        events: Stream.fromQueue(events),
        catalogue: Ref.get(catalogue),
        prompt,
        interrupt,
        setMode,
        setOption,
        steer,
        compact,
        stopSubagent,
      } satisfies DriverSession;
    });

  const scratch = <A, E>(
    folder: string,
    use: (connection: Connection) => Effect.Effect<A, E | Failure>,
  ) => Effect.scoped(server.start(folder).pipe(Effect.flatMap(use), refusedAs("OpenCode said no")));

  const driver: EngineDriver = {
    engine: "opencode",
    generate: opencodeGenerate(server),
    modes: ENGINE_MODES.map((mode) => mode.id),
    declineNotes: true,
    questionNotes: false,
    // Its own switch for the folder's configuration (`OpenCodeServer.start`).
    untrustedFolders: true,
    identity: scratch(homedir(), (connection) =>
      call(connection, "GET", "/api/integration", undefined, Wire.Integrations).pipe(
        Effect.map(({ data }) => {
          const names = data.filter((each) => each.connections.length).map((each) => each.name);
          // OpenCode runs on its free models with nobody signed in.
          return { signedIn: true, ...(names.length ? { label: names.join(", ") } : {}) };
        }),
      ),
    ),
    catalogue: ({ folder, mode }) =>
      postureOf(mode)
        ? scratch(folder, (connection) =>
            Effect.all([offered(connection, folder), ownModel(connection, folder)]).pipe(
              Effect.map(([{ models }, own]) =>
                catalogueOf(models, undefined, DEFAULT_CHOICE, mode, own),
              ),
            ),
          )
        : Effect.fail(new ModeRefused({ message: `OpenCode has no mode "${mode}"` })),
    open,
    fork,
  };
  return driver;
});

const current = (catalogue: Catalogue, id: string) =>
  catalogue.options.find((each) => each.id === id)?.current ?? DEFAULT_CHOICE;

/** The model a session starts on: the person's choice, or OpenCode's default. */
function chosenModel(choices: SessionStart["choices"]) {
  const model = choices[MODEL_OPTION];
  const ref =
    model && model !== DEFAULT_CHOICE ? modelRef(model, choices[EFFORT_OPTION]) : undefined;
  return ref ? { model: ref } : {};
}

/** Builds the driver with the program it runs and the process owner supplied by Matter. */
export const makeOpenCodeDriver = Effect.fn("OpenCode.make")(function* (config: {
  readonly binary: string;
  /** The version of the program it runs, as that program said it. */
  readonly version: string;
  readonly env: Readonly<Record<string, string>>;
}) {
  const launcher = yield* EngineLauncher;
  return yield* driverFromServer.pipe(
    Effect.provide(
      serverLayer({ command: config.binary, args: [], version: config.version }, config.env).pipe(
        Layer.provide(Layer.succeed(EngineLauncher, launcher)),
      ),
    ),
  );
});

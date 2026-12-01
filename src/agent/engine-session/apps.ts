import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type { Entry } from "../../home/transcript.ts";
import { agentEngineName } from "../../sdk/agents.ts";
import type { AppTool, DriverSession } from "../drivers/engine.ts";
import type { EngineId } from "../engines.ts";
import { engineSpec } from "../engines.ts";
import type { AppBinding, AppCallAnswer, AppDocument, UnderCall } from "../protocol.ts";
import type { makeSessionAsks } from "./asks.ts";
import type { Live } from "./connection.ts";
import { failure, type SessionError } from "./failures.ts";

interface Port {
  readonly engine: EngineId;
  readonly scope: Scope.Scope;
  readonly live: Effect.Effect<Pick<Live, "session" | "mode"> | undefined>;
  readonly closed: Effect.Effect<boolean>;
  readonly asks: Effect.Success<ReturnType<typeof makeSessionAsks>>;
  open: Effect.Effect<void, SessionError>;
  lane<A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E>;
  showAgain(shown: UnderCall): Effect.Effect<boolean, SessionError>;
  showAsRow(shown: UnderCall): Effect.Effect<void, SessionError>;
  latest(id: string): Effect.Effect<Entry | undefined>;
}
export const makeSessionApps = Effect.fn("SessionApps.make")(function* (port: Port) {
  // Registered before any wait: closing a frame also closes a call still connecting.
  const frames = yield* Ref.make<
    ReadonlyMap<string, { scope: Scope.Closeable; closed: Deferred.Deferred<void> }>
  >(new Map());
  const apps = Effect.fn("SessionApps.apps")(function* (session: DriverSession) {
    if (!session.mcpApps)
      return yield* failure("APP_UNAVAILABLE", "This engine cannot open MCP apps");
    return session.mcpApps;
  });
  /** The engine's session, connecting for it when it rests. */
  const connected = Effect.fn("SessionApps.connected")(function* () {
    yield* port.open;
    const live = yield* port.live;
    if (!live)
      return yield* failure("APP_UNAVAILABLE", "The conversation's engine isn't running.", {
        guidance: "Open the conversation's engine, then try again.",
      });
    return live.session;
  });
  /** What main shows under a call of this session's engine, which its
   * driver joins to the call; a session that ended has no call to join. */
  const underCall = Effect.fn("SessionApps.underCall")(function* (shown: UnderCall) {
    // In the lane, after what the engine reported before: a card already
    // drawn under a call or as a row shows
    // again there, the engine that paired them rested or not; anything else
    // waits for an engine to pair it, or shows as a row of its own where no
    // engine named the call and this one has no `underCall` to pair it.
    yield* port.lane(
      Effect.gen(function* () {
        if ((yield* port.closed) || (yield* port.showAgain(shown))) return;
        const under = (yield* port.live)?.session.underCall;
        if (under) yield* under(shown);
        // A call an engine named on its request is a joining engine's. Only
        // a call no engine named, with no join here, is a row of its own:
        // one placement per call.
        else if (!shown.call) yield* port.showAsRow(shown);
      }),
    );
  });
  /** The document of the app call `call` showed, for the person: read
   * through the engine and session the call ran in, from the server it ran
   * against, and bound to all three; refused, coded, once any of them is
   * another. */
  const appDocument = Effect.fn("SessionApps.appDocument")(function* (
    call: string,
  ): Effect.fn.Return<AppDocument, SessionError> {
    const entry = yield* port.latest(call);
    if (entry?.kind !== "tool" || !entry.app)
      return yield* failure("APP_UNKNOWN", "This call shows no app here.");
    const { app } = entry;
    if (entry.engine !== port.engine)
      return yield* failure(
        "APP_ENGINE_CHANGED",
        `${agentEngineName(entry.engine)} showed this app, and the conversation is on ${agentEngineName(port.engine)} now.`,
        {
          guidance: `Switch the conversation back to ${agentEngineName(entry.engine)} to use it.`,
        },
      );
    const session = yield* connected();
    if (session.id !== app.session)
      return yield* failure("APP_SESSION_CHANGED", "This app was shown in an earlier session.", {
        guidance: "Ask the agent to show it again.",
      });
    const api = yield* apps(session);
    // Read first: the engine's word on who the server is comes once it runs.
    const resource = yield* api.readResource(app.server, app.resource);
    const identity = yield* api.serverIdentity(app.server);
    if (identity.digest !== app.digest)
      return yield* failure(
        "APP_SERVER_CHANGED",
        `${app.server} changed since it showed this app.`,
        { guidance: "Ask the agent to show it again." },
      );
    return {
      app: {
        engine: port.engine,
        session: session.id,
        server: app.server,
        identity,
        call: entry.id,
      },
      resource,
    };
  });
  /** Whether the conversation's mode lets its app run `tool`: one its server
   * marks read-only goes; in the read-only mode (Plan) another is refused;
   * otherwise it goes when the person let the server's apps change things
   * unasked, or decides on the approval card, which a conversation working
   * on its own answers itself, and which is refused while one of the app's
   * calls already waits on it. Says whether they chose Always allow. */
  const appAllows = Effect.fn("SessionApps.appAllows")(function* (
    app: AppBinding,
    tool: AppTool,
    args: Record<string, unknown>,
    unasked: boolean,
  ) {
    if (tool.readOnly) return false;
    const live = yield* port.live;
    if (live && (yield* Ref.get(live.mode)) === engineSpec(port.engine).readOnlyMode)
      return yield* failure(
        "APP_TOOL_REFUSED",
        `${app.server}'s app can't run ${tool.name} while the conversation only plans.`,
        { guidance: "It runs once the conversation leaves Plan." },
      );
    if (unasked) return false;
    const answer = yield* port.asks.appPermission(
      app.server,
      {
        id: randomUUID(),
        title: `Run ${app.server}'s ${tool.title ?? tool.name}?`,
        server: app.server,
        // App arguments are JSON, as the boundary decoded them: they stringify.
        // @effect-diagnostics-next-line globalJsonInEffect:off
        input: JSON.stringify(args, null, 2),
        options: [
          { id: "allow", name: "Allow once", kind: "allow_once" },
          { id: "allow-always", name: `Always allow ${app.server}'s app`, kind: "allow_always" },
          { id: "deny", name: "Decline", kind: "reject_once" },
        ],
      },
      app.call,
    );
    if ("cancelled" in answer || (answer.option !== "allow" && answer.option !== "allow-always"))
      return yield* failure(
        "APP_TOOL_DECLINED",
        `The person didn't let ${app.server}'s app run ${tool.name}.`,
      );
    return answer.option === "allow-always";
  });
  /** An app's call of a tool of its own server, through the engine and
   * session its document was read with: refused once either changed, and
   * under the conversation's mode, as the agent's own calls are. `unasked`:
   * the person let this server's apps change things without asking. Its card
   * goes when the document's frame closes (`appClosed`). */
  const appCall = Effect.fn("SessionApps.appCall")(function* (
    document: string,
    app: AppBinding,
    name: string,
    args: Record<string, unknown>,
    unasked: boolean,
  ): Effect.fn.Return<AppCallAnswer, SessionError> {
    let frame = (yield* Ref.get(frames)).get(document);
    if (!frame) {
      frame = { scope: yield* Scope.fork(port.scope), closed: yield* Deferred.make<void>() };
      const created = frame;
      yield* Ref.update(frames, (current) => new Map(current).set(document, created));
    }
    const work = Effect.gen(function* () {
      if (app.engine !== port.engine)
        return yield* failure("APP_ENGINE_CHANGED", "The conversation moved to another engine.", {
          guidance: "Open the app again, through the engine the conversation has now.",
        });
      const session = yield* connected();
      if (session.id !== app.session)
        return yield* failure("APP_SESSION_CHANGED", "The engine started another session.", {
          guidance: "Open the app again, through the session the engine has now.",
        });
      const api = yield* apps(session);
      let allowedFromNow = false;
      const result = yield* api.callTool(app.server, app.identity.digest, name, args, (tool) =>
        appAllows(app, tool, args, unasked).pipe(
          Effect.tap((allowed) =>
            Effect.sync(() => {
              allowedFromNow = allowed;
            }),
          ),
        ),
      );
      return { result, ...(allowedFromNow ? { unasked: true as const } : {}) };
    });
    // Closing the frame refuses the caller after the request's finalizers removed its card.
    const owned = frame;
    return yield* Effect.acquireUseRelease(
      work.pipe(Effect.forkIn(owned.scope)),
      (fiber) => Fiber.join(fiber),
      Fiber.interrupt,
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause) && (yield* Deferred.isDone(owned.closed)))
            return yield* failure(
              "APP_CLOSED",
              `${app.server}'s app closed before the person answered.`,
            );
          return yield* Effect.failCause(cause);
        }),
      ),
    );
  });
  /** The frame of an app's document closed: a call of it still waiting on
   * its card is refused, and the card goes. */
  const appClosed = Effect.fn("SessionApps.appClosed")(function* (document: string) {
    const frame = (yield* Ref.get(frames)).get(document);
    if (!frame) return;
    yield* Deferred.succeed(frame.closed, undefined);
    yield* Scope.close(frame.scope, Exit.void);
    yield* Ref.update(
      frames,
      (current) => new Map([...current].filter(([key]) => key !== document)),
    );
  });
  return { underCall, appDocument, appCall, appClosed };
});

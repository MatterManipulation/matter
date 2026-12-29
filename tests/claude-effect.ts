import { AsyncLocalStorage } from "node:async_hooks";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  AppTool,
  DriverHost,
  DriverSession,
  EngineDriver,
  EngineEvent,
  InputPart,
  QuestionReply,
  QuestionRequest,
  SessionStart,
  Speaker,
  SteerOutcome,
} from "../src/agent/drivers/engine.ts";
import { EngineEnded } from "../src/agent/drivers/engine.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { fakeHost } from "./fake-engine.ts";

type Runner = <A, E, R extends Scope.Scope = never>(
  effect: Effect.Effect<A, E, R>,
  signal?: AbortSignal,
) => Promise<A>;
const runners = new AsyncLocalStorage<Runner>();
export const run = <A, E, R extends Scope.Scope = never>(
  effect: Effect.Effect<A, E, R>,
  signal?: AbortSignal,
): Promise<A> => {
  const runner = runners.getStore();
  if (!runner) throw new Error("An Effect test owns every Claude operation");
  const promise = runner(effect, signal);
  promise.catch(() => {});
  return promise;
};
let boundaries: Promise<unknown>[] = [];
function sdkBoundary(promise: Promise<unknown>) {
  boundaries.push(promise);
}
/** Waits for inputs already handed to the SDK, whose async iterator acknowledges
 * each write. Stream frames have their own acknowledgement in fakeEngine.say. */
export async function flushSdk() {
  await Promise.all(boundaries.splice(0));
  await run(Effect.yieldNow);
}
export function effectTest(name: string, body: () => Promise<unknown>) {
  it.effect(name, () =>
    Effect.gen(function* () {
      boundaries = [];
      const fibers = yield* FiberMap.make<number>();
      const start = yield* FiberMap.runtimePromise(fibers)<Scope.Scope>();
      let id = 0;
      yield* Effect.promise(() =>
        runners.run((effect, signal) => start(++id, effect, { signal }), body),
      );
    }),
  );
}
export interface TestHost {
  event(event: EngineEvent): void;
  ended(report: string): void;
  approve(request: ApprovalRequest, signal: AbortSignal): Promise<ApprovalAnswer>;
  ask(request: QuestionRequest, signal: AbortSignal): Promise<QuestionReply>;
}
const request = <A>(body: (signal: AbortSignal) => Promise<A>) => Effect.promise(body);
/** A start as these tests give it: a signal of its own, and what it goes on from. */
type TestStart = Omit<SessionStart, "resume"> & {
  signal?: AbortSignal;
  from?:
    | { kind: "resume"; session: string }
    | { kind: "fork"; session: string; at: string; ephemeral?: true };
};

export function testDriver(
  driver: EngineDriver,
  writes: { written: unknown[]; waitWritten(count: number): Promise<unknown> },
) {
  return {
    identity: (signal?: AbortSignal) => run(driver.identity, signal),
    open: async (start: TestStart, host: TestHost) => {
      if (start.signal?.aborted) throw new EngineEnded({ message: "The start was let go of" });
      const scope = await run(Scope.fork(await run(Effect.scope)));
      const actual: DriverHost = fakeHost({
        approve: (ask) => request((signal) => host.approve(ask, signal)),
        ask: (ask) => request((signal) => host.ask(ask, signal)),
      });
      const { from: _from, signal: _signal, ...settings } = start;
      const input = settings;
      const open =
        start.from?.kind === "fork"
          ? driver.fork(
              {
                ...input,
                from: { ...start.from, folder: start.folder },
                ephemeral: start.from.ephemeral,
              },
              actual,
            )
          : driver.open({ ...input, resume: start.from?.session }, actual);
      const session = await run(open.pipe(Scope.provide(scope)), start.signal).catch(
        (cause: unknown) => {
          if (start.signal?.aborted) throw new EngineEnded({ message: "The start was let go of" });
          throw cause;
        },
      );
      void run(
        session.events.pipe(
          Stream.runForEach((event) => Effect.sync(() => host.event(event))),
          Effect.catchTag("ENGINE_ENDED", (error) =>
            Effect.sync(() => host.ended(String(error.detail?.report))),
          ),
        ),
      ).catch(() => {});
      return testSession(session, scope, writes);
    },
  };
}
function testSession(
  session: DriverSession,
  scope: Scope.Closeable,
  writes: { written: unknown[]; waitWritten(count: number): Promise<unknown> },
) {
  const apps = session.mcpApps;
  return {
    id: session.id,
    fresh: session.fresh,
    catalogue: () => Effect.runSync(session.catalogue),
    prompt: (input: InputPart[], turn: string, speaker: Speaker) => {
      sdkBoundary(writes.waitWritten(writes.written.length + 1));
      return run(session.prompt({ input, turn, speaker }));
    },
    steer: (
      input: InputPart[],
      message: string,
      speaker: Speaker,
      held?: () => void,
    ): Promise<SteerOutcome> =>
      run(session.steer({ input, message, speaker, held: held ? Effect.sync(held) : undefined })),
    interrupt: () => run(session.interrupt),
    setMode: (mode: string) => run(session.setMode(mode)),
    setOption: (id: string, value: string) => run(session.setOption({ id, value })),
    implement: (proposal: string, mode: string) =>
      run(session.implement ? session.implement(proposal, mode) : Effect.die("missing Implement")),
    compact: () => run(session.compact ?? Effect.die("missing Compact")),
    stopSubagent: (call: string) =>
      run(session.stopSubagent ? session.stopSubagent(call) : Effect.die("missing Stop subagent")),
    stopCommand: (call: string) =>
      run(session.stopCommand ? session.stopCommand(call) : Effect.die("missing Stop command")),
    underCall: (shown: Parameters<NonNullable<DriverSession["underCall"]>>[0]) =>
      run(session.underCall?.(shown) ?? Effect.void),
    close: (_reason: string) => run(Scope.close(scope, Exit.void)),
    /** Matter's tools, as the session reads and reconnects them; none without them. */
    matterTools: session.matterTools && {
      read: () => run(session.matterTools?.read ?? Effect.die("missing Matter's tools")),
      reconnect: () => run(session.matterTools?.reconnect ?? Effect.die("missing Matter's tools")),
    },
    readResource: (server: string, uri: string) =>
      run(apps ? apps.readResource(server, uri) : Effect.die("missing MCP Apps")),
    serverIdentity: (server: string) =>
      run(apps ? apps.serverIdentity(server) : Effect.die("missing MCP Apps")),
    callTool: (
      server: string,
      digest: string,
      name: string,
      args: Record<string, unknown>,
      allow: (tool: AppTool) => Promise<void>,
    ): Promise<JsonValue> =>
      run(
        apps
          ? apps.callTool(server, digest, name, args, (tool) =>
              Effect.tryPromise({ try: () => allow(tool), catch: (cause) => cause }),
            )
          : Effect.die("missing MCP Apps"),
      ),
  };
}

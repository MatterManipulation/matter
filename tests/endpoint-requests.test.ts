import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { expect } from "vitest";
import { Home } from "../src/home/home.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import { endpointOn } from "./endpoint-on.ts";
import { tempFolder } from "./temp-folder.ts";

// Matter's endpoint on a real socket: who it lets in before its routes are
// attached, how many requests it serves at once, and what a client leaving
// ends.

/** One JSON-RPC request to the endpoint, with `token`, as an agent sends it. */
const post = (url: string, token: string, message: object, signal?: AbortSignal) =>
  Effect.promise(() =>
    fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      ...(signal ? { signal } : {}),
    }).catch((error: unknown) => error as Error),
  );
const toolCall = (name: string, args: object = {}) => ({
  id: 1,
  method: "tools/call",
  params: { name, arguments: args },
});
/** A tool's result as the agent reads its first text. */
const textOf = (result: { content: { type: string; text?: string }[] }) =>
  JSON.parse(result.content[0]?.text ?? "null") as Record<string, unknown>;
/** A tool call's answer, as the agent reads it. */
const answerOf = (response: Response | Error) =>
  Effect.promise(async () => {
    if (response instanceof Error) throw response;
    return textOf(
      ((await response.json()) as { result: { content: { type: string; text?: string }[] } })
        .result,
    );
  });

const homeLayer = Layer.effect(
  Home,
  Effect.promise(() => tempFolder("endpoint")).pipe(Effect.map((path) => ({ path }))),
);

it.live(
  "before routes attach, a good token hears Matter is starting and a bad one is refused",
  () =>
    Effect.gen(function* () {
      const access = yield* EndpointAccess;
      const { url, agentToken } = yield* access.address;
      const starting = yield* post(url, agentToken, toolCall("matter_windows"));
      expect(starting).toMatchObject({ status: 200 });
      expect(yield* answerOf(starting)).toMatchObject({ ok: false, code: "MATTER_STARTING" });
      expect(yield* post(url, "0".repeat(64), toolCall("matter_windows"))).toMatchObject({
        status: 403,
      });
      const agent = { installation: "i-1", key: "helper" };
      const issued = yield* access.issue(agent);
      expect(yield* post(url, issued, toolCall("matter_windows"))).toMatchObject({ status: 200 });
      yield* access.revoke("i-1");
      expect(yield* post(url, issued, toolCall("matter_windows"))).toMatchObject({ status: 403 });
    }).pipe(Effect.provide(EndpointAccess.layer.pipe(Layer.provide(homeLayer)))),
);

it.live("once its routes have closed, as Matter quits, a request hears Matter is quitting", () =>
  Effect.gen(function* () {
    const access = yield* EndpointAccess;
    const { url, agentToken } = yield* access.address;
    const routes = yield* Scope.make();
    yield* access.attach(() => Effect.void).pipe(Scope.provide(routes));
    yield* Scope.close(routes, Exit.void);
    expect(yield* answerOf(yield* post(url, agentToken, toolCall("matter_windows")))).toMatchObject(
      { ok: false, code: "MATTER_QUITTING" },
    );
    const listing = yield* post(url, agentToken, { id: 2, method: "tools/list" });
    expect(listing).toMatchObject({ status: 503 });
  }).pipe(Effect.provide(EndpointAccess.layer.pipe(Layer.provide(homeLayer)))),
);

it.live("one agent's token is issued once however many open it at once, and revoked whole", () =>
  Effect.gen(function* () {
    const access = yield* EndpointAccess;
    const agent = { installation: "i-1", key: "helper" };
    const tokens = yield* Effect.all(
      Array.from({ length: 8 }, () => access.issue(agent)),
      { concurrency: "unbounded" },
    );
    expect(new Set(tokens).size).toBe(1);
    yield* access.revoke("i-1");
    for (const token of tokens) expect(yield* access.bearerOf(`Bearer ${token}`)).toBeUndefined();
  }).pipe(Effect.provide(EndpointAccess.layer.pipe(Layer.provide(homeLayer)))),
);

it.live(
  "the seventeenth request at once is answered busy, and none of the sixteen is disturbed",
  () =>
    Effect.gen(function* () {
      const entered = yield* Ref.make(0);
      const sixteen = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const layer = endpointOn({
        remove: ({ quark }) =>
          Ref.updateAndGet(entered, (count) => count + 1).pipe(
            Effect.tap((count) =>
              count === 16 ? Deferred.succeed(sixteen, undefined) : Effect.void,
            ),
            Effect.andThen(Deferred.await(release)),
            Effect.as({ ok: true as const, removed: quark }),
          ),
      });
      yield* Effect.gen(function* () {
        const { url, agentToken } = yield* (yield* EndpointAccess).address;
        const running = yield* Effect.forEach(
          Array.from({ length: 16 }, (_, index) => `q${index}`),
          (quark) =>
            post(url, agentToken, toolCall("matter_quark_remove", { quark })).pipe(
              Effect.flatMap(answerOf),
              Effect.forkScoped,
            ),
        );
        yield* Deferred.await(sixteen);
        expect(
          yield* answerOf(
            yield* post(url, agentToken, toolCall("matter_quark_remove", { quark: "x" })),
          ),
        ).toMatchObject({ ok: false, code: "MATTER_BUSY" });
        yield* Deferred.succeed(release, undefined);
        const answers = yield* Effect.forEach(running, Fiber.join);
        expect(answers).toEqual(
          Array.from({ length: 16 }, (_, index) => ({ removed: `q${index}` })),
        );
      }).pipe(Effect.provide(layer));
    }),
);

it.live("a client that disconnects interrupts its call, unless the call became a task", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const layer = endpointOn({
      remove: ({ quark }, { turns }) =>
        quark === "asks"
          ? Effect.sync(() => turns?.("asking")).pipe(
              Effect.andThen(Deferred.await(answer)),
              Effect.tap(() => Effect.sync(() => turns?.("confirmed"))),
              Effect.as({ ok: true as const, removed: quark }),
            )
          : Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            ),
    });
    yield* Effect.gen(function* () {
      const { url, agentToken } = yield* (yield* EndpointAccess).address;
      const controller = new AbortController();
      yield* post(
        url,
        agentToken,
        toolCall("matter_quark_remove", { quark: "hangs" }),
        controller.signal,
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      controller.abort();
      yield* Deferred.await(interrupted);

      const task = yield* answerOf(
        yield* post(url, agentToken, toolCall("matter_quark_remove", { quark: "asks" })),
      );
      expect(task).toMatchObject({ ok: true, status: "waiting" });
      const tasks = yield* Tasks;
      yield* Deferred.succeed(answer, undefined);
      yield* tasks.ended(String(task.task));
      expect(textOf(yield* tasks.status(String(task.task), MATTER_AGENT))).toEqual({
        removed: "asks",
      });
    }).pipe(Effect.provide(layer));
  }),
);

it.live("a Matter tool still running as the routes close is interrupted before they have", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const access = yield* EndpointAccess;
    const { path: home } = yield* Home;
    const routes = yield* Scope.make();
    yield* Layer.buildWithScope(
      endpointOn(
        {
          // Writing a quark's source, a call that never becomes a task.
          source: () =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
            ),
        },
        { access, home },
      ),
      routes,
    );
    const { url, agentToken } = yield* access.address;
    yield* post(url, agentToken, toolCall("matter_quark_source", { quark: "notes" })).pipe(
      Effect.forkScoped,
    );
    yield* Deferred.await(entered);
    // Matter quits: the routes close first, the listener stays to answer that it is going.
    yield* Scope.close(routes, Exit.void);
    expect(yield* Deferred.isDone(interrupted)).toBe(true);
  }).pipe(Effect.provide(EndpointAccess.layer.pipe(Layer.provideMerge(homeLayer)))),
);

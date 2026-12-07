import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import { AppServerChanged, type McpApps, mcpApp } from "../src/agent/drivers/engine.ts";
import { makeSessionApps } from "../src/agent/engine-session/apps.ts";
import { makeSessionAsks } from "../src/agent/engine-session/asks.ts";
import type { AgentAccess } from "../src/agent/engines.ts";
import type { AppBinding } from "../src/agent/protocol.ts";
import { toolEntryId } from "../src/agent/tool-calls.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { fakeEngine, fakeHost } from "./fake-engine.ts";
import { sessionHarness } from "./session-harness.ts";

const DOCUMENT = "d".repeat(32);
const digest = "a".repeat(64);
const appInfo = mcpApp("weather", digest, "ui://weather/forecast");
const apps = () => {
  const calls: unknown[] = [];
  const api: McpApps = {
    serverIdentity: () => Effect.succeed({ digest, declared: "your settings", reached: "node" }),
    readResource: (_server, uri) =>
      Effect.succeed({ uri, mimeType: "text/html;profile=mcp-app", text: "<p>Forecast</p>" }),
    callTool: (_server, identity, name, args, allow) =>
      Effect.gen(function* () {
        if (identity !== digest)
          return yield* Effect.fail(new AppServerChanged({ message: "Server changed" }));
        yield* allow({ name, title: "Refresh the forecast", readOnly: name === "forecast" });
        calls.push(["weather", name, args]);
        const result: JsonValue =
          name === "forecast"
            ? { content: [], structuredContent: { c: 21 } }
            : { content: [], structuredContent: { refreshed: true } };
        return result;
      }),
  };
  return { api, calls };
};
const appInMode = Effect.fn(function* (access: AgentAccess) {
  const server = apps();
  const h = yield* sessionHarness(
    { session: () => Effect.succeed({ mcpApps: server.api }) },
    { access },
  );
  yield* h.session.send({ text: "Forecast" });
  const c = yield* h.opened;
  const p = yield* Queue.take(c.prompts);
  yield* c.emit({
    kind: "tool",
    turn: p.turn,
    call: "t1",
    report: {
      title: "mcp__weather__forecast",
      status: "completed",
      app: appInfo,
      result: { content: [{ type: "text", text: "Sunny" }] },
    },
  });
  yield* h.finish(c, p.turn);
  const opened = yield* h.session.appDocument(toolEntryId("fake-1", "t1"));
  return { ...h, c, app: opened.app, calls: server.calls };
});
it.effect(
  "an app opens only from the call that showed it, through that call's engine, session and server, and says why it can't once any is another",
  () =>
    Effect.gen(function* () {
      const shown = (id: string, engine: string, session = "fake-1", identity = digest) =>
        JSON.stringify({
          kind: "tool",
          id,
          at: 1,
          turn: null,
          title: "forecast",
          status: "completed",
          engine,
          app: { server: "weather", digest: identity, resource: "ui://weather/forecast", session },
        });
      const server = apps();
      const h = yield* sessionHarness(
        { session: () => Effect.succeed({ mcpApps: server.api }) },
        {
          written: `${[
            shown("on-codex", "codex"),
            shown("earlier", "claude", "s0"),
            shown("other-server", "claude", "fake-1", "c".repeat(64)),
            shown("this-one", "claude"),
          ].join("\n")}\n`,
        },
      );
      for (const [id, code] of [
        ["on-codex", "APP_ENGINE_CHANGED"],
        ["earlier", "APP_SESSION_CHANGED"],
        ["other-server", "APP_SERVER_CHANGED"],
      ])
        expect(yield* h.session.appDocument(id ?? "").pipe(Effect.result)).toMatchObject({
          _tag: "Failure",
          failure: { code },
        });
      expect((yield* h.session.appDocument("this-one")).app).toMatchObject({
        engine: "claude",
        session: "fake-1",
        server: "weather",
        identity: { digest },
      });
    }),
);
it.effect(
  "an app its server declared once its call was under way opens while the call still runs",
  () =>
    Effect.gen(function* () {
      const server = apps();
      const h = yield* sessionHarness({ session: () => Effect.succeed({ mcpApps: server.api }) });
      yield* h.session.send({ text: "Forecast" });
      const c = yield* h.opened;
      const p = yield* Queue.take(c.prompts);
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { title: "forecast", status: "pending" },
      });
      yield* h.whenEntry((e) => e.kind === "tool");
      yield* c.emit({
        kind: "tool",
        turn: p.turn,
        call: "t1",
        report: { status: "in_progress", app: appInfo },
      });
      yield* h.whenEntry((e) => e.kind === "tool" && e.app !== undefined);
      expect((yield* h.session.appDocument(toolEntryId("fake-1", "t1"))).resource.text).toBe(
        "<p>Forecast</p>",
      );
      expect((yield* h.session.view).running).toBe(true);
    }),
);
it.effect(
  "a conversation working on its own lets its app run a tool that changes things, unasked",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("own");
      expect(yield* h.session.appCall(DOCUMENT, h.app, "refresh", {}, false)).toEqual({
        result: { content: [], structuredContent: { refreshed: true } },
      });
      expect((yield* h.session.view).approvals).toEqual([]);
      expect(h.calls).toEqual([["weather", "refresh", {}]]);
    }),
);
it.effect(
  "a turn's end leaves an app's waiting card: the app is still open, and the person still decides",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("asks");
      const f = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", {}, false).pipe(Effect.result),
      );
      yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.send({ text: "And tomorrow?" });
      const p = yield* Queue.take(h.c.prompts);
      yield* h.finish(h.c, p.turn);
      expect((yield* h.session.view).approvals).toHaveLength(1);
      yield* h.session.appClosed(DOCUMENT);
      expect(yield* Fiber.join(f)).toMatchObject({ _tag: "Failure" });
    }),
);
it.effect(
  "a conversation that asks puts its app's tool that changes things to the person, as it does the agent's calls",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("asks");
      const f = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", { city: "Ghent" }, false),
      );
      const v = yield* h.whenView((v) => v.approvals.length === 1);
      const card = v.approvals[0];
      expect(card).toMatchObject({ call: toolEntryId("fake-1", "t1"), app: true });
      expect(card?.title).toContain("Refresh the forecast");
      expect(card?.options.map((o) => o.kind)).toEqual([
        "allow_once",
        "allow_always",
        "reject_once",
      ]);
      expect(h.calls).toEqual([]);
      yield* h.session.answer(card?.id ?? "", "allow");
      yield* Fiber.join(f);
      const denied = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", {}, false).pipe(Effect.result),
      );
      const next = yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.answer(next.approvals[0]?.id ?? "", "deny");
      expect(yield* Fiber.join(denied)).toMatchObject({
        _tag: "Failure",
        failure: { code: "APP_TOOL_DECLINED" },
      });
      expect(
        (yield* h.session.appCall(DOCUMENT, h.app, "forecast", {}, false)).result,
      ).toMatchObject({ structuredContent: { c: 21 } });
      expect(h.calls).toEqual([
        ["weather", "refresh", { city: "Ghent" }],
        ["weather", "forecast", {}],
      ]);
      expect(h.of("answer")).toMatchObject([
        { call: h.app.call, app: true, decision: "allow_once" },
        { call: h.app.call, app: true, decision: "reject_once" },
      ]);
    }),
);
it.effect(
  "one answer runs one call: an app's server asks the person about one of its calls at a time",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("asks");
      const f = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", { n: 1 }, false),
      );
      const v = yield* h.whenView((v) => v.approvals.length === 1);
      expect(
        yield* h.session.appCall(DOCUMENT, h.app, "refresh", { n: 2 }, false).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { code: "APP_ASKING" } });
      yield* h.session.answer(v.approvals[0]?.id ?? "", "allow");
      yield* Fiber.join(f);
      yield* h.session.answer(v.approvals[0]?.id ?? "", "allow");
      const next = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", { n: 3 }, false).pipe(Effect.result),
      );
      const card = yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.answer(card.approvals[0]?.id ?? "", "deny");
      expect(yield* Fiber.join(next)).toMatchObject({
        _tag: "Failure",
        failure: { code: "APP_TOOL_DECLINED" },
      });
      expect(h.calls).toEqual([["weather", "refresh", { n: 1 }]]);
    }),
);
it.effect(
  "an app whose frame closes takes its waiting card with it: the call is refused and runs nothing, and its server's next app asks afresh",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("asks");
      const f = yield* Effect.forkScoped(
        h.session.appCall(DOCUMENT, h.app, "refresh", {}, false).pipe(Effect.result),
      );
      yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.appClosed(DOCUMENT);
      expect(yield* Fiber.join(f)).toMatchObject({
        _tag: "Failure",
        failure: { code: "APP_CLOSED" },
      });
      expect(h.calls).toEqual([]);
      const early = yield* Effect.forkScoped(
        h.session.appCall("f".repeat(32), h.app, "refresh", {}, false).pipe(Effect.result),
        { startImmediately: true },
      );
      yield* h.session.appClosed("f".repeat(32));
      expect(yield* Fiber.join(early)).toMatchObject({
        _tag: "Failure",
        failure: { code: "APP_CLOSED" },
      });
      const again = yield* Effect.forkScoped(
        h.session.appCall("e".repeat(32), h.app, "refresh", {}, false),
      );
      const v = yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.answer(v.approvals[0]?.id ?? "", "allow");
      yield* Fiber.join(again);
      expect(h.calls).toHaveLength(1);
    }),
);
it.effect(
  "an app always allowed on its card says so, and one its server always allowed runs its changes unasked",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("asks");
      const f = yield* Effect.forkScoped(h.session.appCall(DOCUMENT, h.app, "refresh", {}, false));
      const v = yield* h.whenView((v) => v.approvals.length === 1);
      yield* h.session.answer(v.approvals[0]?.id ?? "", "allow-always");
      expect(yield* Fiber.join(f)).toMatchObject({ unasked: true });
      yield* h.session.appCall(DOCUMENT, h.app, "refresh", {}, true);
      expect((yield* h.session.view).approvals).toEqual([]);
      expect(h.calls).toHaveLength(2);
    }),
);
it.effect(
  "a conversation that only plans refuses its app a tool that changes things, allowed for the app or not, and lets it read",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("own");
      yield* h.session.setMode("plan");
      for (const unasked of [false, true])
        expect(
          yield* h.session.appCall(DOCUMENT, h.app, "refresh", {}, unasked).pipe(Effect.result),
        ).toMatchObject({ _tag: "Failure", failure: { code: "APP_TOOL_REFUSED" } });
      expect(
        (yield* h.session.appCall(DOCUMENT, h.app, "forecast", {}, false)).result,
      ).toMatchObject({ structuredContent: { c: 21 } });
      expect(h.calls).toEqual([["weather", "forecast", {}]]);
    }),
);
it.effect(
  "an app's document is bound to the engine, its session and the server that served it, and its calls are refused once any of them changed",
  () =>
    Effect.gen(function* () {
      const h = yield* appInMode("own");
      expect(h.of("tool")[0]?.app).toMatchObject({
        server: "weather",
        resource: "ui://weather/forecast",
        result: { content: [{ type: "text", text: "Sunny" }] },
      });
      expect(yield* h.session.appDocument("missing").pipe(Effect.result)).toMatchObject({
        _tag: "Failure",
        failure: { code: "APP_UNKNOWN" },
      });
      for (const [app, code] of [
        [{ ...h.app, engine: "codex" as const }, "APP_ENGINE_CHANGED"],
        [{ ...h.app, session: "s0" }, "APP_SESSION_CHANGED"],
        [
          { ...h.app, identity: { ...h.app.identity, digest: "b".repeat(64) } },
          "APP_SERVER_CHANGED",
        ],
      ] as const)
        expect(
          yield* h.session.appCall(DOCUMENT, app, "refresh", {}, false).pipe(Effect.result),
        ).toMatchObject({
          _tag: "Failure",
          failure: code === "APP_SERVER_CHANGED" ? { _tag: code } : { code },
        });
      expect(h.calls).toEqual([]);
      yield* h.session.appCall(DOCUMENT, h.app, "refresh", { city: "Ghent" }, false);
      expect(h.calls).toEqual([["weather", "refresh", { city: "Ghent" }]]);
    }),
);

it.effect("closing an app while connecting ends its request before its tool can run", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const proceed = yield* Deferred.make<void>();
    const executed = yield* Ref.make(false);
    let cards: Partial<SessionView> = {};
    const scope = yield* Effect.scope;
    const asks = yield* makeSessionAsks({
      spawn: () => Effect.void,
      live: Effect.succeed({ link: {}, session: { id: "fake-1" } }),
      turns: {
        turn: Effect.succeed(undefined),
        underRunningSubagent: () => Effect.succeed(false),
        requestWithdrawn: () => Effect.void,
      },
      deps: { engine: "claude", driver: { declineNotes: true, questionNotes: true } },
      policy: () => Effect.succeed(undefined),
      chooseMode: () => Effect.void,
      openSteps: () => Effect.succeed(new Set()),
      latest: () => Effect.succeed(undefined),
      goneAhead: () => Effect.void,
      record: () => Effect.succeed(true),
      hold: () => Effect.void,
      tell: () => Effect.void,
      drain: () => Effect.void,
      set: (patch) =>
        Effect.sync(() => {
          cards = patch;
          if (patch.approvals?.length) Deferred.doneUnsafe(entered, Exit.void);
        }),
    });
    const identity = { digest: "a".repeat(64), declared: "test", reached: "weather" };
    const api: McpApps = {
      readResource: () => Effect.succeed({ uri: "ui://test", text: "App" }),
      serverIdentity: () => Effect.succeed(identity),
      callTool: (_server, _digest, name, _args, allow) =>
        allow({ name, readOnly: true }).pipe(
          Effect.andThen(Ref.set(executed, true)),
          Effect.as({ ok: true }),
        ),
    };
    const engine = yield* fakeEngine({ session: () => Effect.succeed({ mcpApps: api }) });
    const session = yield* engine.driver.open(
      { folder: "/tmp", mode: "default", choices: {} },
      fakeHost(),
    );
    const mode = yield* Ref.make("default");
    const sessionApps = yield* makeSessionApps({
      scope,
      engine: "claude",
      live: Effect.succeed({ session, mode }),
      closed: Effect.succeed(false),
      asks,
      open: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(proceed))),
      lane: (effect) => effect,
      showAgain: () => Effect.succeed(false),
      showAsRow: () => Effect.void,
      latest: () => Effect.succeed(undefined),
    });
    const binding: AppBinding = {
      engine: "claude",
      session: session.id,
      server: "weather",
      identity,
      call: "tool",
    };
    const running = yield* sessionApps
      .appCall("frame", binding, "refresh", {}, false)
      .pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(entered);
    const card = cards.approvals?.[0]?.id;
    yield* sessionApps.appClosed("frame");
    if (card) yield* asks.answer(card, "allow");
    yield* Deferred.succeed(proceed, undefined);
    const result = yield* Fiber.join(running);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "APP_CLOSED" },
    });
    expect(yield* Ref.get(executed)).toBe(false);
    expect(cards.approvals ?? []).toEqual([]);
  }),
);

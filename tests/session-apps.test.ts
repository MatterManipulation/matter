import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import { expect } from "vitest";
import type { DriverSession, McpApps } from "../src/agent/drivers/engine.ts";
import { makeSessionApps } from "../src/agent/engine-session/apps.ts";
import { makeSessionAsks } from "../src/agent/engine-session/asks.ts";
import type { AppBinding, UnderCall } from "../src/agent/protocol.ts";
import { queuedEntry } from "../src/agent/turns.ts";
import type { SessionView } from "../src/agent/view.ts";
import { cardShowing } from "../src/sdk/cards.ts";
import {
  chart,
  connection,
  conversation,
  place,
  test,
  turnsOf,
  wait,
} from "./agent-turns-harness.ts";
import { fakeEngine, fakeHost } from "./fake-engine.ts";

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
    const apps = yield* makeSessionApps({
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
    const running = yield* apps
      .appCall("frame", binding, "refresh", {}, false)
      .pipe(Effect.result, Effect.forkScoped);
    yield* Deferred.await(entered);
    const card = cards.approvals?.[0]?.id;
    yield* apps.appClosed("frame");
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
test("a call no engine named, in a conversation whose engine joins nothing, is one row of its own in the turn its call was made in", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const chat = conversation();
      const { port } = connection();
      const turns = turnsOf(chat.sink, "s1", "pi");
      yield* wait(turns.start(port, queuedEntry({ kind: "user", text: "chart" }, place)));
      const message = chat.of("user")[0];
      const turn = message && "turn" in message.delivery ? message.delivery.turn : null;
      const apps = yield* makeSessionApps({
        scope,
        engine: "pi",
        live: Effect.succeed({ session: {} as DriverSession, mode: yield* Ref.make("default") }),
        closed: Effect.succeed(false),
        asks: undefined as never,
        open: Effect.void,
        lane: (effect) => effect,
        showAgain: (shown) => Effect.orDie(wait(turns.showAgain(shown))),
        showAsRow: (shown) => Effect.orDie(wait(turns.showAsRow(shown))),
        latest: () => Effect.succeed(undefined),
      });
      const running = { ...chart, phase: "running" as const, data: { input: { days: 7 } } };
      const shown = (shows: UnderCall["shows"]): UnderCall => ({
        id: "c1",
        owner: { id: "graph", title: "Graph" },
        tool: "matter_graph_chart",
        turn,
        shows,
      });
      yield* apps.underCall(shown({ card: running }));
      yield* apps.underCall(shown({ card: chart }));
      expect(
        chat.of("card").map((row) => [row.id, row.turn, row.card && cardShowing(row.card).kind]),
      ).toEqual([["card:c1", turn, "answered"]]);
    }),
  ));

import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import { expect } from "vitest";
import { makeSessionAsks } from "../src/agent/engine-session/asks.ts";
import type { SessionView } from "../src/agent/view.ts";
import type { Entry } from "../src/home/transcript.ts";
import { MATTER_SERVER } from "../src/sdk/matter-names.ts";

const MOVE = "matter_board_move";

/** A session's asks whose calls of Matter's tools are described by `describe`:
 * each approval list it shows, each record it keeps, each line it asked for. */
const session = (describe: (tool: string, input?: string) => Effect.Effect<string | undefined>) =>
  Effect.gen(function* () {
    const shown = yield* Queue.unbounded<SessionView["approvals"]>();
    const recorded: Entry[] = [];
    const asked: { tool: string; input: string | undefined }[] = [];
    const scope = yield* Effect.scope;
    const asks = yield* makeSessionAsks({
      spawn: (work) => Effect.asVoid(Effect.forkIn(Effect.ignore(work), scope)),
      live: Effect.succeed({ link: {}, session: { id: "session" } }),
      turns: {
        turn: Effect.succeed("turn"),
        underRunningSubagent: () => Effect.succeed(false),
        requestWithdrawn: () => Effect.void,
      },
      deps: {
        engine: "claude",
        driver: { declineNotes: true, questionNotes: true },
        describe: (tool, input) =>
          Effect.suspend(() => {
            asked.push({ tool, input });
            return describe(tool, input);
          }),
      },
      policy: () => Effect.succeed(undefined),
      chooseMode: () => Effect.void,
      openSteps: () => Effect.succeed(new Set()),
      latest: () => Effect.succeed(undefined),
      goneAhead: () => Effect.void,
      record: (entry) => Effect.sync(() => recorded.push(entry) > 0),
      hold: () => Effect.void,
      tell: () => Effect.void,
      drain: () => Effect.void,
      set: (patch) => (patch.approvals ? Queue.offer(shown, patch.approvals) : Effect.void),
    });
    const request = (tool = MOVE, server = MATTER_SERVER, card = "c1") =>
      asks.permission({
        id: `request-${card}`,
        title: "Move a card",
        mcp: { server, tool },
        input: `{"card":"${card}","to":"Done"}`,
        options: [
          { id: "allow", name: "Allow", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      });
    return { asks, shown, recorded, asked, request };
  });

const approve = (
  of: Effect.Success<ReturnType<typeof session>>,
  id: string,
): Effect.Effect<void, unknown, Scope.Scope> => of.asks.answer(id, "allow");

it.effect(
  "an approval shows at once, and its call's line takes the title's place when it comes",
  () =>
    Effect.gen(function* () {
      const line = yield* Deferred.make<string | undefined>();
      const test = yield* session(() => Deferred.await(line));
      const waiting = yield* test.request().pipe(Effect.forkScoped);
      const [first] = yield* Queue.take(test.shown);
      expect(first?.described).toBeUndefined();
      yield* Deferred.succeed(line, "Move Launch plan from Doing to Done");
      const [described] = yield* Queue.take(test.shown);
      expect(test.asked).toEqual([{ tool: MOVE, input: '{"card":"c1","to":"Done"}' }]);
      expect(described).toEqual({ ...first, described: "Move Launch plan from Doing to Done" });
      yield* approve(test, first?.id ?? "");
      expect(yield* Fiber.join(waiting)).toEqual({ option: "allow" });
      // The answer's record keeps no line: the call's own does, once it ran.
      expect(test.recorded).toEqual([
        expect.objectContaining({ kind: "answer", decision: "allow_once" }),
      ]);
      expect(JSON.stringify(test.recorded)).not.toContain("Launch plan");
    }),
);

it.effect("a line that never comes holds nothing: the approval is answered as it is", () =>
  Effect.gen(function* () {
    const test = yield* session(() => Effect.never);
    const waiting = yield* test.request().pipe(Effect.forkScoped);
    const [first] = yield* Queue.take(test.shown);
    yield* approve(test, first?.id ?? "");
    expect(yield* Fiber.join(waiting)).toEqual({ option: "allow" });
    expect(test.recorded).toEqual([expect.not.objectContaining({ described: expect.anything() })]);
  }),
);

it.effect("a line that comes after the answer changes nothing", () =>
  Effect.gen(function* () {
    const line = yield* Deferred.make<string | undefined>();
    const test = yield* session(() => Deferred.await(line));
    const waiting = yield* test.request().pipe(Effect.forkScoped);
    const [first] = yield* Queue.take(test.shown);
    yield* approve(test, first?.id ?? "");
    yield* Fiber.join(waiting);
    expect((yield* Queue.takeAll(test.shown)).at(-1)).toEqual([]);
    yield* Deferred.succeed(line, "Move Launch plan from Doing to Done");
    yield* Effect.yieldNow;
    expect(yield* Queue.size(test.shown)).toBe(0);
  }),
);

it.effect("only a call of Matter's own endpoint is described", () =>
  Effect.gen(function* () {
    const test = yield* session(() => Effect.succeed("Said"));
    const waiting = yield* test.request("forecast", "weather").pipe(Effect.forkScoped);
    const [first] = yield* Queue.take(test.shown);
    yield* approve(test, first?.id ?? "");
    yield* Fiber.join(waiting);
    expect(test.asked).toEqual([]);
  }),
);

it.effect("two approvals open at once each get their own line, whichever comes first", () =>
  Effect.gen(function* () {
    const first = yield* Deferred.make<string | undefined>();
    const test = yield* session((_tool, input) =>
      input?.includes('"c1"') ? Deferred.await(first) : Effect.succeed("Move Matter test to Done"),
    );
    yield* test.request(MOVE, MATTER_SERVER, "c1").pipe(Effect.forkScoped);
    yield* test.request(MOVE, MATTER_SERVER, "c2").pipe(Effect.forkScoped);
    const lines = (approvals: SessionView["approvals"]) =>
      Object.fromEntries(approvals.map((each) => [each.input, each.described]));
    let shown: SessionView["approvals"] = [];
    while (!shown.some((each) => each.described)) shown = yield* Queue.take(test.shown);
    expect(lines(shown)).toEqual({
      '{"card":"c1","to":"Done"}': undefined,
      '{"card":"c2","to":"Done"}': "Move Matter test to Done",
    });
    yield* Deferred.succeed(first, "Move Launch plan to Done");
    while (shown.filter((each) => each.described).length < 2) shown = yield* Queue.take(test.shown);
    expect(lines(shown)).toEqual({
      '{"card":"c1","to":"Done"}': "Move Launch plan to Done",
      '{"card":"c2","to":"Done"}': "Move Matter test to Done",
    });
  }),
);

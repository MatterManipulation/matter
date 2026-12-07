import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import {
  type Caller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
} from "../src/quark-host/callers.ts";
import { describeCall, describeFromSession } from "../src/quark-host/described-calls.ts";
import { callLine } from "../src/sdk/backend.ts";
import type { QuarkDescriptor, QuarkManifest } from "../src/sdk/contracts.ts";
import { describedLine } from "../src/sdk/described-call.ts";
import { HOST_LIMITS, QUARK_LIMITS } from "../src/sdk/limits.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";

type Operation = QuarkManifest["operations"][number];
const operation = (member: string, describes: boolean, ownAgents?: true): Operation => ({
  name: `matter_board_${member}`,
  title: `The ${member}`,
  description: "x",
  inputSchema: { type: "object" },
  effect: "write",
  service: "board.board",
  member,
  ...(describes ? { describes: true as const } : {}),
  ...(ownAgents ? { ownAgents: true as const } : {}),
});
const board = (status: "ready" | "stopping" = "ready"): QuarkDescriptor =>
  ({
    installation: "i1",
    revision: "r1",
    enabled: true,
    source: { kind: "folder", path: "/board" },
    manifest: {
      id: "board",
      title: "Board",
      version: "1",
      operations: [
        operation("move", true),
        operation("clear", false),
        operation("secret", true, true),
      ],
    },
    ...(status === "ready" ? { status, run: 1 } : { status }),
  }) as QuarkDescriptor;

/** Matter's asking, over a router it stands in for: which calls reached it
 * to describe, and what it answers, as each test says. */
function asked(answer: (input: unknown) => Effect.Effect<unknown, Error>, quark = board()) {
  const requests: { service: string; member: string; input: unknown }[] = [];
  const logged: string[] = [];
  const describe = describeCall(
    { raw: Effect.succeed({ quarks: [quark], permissions: {} as never, hostStatus: "ready" }) },
    {
      describe: (_target, { service, member, input }) =>
        Effect.suspend(() => {
          requests.push({ service, member, input });
          return answer(input);
        }),
    },
    { known: (_quark, line) => Effect.sync(() => void logged.push(line)) },
  );
  return { describe, requests, logged };
}

it.effect(
  "a describing tool's line comes from its quark, directly and through Matter's quark call",
  () =>
    Effect.gen(function* () {
      const { describe, requests } = asked(() => Effect.succeed("Move Launch to Done"));
      expect(yield* describe("matter_board_move", '{"card":"c1","to":"Done"}')).toBe(
        "Move Launch to Done",
      );
      const call = { quark: "board", operation: "move", input: { card: "c2", to: "Done" } };
      expect(yield* describe(MATTER_TOOLS.quarkCall, JSON.stringify(call))).toBe(
        "Move Launch to Done",
      );
      expect(requests).toEqual([
        { service: "board.board", member: "move", input: { card: "c1", to: "Done" } },
        { service: "board.board", member: "move", input: { card: "c2", to: "Done" } },
      ]);
    }),
);

it.effect("nothing is asked for a call that isn't a describing tool's of a running quark", () =>
  Effect.gen(function* () {
    const { describe, requests } = asked(() => Effect.succeed("Said"));
    // Its tool that doesn't describe, another quark's, Matter's own, and input that isn't JSON.
    expect(yield* describe("matter_board_clear", "{}")).toBeUndefined();
    expect(yield* describe("matter_notes_move", "{}")).toBeUndefined();
    expect(yield* describe(MATTER_TOOLS.quarkCall, '{"quark":"notes","operation":"move"}')).toBe(
      undefined,
    );
    expect(yield* describe("matter_windows", "{}")).toBeUndefined();
    expect(yield* describe("matter_board_move", '{"card":')).toBeUndefined();
    const stopping = asked(() => Effect.succeed("Said"), board("stopping"));
    expect(yield* stopping.describe("matter_board_move", "{}")).toBeUndefined();
    expect([...requests, ...stopping.requests]).toEqual([]);
  }),
);

it.effect("matter_quark_call with on another computer never runs this computer's describer", () =>
  Effect.gen(function* () {
    const { describe, requests } = asked(() => Effect.succeed("Move Launch to Done"));
    const remoteCall = {
      quark: "board",
      operation: "move",
      input: { card: "c1", to: "Done" },
      on: "Mac",
    };
    expect(yield* describe(MATTER_TOOLS.quarkCall, JSON.stringify(remoteCall))).toBeUndefined();
    expect(requests).toEqual([]);
  }),
);

it.effect(
  "an ownAgents describing tool is described only for that quark's own agents and their helpers",
  () =>
    Effect.gen(function* () {
      const { describe, requests } = asked(() => Effect.succeed("Internal board step"));
      const viaQuarkCall = JSON.stringify({ quark: "board", operation: "secret", input: {} });
      const own = quarkCaller({ installation: "i1", key: "worker" }, "life-1");
      const ownHelper: Caller = {
        kind: "agent",
        conversation: {
          kind: "helper",
          parent: { kind: "quark", installation: "i1", key: "worker", record: "life-1" },
          helper: "h1",
        },
      };
      const otherQuark = quarkCaller({ installation: "i2", key: "worker" }, "life-2");
      const outside = outsideCaller("sess-1");

      for (const blocked of [undefined, MATTER_AGENT, otherQuark, outside]) {
        const caller = Effect.succeed(Option.some(blocked));
        expect(yield* describe("matter_board_secret", "{}", caller)).toBeUndefined();
        expect(yield* describe(MATTER_TOOLS.quarkCall, viaQuarkCall, caller)).toBeUndefined();
      }
      expect(requests).toEqual([]);

      for (const allowed of [own, ownHelper]) {
        const caller = Effect.succeed(Option.some(allowed));
        expect(yield* describe("matter_board_secret", "{}", caller)).toBe("Internal board step");
        expect(yield* describe(MATTER_TOOLS.quarkCall, viaQuarkCall, caller)).toBe(
          "Internal board step",
        );
      }
      expect(requests).toHaveLength(4);
    }),
);

it.effect("a quark that fails or says nothing gives no line", () =>
  Effect.gen(function* () {
    const failing = asked(() => Effect.fail(new Error("NO_SUCH_CARD")));
    expect(yield* failing.describe("matter_board_move", "{}")).toBeUndefined();
    const silent = asked(() => Effect.succeed(undefined));
    expect(yield* silent.describe("matter_board_move", "{}")).toBeUndefined();
  }),
);

it.effect("a slow quark is given up on at its time, and its log says so", () =>
  Effect.gen(function* () {
    const slow = asked(() => Effect.never);
    const asking = yield* slow.describe("matter_board_move", "{}").pipe(Effect.forkChild);
    yield* TestClock.adjust(HOST_LIMITS.describeMs - 1);
    expect(asking.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(asking)).toBeUndefined();
    expect(slow.logged).toEqual([
      "The move took longer than 2 s to describe a call, so its approval showed the tool's title",
    ]);
  }),
);

it.effect("the whole ask ends at two seconds while its caller record is still loading", () =>
  Effect.gen(function* () {
    const h = asked(() => Effect.succeed("Move Launch to Done"));
    const describe = describeFromSession(
      h.describe,
      { bearerOf: () => Effect.succeed({ installation: "i1", key: "c2" }) },
      {
        describe: () =>
          Effect.succeed({
            record: "life",
            name: "Builder",
            quark: { id: "board", title: "Board" },
          }).pipe(Effect.delay(2500)),
      },
    );
    const asking = yield* describe("token", "matter_board_move", "{}").pipe(Effect.forkScoped);
    yield* TestClock.adjust(HOST_LIMITS.describeMs - 1);
    expect(asking.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(asking.pollUnsafe()).toBeDefined();
    expect(yield* Fiber.join(asking)).toBeUndefined();
    yield* TestClock.adjust(500);
    expect(h.requests).toEqual([]);
    expect(h.logged).toEqual([]);
  }),
);

it.effect("caller lookup and quark work share one deadline, with the slow quark logged", () =>
  Effect.gen(function* () {
    const h = asked(() => Effect.succeed("Too late").pipe(Effect.delay(1000)));
    const describe = describeFromSession(
      h.describe,
      { bearerOf: () => Effect.succeed({ installation: "i1", key: "c2" }) },
      {
        describe: () =>
          Effect.succeed({
            record: "life",
            name: "Builder",
            quark: { id: "board", title: "Board" },
          }).pipe(Effect.delay(1500)),
      },
    );
    const asking = yield* describe("token", "matter_board_move", "{}").pipe(Effect.forkScoped);
    yield* TestClock.adjust(1500);
    expect(h.requests).toHaveLength(1);
    yield* TestClock.adjust(499);
    expect(asking.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust(1);
    expect(asking.pollUnsafe()).toBeDefined();
    expect(yield* Fiber.join(asking)).toBeUndefined();
    expect(h.logged).toEqual([
      "The move took longer than 2 s to describe a call, so its approval showed the tool's title",
    ]);
  }),
);

it.effect("a line is one line within its bound, however the quark wrote it", () =>
  Effect.gen(function* () {
    const spread = asked(() => Effect.succeed(`\n  Move\tthis\u2028and that ${"x".repeat(200)}`));
    const line = yield* spread.describe("matter_board_move", "{}");
    expect(line).toBe("Move this");
    expect(describedLine(`Move ${"a".repeat(200)}`)).toHaveLength(QUARK_LIMITS.describedMax);
    expect(describedLine(`Move ${"a".repeat(200)}`)?.endsWith("…")).toBe(true);
    expect(describedLine("Move\u0007 Launch\u0085to Done")).toBe("Move Launch");
    expect(describedLine("   ")).toBeUndefined();
    expect(describedLine(5)).toBeUndefined();
    // A character is a code point: an emoji is one.
    expect(Array.from(describedLine("🚀".repeat(200)) ?? "")).toHaveLength(
      QUARK_LIMITS.describedMax,
    );
  }),
);

it("a line can't hide or reorder its words, and keeps the joiners writing needs", () => {
  // A right-to-left override, and invisible padding before the words.
  expect(describedLine("Move \u202eenod ot hcnuaL\u202c now")).toBe("Move enod ot hcnuaL now");
  expect(describedLine(`${"\u200b".repeat(120)}Delete project Launch`)).toBe(
    "Delete project Launch",
  );
  expect(describedLine("\u2066\u200f\u00ad\u3164\u{e0041}")).toBeUndefined();
  expect(describedLine(`a${"\u200d".repeat(120)}b`)).toBe("ab");
  // What real writing needs stays: a family emoji, a heart on fire, a flag,
  // a Persian word with its non-joiner.
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
  const fire = "\u2764\ufe0f\u200d\u{1f525}";
  const england = "\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}";
  const persian = "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645";
  const kept = `Send ${family} ${fire} ${england} ${persian}`;
  expect(describedLine(kept)).toBe(kept);
});

it("a line is cut at a whole character: no half of a sequence is drawn", () => {
  const astronaut = "\u{1f469}\u200d\u{1f680}";
  const line = describedLine(`${"a".repeat(117)}${astronaut} more`);
  expect(line).toBe(`${"a".repeat(117)}…`);
  const whole = describedLine(`${"a".repeat(116)}${astronaut} more`);
  expect(whole).toBe(`${"a".repeat(116)}${astronaut}…`);
});

it("callLine keeps short lines, sanitizes control whitespace, and budgets long names longest-first", () => {
  expect(callLine`Move ${"Launch"} to ${"Done"}`).toBe("Move Launch to Done");
  expect(callLine`Run ${3} checks in ${"api"}`).toBe("Run 3 checks in api");
  expect(callLine`Hand ${" \n Draft\t\u0007\r copy \u2028 "} to ${" Matter test "}`).toBe(
    "Hand Draft copy to Matter test",
  );
  const long = callLine`Move ${"x".repeat(200)} to ${"Matter test"}`;
  expect(long).toBe(`Move ${"x".repeat(99)}… to Matter test`);
  expect(describedLine(long)).toBe(long);
  const shared = callLine`Move ${"x".repeat(200)} to ${"y".repeat(300)}`;
  expect(shared).toBe(`Move ${"x".repeat(55)}… to ${"y".repeat(54)}…`);
  expect(Array.from(shared)).toHaveLength(QUARK_LIMITS.describedMax);
  // When literals leave no room, names stay at their floor and describedLine clips the rest.
  const literal = "Do ".repeat(37);
  const parts = Object.assign([literal, " then ", ""], { raw: [literal, " then ", ""] });
  const floored = callLine(parts, "x".repeat(200), "y".repeat(200));
  expect(floored).toBe(`${literal}xxxxxxx… then yyyyyyy…`);
  expect(describedLine(floored)).toHaveLength(QUARK_LIMITS.describedMax);
});

it("callLine cuts on whole graphemes and keeps whole graphemes at its floor", () => {
  expect(callLine`Move ${"🚀".repeat(200)} to ${"Done"}`).toBe(`Move ${"🚀".repeat(106)}… to Done`);
  expect(callLine`Move ${"👩‍🚀".repeat(100)} to ${"Done"}`).toBe(
    `Move ${"👩‍🚀".repeat(35)}… to Done`,
  );
  expect(callLine`Move ${"e\u0301".repeat(100)} to ${"Done"}`).toBe(
    `Move ${"e\u0301".repeat(53)}… to Done`,
  );
  const floorParts = Object.assign(["x".repeat(112), ""], { raw: [] });
  expect(callLine(floorParts, `a${"\u0301".repeat(9)}`)).toBe(
    `${floorParts[0]}a${"\u0301".repeat(9)}`,
  );
  expect(callLine(floorParts, "👩🏽‍❤️‍💋‍👩🏽")).toBe(`${floorParts[0]}👩🏽‍❤️‍💋‍👩🏽`);
  expect(callLine(floorParts, "👩‍🚀".repeat(10))).toBe(`${floorParts[0]}${"👩‍🚀".repeat(3)}…`);
  expect(callLine(floorParts, "Launch UI")).toBe(`${floorParts[0]}Launch…`);
});

it("callLine refuses non-string, non-finite interpolations with their position", () => {
  for (const value of [undefined, null, {}, Number.NaN, Number.POSITIVE_INFINITY, Symbol("x")]) {
    const write = () => callLine`Move ${"Launch"} to ${value as never}`;
    expect(write).toThrow(TypeError);
    expect(write).toThrow(/interpolation 2/);
  }
});

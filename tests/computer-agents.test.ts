import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { LinkedRequest } from "../src/agent/protocol.ts";
import {
  COMPUTER_IMAGE_MAX_BYTES,
  type ComputerHelpersAnswer,
  type HelperTold,
} from "../src/contract/computer-agents.ts";
import { type Device, Devices } from "../src/door/devices.ts";
import { keyedListeners } from "../src/listeners.ts";
import { AgentTools } from "../src/quark-host/agent-tools.ts";
import { CallAgents } from "../src/quark-host/call-agents.ts";
import type { Caller } from "../src/quark-host/callers.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { MatterTools } from "../src/quark-host/matter-tools.ts";
import { MainRequests, OwnAgents } from "../src/quark-host/ports.ts";
import { QuarkLogs } from "../src/quark-host/quark-log.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import { Agent } from "../src/server/agent.ts";
import { ComputerAgents, linkedRequestOf } from "../src/server/computer-agents.ts";
import { Confirmations } from "../src/server/confirmations.ts";

const DEVICE = { id: "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60", name: "Matter on studio" } as Device;
const OTHER = "6f0c1a52-2222-4c2b-9a3e-1d2c3b4a5f60";
const TREE = "a".repeat(32);
const ENDED: ComputerHelpersAnswer["helpers"][number] = {
  helper: "a".repeat(32),
  standing: { id: "s1", settled: { state: "done" }, asks: { approvals: 0, questions: [] } },
  told: [
    { id: "e1", kind: "ended", state: "done", message: { text: "Done" } } satisfies HelperTold,
  ],
};
const asked = (waitMs = 50_000) => ({ build: __MATTER_BUILD__, helpers: [], waitMs });
const paired = Effect.succeed(true);

/** The service over an agent process that answers `changes` from what
 * `differs` holds now and records each request, and a door whose Unpair
 * this test sends. */
const harness = Effect.gen(function* () {
  const requests: LinkedRequest[] = [];
  const linkedNews = keyedListeners<void>();
  let differs: ComputerHelpersAnswer = { helpers: [] };
  let closedOnApply: readonly import("../src/sdk/conversations.ts").HelperConversation[] = [];
  /** Held while set: a start or a read that hasn't answered yet. */
  const holds: { start?: Deferred.Deferred<void>; changes?: Deferred.Deferred<void> } = {};
  let unpair: ((device: string) => void) | undefined;
  const revoked: string[] = [];
  const callers: Caller[] = [];
  const cancelled: ((caller: Caller) => boolean)[] = [];
  const gonePredicates: ((caller: Caller) => boolean)[] = [];
  const closedCards: string[] = [];
  const agent = {
    linkedNews,
    linked: (request: LinkedRequest) =>
      Effect.gen(function* () {
        requests.push(request);
        if (request.kind === "changes") {
          const hold = holds.changes;
          if (hold) yield* Deferred.await(hold);
          return differs;
        }
        if (request.kind === "apply") return closedOnApply;
        return request.kind === "close-device" ? [] : undefined;
      }),
  } as unknown as Agent["Service"];
  let nextResult: import("@modelcontextprotocol/sdk/types.js").CallToolResult = {
    content: [{ type: "text", text: "Started" }],
  };
  const tools = {
    call: (_tool: string, _input: unknown, { caller }: { caller: Caller }) =>
      Effect.gen(function* () {
        callers.push(caller);
        if (holds.start) yield* Deferred.await(holds.start);
        return nextResult;
      }),
  } as unknown as MatterTools["Service"];
  const layer = ComputerAgents.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(Agent, agent),
        Layer.succeed(MatterTools, tools),
        Layer.succeed(Devices, {
          unpaired: (listener: (device: string) => void) =>
            Effect.sync(() => {
              unpair = listener;
            }),
          off: () => Effect.void,
        } as unknown as Devices["Service"]),
        Layer.succeed(EndpointAccess, {
          revoke: (prefix: string) => Effect.sync(() => void revoked.push(prefix)),
        } as unknown as EndpointAccess["Service"]),
        Layer.succeed(Tasks, {
          cancelOf: (of: (caller: Caller) => boolean) => Effect.sync(() => void cancelled.push(of)),
        } as unknown as Tasks["Service"]),
        Layer.succeed(Confirmations, {
          closeComputer: (device: string) => Effect.sync(() => void closedCards.push(device)),
        } as unknown as Confirmations["Service"]),
        // A quark's call reaches none of these here: the follow and Unpair are tested.
        Layer.succeed(AgentTools, {} as AgentTools["Service"]),
        Layer.succeed(CallAgents, {
          gone: (of: (caller: Caller) => boolean) =>
            Effect.sync(() => void gonePredicates.push(of)),
        } as unknown as CallAgents["Service"]),
        Layer.succeed(QuarkStates, {} as QuarkStates["Service"]),
        Layer.succeed(MainRequests, {} as MainRequests["Service"]),
        Layer.succeed(OwnAgents, {} as OwnAgents["Service"]),
        Layer.succeed(QuarkLogs, {} as QuarkLogs["Service"]),
      ),
    ),
  );
  const agents = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* ComputerAgents;
    }),
    yield* Layer.build(layer),
  );
  return {
    agents,
    callers,
    requests,
    holds,
    revoked,
    cancelled,
    gonePredicates,
    closedCards,
    differ: (now: ComputerHelpersAnswer) => {
      differs = now;
      linkedNews.tellNow(DEVICE.id, undefined);
    },
    closeOnApply: (closed: readonly import("../src/sdk/conversations.ts").HelperConversation[]) => {
      closedOnApply = closed;
    },
    unpair: (device: string) => unpair?.(device),
    setResult: (result: import("@modelcontextprotocol/sdk/types.js").CallToolResult) => {
      nextResult = result;
    },
  };
});

it.effect("the follow answers at once when something differs", () =>
  Effect.gen(function* () {
    const { agents, differ } = yield* harness;
    differ({ helpers: [ENDED] });
    expect(yield* agents.follow(DEVICE, asked(), paired)).toEqual({
      helpers: [ENDED],
    });
  }),
);

it.effect(
  "the follow holds while nothing differs, answers the change that comes, or none once its wait ends",
  () =>
    Effect.gen(function* () {
      const { agents, differ } = yield* harness;
      const held = yield* Effect.forkChild(agents.follow(DEVICE, asked(), paired));
      yield* Effect.yieldNow;
      expect(held.pollUnsafe()).toBeUndefined();
      differ({ helpers: [ENDED] });
      expect(yield* Fiber.join(held)).toEqual({ helpers: [ENDED] });
      differ({ helpers: [] });
      const waiting = yield* Effect.forkChild(agents.follow(DEVICE, asked(1_000), paired));
      yield* TestClock.adjust(1_000);
      expect(yield* Fiber.join(waiting)).toEqual({ helpers: [] });
    }),
);

it.effect("a later follow of the device ends the earlier before anything of it is applied", () =>
  Effect.gen(function* () {
    const { agents, requests, holds } = yield* harness;
    const applies = () => requests.filter((request) => request.kind === "apply").length;
    // The first is in its read when the second arrives.
    holds.changes = yield* Deferred.make<void>();
    const first = yield* Effect.forkChild(agents.follow(DEVICE, asked(), paired));
    yield* Effect.yieldNow;
    const second = yield* Effect.forkChild(agents.follow(DEVICE, asked(0), paired));
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;
    expect(applies()).toBe(1);
    yield* Deferred.succeed(holds.changes, undefined);
    // Ended by the later one: it answers no change, and the later applies after it.
    expect(yield* Fiber.join(first)).toEqual({ helpers: [] });
    yield* Fiber.join(second);
    expect(applies()).toBe(2);
  }),
);

it.effect(
  "another build is refused before anything, and an asker unpaired meanwhile is told so",
  () =>
    Effect.gen(function* () {
      const { agents, requests } = yield* harness;
      expect(yield* agents.follow(DEVICE, { ...asked(0), build: "other" }, paired)).toBe(
        "outdated",
      );
      expect(requests).toEqual([]);
      expect(yield* agents.follow(DEVICE, asked(0), Effect.succeed(false))).toBe("unpaired");
    }),
);

it.effect(
  "a message reaches the agent process with the bound it carries, from the device its session is; one carrying none reaches nothing",
  () =>
    Effect.gen(function* () {
      const { agents, callers } = yield* harness;
      const bound = { access: "read", run: 1, at: 4 } as const;
      const tree = { build: __MATTER_BUILD__, helper: TREE, input: {} };
      yield* agents.tool(DEVICE, { ...tree, tool: "matter_subagent_send", bound }, paired);
      yield* agents.tool(DEVICE, { ...tree, tool: "matter_subagent_read" }, paired);
      const [send, read] = callers;
      if (send?.kind !== "computer" || read?.kind !== "computer")
        return yield* Effect.die(new Error("A computer's call is its caller's"));
      const input = { subagent: TREE, message: "More." };
      expect(linkedRequestOf(send, { tool: "send", input })).toEqual({
        kind: "call",
        device: DEVICE.id,
        helper: TREE,
        tool: "send",
        input,
        bound,
      });
      expect(linkedRequestOf(read, { tool: "send", input })).toBeUndefined();
    }),
);

it.effect(
  "a call that ran as its device was unpaired answers so, and what it started is closed again",
  () =>
    Effect.gen(function* () {
      const { agents, requests, revoked } = yield* harness;
      const origin = {
        conversation: { kind: "matter" },
        call: "c",
        helper: TREE,
        bound: { access: "own", run: 1, at: 1 },
      } as const;
      const start = {
        build: __MATTER_BUILD__,
        tool: "matter_subagent_start",
        input: {},
        origin,
      } as const;
      expect(yield* agents.tool(DEVICE, start, Effect.succeed(false))).toBe("unpaired");
      expect(requests).toContainEqual({ kind: "close-device", device: DEVICE.id });
      expect(revoked).toEqual([`computer/${DEVICE.id}`]);
    }),
);

it.effect(
  "Unpair ends that computer's tokens, tasks, cards and trees, and nothing of another's",
  () =>
    Effect.gen(function* () {
      const { unpair, revoked, cancelled, gonePredicates, closedCards, requests } = yield* harness;
      unpair(DEVICE.id);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(revoked).toEqual([`computer/${DEVICE.id}`]);
      expect(closedCards).toEqual([DEVICE.id]);
      expect(requests).toContainEqual({ kind: "close-device", device: DEVICE.id });
      const helperOf = (device: string): Caller => ({
        kind: "agent",
        conversation: {
          kind: "helper",
          parent: { kind: "computer", device, tree: TREE },
          helper: TREE,
        },
      });
      const throughDoor = (device: string): Caller => ({ kind: "computer", device, name: "x" });
      const ends = (caller: Caller) => cancelled.some((of) => of(caller));
      const gone = (caller: Caller) => gonePredicates.some((of) => of(caller));
      expect(ends(helperOf(DEVICE.id))).toBe(true);
      expect(ends(throughDoor(DEVICE.id))).toBe(true);
      expect(ends(helperOf(OTHER))).toBe(false);
      expect(ends(throughDoor(OTHER))).toBe(false);
      expect(ends({ kind: "agent", conversation: { kind: "matter" } })).toBe(false);
      expect(gone(helperOf(DEVICE.id))).toBe(true);
      expect(gone(throughDoor(DEVICE.id))).toBe(true);
      expect(gone(helperOf(OTHER))).toBe(false);
      expect(gone(throughDoor(OTHER))).toBe(false);
      expect(gone({ kind: "agent", conversation: { kind: "matter" } })).toBe(false);
    }),
);

it.effect(
  "closing a linked tree on follow revokes its tokens, cancels its tasks and marks its CallAgents gone",
  () =>
    Effect.gen(function* () {
      const { agents, revoked, cancelled, gonePredicates, closeOnApply } = yield* harness;
      const otherTree = "b".repeat(32);
      closeOnApply([
        {
          kind: "helper",
          parent: { kind: "computer", device: DEVICE.id, tree: TREE },
          helper: TREE,
        },
      ]);
      yield* agents.follow(DEVICE, asked(0), paired);
      expect(revoked).toEqual([`computer/${DEVICE.id}/${TREE}`]);
      const helperIn = (tree: string): Caller => ({
        kind: "agent",
        conversation: {
          kind: "helper",
          parent: { kind: "computer", device: DEVICE.id, tree },
          helper: tree,
        },
        life: "life-1",
      });
      expect(cancelled.some((of) => of(helperIn(TREE)))).toBe(true);
      expect(cancelled.some((of) => of(helperIn(otherTree)))).toBe(false);
      expect(gonePredicates.some((of) => of(helperIn(TREE)))).toBe(true);
      expect(gonePredicates.some((of) => of(helperIn(otherTree)))).toBe(false);
    }),
);

it.effect(
  "image parts cross the route's answer within COMPUTER_IMAGE_MAX_BYTES, and images past the bound fail coded RESULT_TOO_LARGE instead of dropping silently",
  () =>
    Effect.gen(function* () {
      const { agents, setResult } = yield* harness;
      const call = { build: __MATTER_BUILD__, tool: "matter_screenshot", input: {} } as const;
      setResult({ content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }] });
      expect(yield* agents.tool(DEVICE, call, paired)).toEqual({
        content: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
      });
      // A quark call returning text and a PNG carries both parts intact.
      const quarkCall = {
        build: __MATTER_BUILD__,
        tool: "matter_quark_call",
        input: { quark: "probe", operation: "snap" },
      } as const;
      setResult({
        content: [
          { type: "text", text: "caption" },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        ],
      });
      expect(yield* agents.tool(DEVICE, quarkCall, paired)).toEqual({
        content: [
          { type: "text", text: "caption" },
          { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
        ],
      });
      // Text plus an oversized image never silently drops the image to return text alone.
      setResult({
        content: [
          { type: "text", text: "caption" },
          {
            type: "image",
            mimeType: "image/png",
            data: "A".repeat(COMPUTER_IMAGE_MAX_BYTES + 1),
          },
        ],
      });
      const oversized = yield* agents.tool(DEVICE, quarkCall, paired);
      expect(typeof oversized).toBe("object");
      if (typeof oversized === "string") return;
      expect(oversized.content).toHaveLength(1);
      const first = oversized.content[0];
      expect(first?.type).toBe("text");
      if (first?.type === "text")
        expect(JSON.parse(first.text)).toMatchObject({ ok: false, code: "RESULT_TOO_LARGE" });
    }),
);

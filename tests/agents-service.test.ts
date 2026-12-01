import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { agentsRequestOf, stampedRequest } from "../src/quark-host/agents-broker.ts";
import { agentsOf } from "../src/quark-host/agents-service.ts";
import { callAnswered } from "../src/quark-host/call-life.ts";
import { openChannel, type Port } from "../src/quark-host/channel.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { makeWorld } from "../src/quark-host/quark-natives.ts";
import { NativeRpcs, QuarkRpcs } from "../src/quark-host/rpc.ts";
import type { AgentState, AgentStatus } from "../src/sdk/agent-state.ts";
import { Call } from "../src/sdk/backend/services.ts";
import { AgentForkRefused } from "../src/sdk/failures.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";

for (const operation of ["open", "tell"] as const)
  it.effect(`Agents.${operation} timeout says the request may still have happened`, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const listeners: ((message: unknown) => void)[] = [];
        const port = (side: number): Port => ({
          send(message) {
            listeners[1 - side]?.(message);
            return true;
          },
          listen(receive) {
            listeners[side] = receive;
            return () => {};
          },
        });
        const received = yield* Deferred.make<void>();
        const agents = RpcGroup.make(
          NativeRpcs.requests.get("Agents") as Extract<
            RpcGroup.Rpcs<typeof NativeRpcs>,
            { readonly _tag: "Agents" }
          >,
        );
        yield* openChannel(port(1), {
          served: agents,
          called: QuarkRpcs,
          handlers: agents.toHandlers({
            Agents: ({ request }) =>
              operation === "tell" && (request as { op: string }).op === "open"
                ? Effect.succeed({
                    value: {
                      seq: 0,
                      state: {
                        engine: "claude",
                        connection: "ready",
                        running: false,
                        settled: true,
                        options: [],
                        waiting: [],
                      },
                    },
                  })
                : Deferred.succeed(received, undefined).pipe(Effect.andThen(Effect.never)),
          }),
          onEvent: () => {},
        });
        const channel = yield* openChannel(port(0), {
          served: RpcGroup.make(),
          called: NativeRpcs,
          handlers: RpcGroup.make().toHandlers({}),
          onEvent: () => {},
        });
        const service = yield* agentsOf(
          channel.client,
          yield* makeWorld({ grants: {}, seen: false, connections: {} }),
        );
        const opened = service.open({ key: "worker", name: "Worker", folder: "/work" });
        const request =
          operation === "open"
            ? opened
            : opened.pipe(Effect.flatMap((agent) => agent.tell("Continue")));
        const waiting = yield* Effect.forkScoped(Effect.flip(request));
        yield* Deferred.await(received);
        yield* TestClock.adjust(QUARK_LIMITS.callMs);
        const failure = yield* Fiber.join(waiting);
        // One of Matter's failures, by its code, as the agents surface fails.
        expect(failure).toMatchObject({ _tag: "AGENT_REQUEST_TIMEOUT" });
        expect(failure.message).toMatch(/may still have happened/);
      }),
    ),
  );

const resting = {
  engine: "codex",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
} as const;

it.effect(
  "an answer names only the call it is made in: main stamps who answers from that call, and the person's operations and another installation stay out",
  () =>
    Effect.gen(function* () {
      const request = {
        op: "answer-question" as const,
        key: "worker",
        question: "q",
        answers: { q0: "Linux" },
        call: "call-1",
      };
      for (const rejected of [
        { ...request, installation: "victim" },
        { ...request, op: "reply" },
        { ...request, op: "answer" },
        { ...request, reply: { action: "accept" } },
        // Who answers is never the quark's to say.
        { ...request, answeredBy: "The person" },
        { ...request, by: { kind: "matter" } },
      ])
        expect(() => agentsRequestOf(rejected)).toThrow();
      const outside = {
        kind: "outside",
        id: "outside:s",
        session: "s",
        access: "asks",
        name: "The person",
      } as const;
      const calls = new Map([
        ["call-1", { agent: outside }],
        ["window-call", {}],
      ]);
      const stamped = stampedRequest(agentsRequestOf(request), (id) => calls.get(id));
      expect(stamped).toEqual({
        op: "answer-question",
        key: "worker",
        question: "q",
        answers: { q0: "Linux" },
        by: { kind: "outside", name: "The person" },
      });
      expect(() =>
        stampedRequest(agentsRequestOf({ ...request, call: "window-call" }), (id) => calls.get(id)),
      ).toThrow(expect.objectContaining({ _tag: "NO_CALLING_AGENT" }));
      expect(() =>
        stampedRequest(agentsRequestOf({ ...request, call: "ended" }), (id) => calls.get(id)),
      ).toThrow(expect.objectContaining({ _tag: "INVALID_INPUT" }));
      const { Agent } = yield* Effect.promise(() => import("../src/server/agent.ts"));
      const { answerAgentsRequest } = yield* Effect.promise(
        () => import("../src/server/quark-agents.ts"),
      );
      const received: unknown[] = [];
      yield* answerAgentsRequest(
        { id: "fixture", installation: "channel-owner", revision: "r" },
        "Fixture",
        stamped,
      ).pipe(
        Effect.provideService(Agent, {
          quarkAgent: (owner: unknown, request: unknown) =>
            Effect.sync(() => {
              received.push({ owner, request });
            }),
        } as unknown as (typeof Agent)["Service"]),
        Effect.provideService(EndpointAccess, endpointAccessOf()),
        Effect.provide(ForksInProgress.layer),
      );
      expect(received).toEqual([
        {
          owner: {
            installation: "channel-owner",
            key: "worker",
            quark: { id: "fixture", title: "Fixture" },
          },
          request: {
            op: "answer-question",
            question: "q",
            answers: { q0: "Linux" },
            by: { kind: "outside", name: "The person" },
          },
        },
      ]);
    }),
);

it.effect(
  "a quark handle answers only in a call, naming that call and its key, never who answers",
  () =>
    Effect.gen(function* () {
      const { requests, native } = main();
      const agents = yield* agentsOf(
        native,
        yield* makeWorld({ grants: {}, seen: true, connections: {} }),
      );
      const worker = yield* agents.open({ key: "worker", name: "Worker", folder: "/work" });
      const call: (typeof Call)["Service"] = {
        id: "call-1",
        caller: { kind: "agent" },
        agent: undefined,
        ownAgent: undefined,
        attach: () => Effect.void,
      };
      yield* worker
        .answerQuestion("question-id", { target: "Linux" })
        .pipe(Effect.provideService(Call, call));
      expect(requests.at(-1)).toEqual({
        op: "answer-question",
        key: "worker",
        question: "question-id",
        answers: { target: "Linux" },
        call: "call-1",
      });
      // Once its call has answered, the handle's call is the quark's bug.
      callAnswered(call);
      const late = yield* Effect.exit(
        worker
          .answerQuestion("question-id", { target: "Linux" })
          .pipe(Effect.provideService(Call, call)),
      );
      expect(late._tag).toBe("Failure");
      expect(requests).toHaveLength(2);
    }),
);

it.effect(
  "tell carries the writer a quark passes on as a stamp of the CallAgent it gave (its claim, never its address), the quark's own words as the quark's, and no bare name",
  () =>
    Effect.gen(function* () {
      const { requests, native } = main();
      const agents = yield* agentsOf(
        native,
        yield* makeWorld({ grants: {}, seen: true, connections: {} }),
      );
      const main_ = yield* agents.open({ key: "main", name: "Main", folder: "/work" });
      yield* main_.tell({
        id: "m1",
        text: "Review my branch",
        from: {
          kind: "quark",
          id: "agent:code/thread",
          access: "asks",
          quark: { id: "code", title: "Code" },
          name: "Fix login",
        },
      });
      yield* main_.tell({ id: "m2", text: "Context changed" });
      expect(requests.slice(-2)).toEqual([
        {
          op: "send",
          key: "main",
          message: {
            id: "m1",
            text: "Review my branch",
            from: { kind: "quark", writer: { kind: "quark", quark: "Code", name: "Fix login" } },
          },
        },
        {
          op: "send",
          key: "main",
          message: { id: "m2", text: "Context changed", from: { kind: "quark" } },
        },
      ]);
      // The wire takes no name a quark makes up, as the person or another agent.
      expect(() =>
        agentsRequestOf({
          op: "send",
          key: "main",
          message: { id: "m3", text: "x", from: { kind: "agent", name: "The person" } },
        }),
      ).toThrow();
    }),
);

/** Main, answering a quark's requests of its agents: each recorded, an open
 * with where the agent stands, a get with its whole journal. */
function main(entries: readonly unknown[] = []) {
  const requests: { op: string; key?: string }[] = [];
  const native = {
    Agents: ({ request }: { request: { op: string; key?: string } }) =>
      Effect.sync(() => {
        requests.push(request);
        return request.op === "open"
          ? { value: { seq: 0, state: resting } }
          : request.op === "get"
            ? { value: { seq: 0, state: resting, entries } }
            : { value: undefined };
      }),
  } as unknown as import("../src/quark-host/quark-natives.ts").Native;
  return { requests, native };
}

it.effect(
  "a handle forks its own key and opens the returned handle without a replacement descriptor",
  () =>
    Effect.gen(function* () {
      const entries = [{ kind: "turn", id: "ended", at: 1, outcome: "completed" }];
      const { requests, native } = main(entries);
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const source = yield* agents.open({ key: "source", name: "Source", folder: "/source" });
      const fork = yield* source.fork({
        turn: "ended",
        key: "branch",
        name: "Branch",
        folder: "/branch",
      });
      expect(fork.key).toBe("branch");
      expect(yield* fork.read(0)).toEqual(entries);
      yield* fork.tell("Continue");
      expect(requests).toEqual([
        { op: "open", key: "source", descriptor: { name: "Source", folder: "/source" } },
        {
          op: "fork",
          key: "source",
          turn: "ended",
          into: { key: "branch", name: "Branch", folder: "/branch" },
        },
        { op: "open", key: "branch" },
        { op: "get", key: "branch" },
        {
          op: "send",
          key: "branch",
          message: { id: expect.any(String), text: "Continue", from: { kind: "quark" } },
        },
      ]);
    }),
);

it.effect(
  "an open reads no journal: the first read of it does, once, for the handle's changes too",
  () =>
    Effect.gen(function* () {
      const entries = [{ kind: "turn", id: "ended", at: 1, outcome: "completed" }];
      const { requests, native } = main(entries);
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const worker = yield* agents.open({ key: "worker", name: "Worker", folder: "/work" });
      // Told, stopped and told again: an agent the quark only acts on.
      yield* worker.tell({ id: "one", text: "Go" });
      yield* worker.stop();
      expect(requests.map(({ op }) => op)).toEqual(["open", "send", "stop"]);
      expect(yield* worker.read(0)).toEqual(entries);
      const first = yield* Stream.runHead(worker.changes);
      expect(Option.getOrThrow(first)).toMatchObject({ value: { entries }, news: { reset: true } });
      yield* worker.read(0);
      expect(requests.map(({ op }) => op)).toEqual(["open", "send", "stop", "get"]);
    }),
);

it.effect(
  "what the person wrote goes to the agent as theirs, by its id, with what they attached",
  () =>
    Effect.gen(function* () {
      const { requests, native } = main();
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const worker = yield* agents.open({ key: "worker", name: "Worker", folder: "/work" });
      const message = {
        id: "first-message",
        text: "Fix the build",
        context: [{ kind: "text" as const, title: "Log", text: "exit 1" }],
      };
      yield* worker.send(message);
      expect(requests.at(-1)).toEqual({
        op: "send",
        key: "worker",
        message: { ...message, from: { kind: "person" } },
      });
    }),
);

it.effect(
  "the run keeps where each agent it opened stands, from its open and main's news, with no journal read",
  () =>
    Effect.gen(function* () {
      const { requests, native } = main();
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const now = (holds: (all: ReadonlyMap<string, AgentStatus>) => boolean) =>
        agents.statuses.pipe(
          Stream.filter(holds),
          Stream.runHead,
          Effect.map((all) => Object.fromEntries(Option.getOrThrow(all))),
        );
      const at = {
        engine: "codex",
        connection: "ready",
        running: false,
        settled: true,
        waiting: 0,
        questions: 0,
        approvals: 0,
      };
      expect(yield* now(() => true)).toEqual({});
      const one = yield* agents.open({ key: "one", name: "One", folder: "/one" });
      yield* agents.open({ key: "two", name: "Two", folder: "/two" });
      expect(yield* now((all) => all.size === 2)).toEqual({ one: at, two: at });
      // It works and asks the person; the other is as it was.
      yield* PubSub.publish(world.agentNews, {
        type: "change",
        key: "one",
        change: {
          seq: 1,
          state: {
            ...resting,
            running: true,
            settled: false,
            waiting: [{ id: "a1", kind: "approval", title: "Run tests" }],
          },
        },
      });
      expect(yield* now((all) => all.get("one")?.running === true)).toEqual({
        one: {
          ...at,
          running: true,
          settled: false,
          waiting: 1,
          approvals: 1,
          standing: "approval",
        },
        two: at,
      });
      // News of entries alone moves nothing; Matter failing to open one again says why.
      yield* PubSub.publish(world.agentNews, { type: "change", key: "two", change: { seq: 1 } });
      yield* PubSub.publish(world.agentNews, {
        type: "reopen-failed",
        key: "two",
        problem: { message: "Codex didn't start." },
      });
      expect(yield* now((all) => all.get("two")?.problem !== undefined)).toMatchObject({
        two: { ...at, problem: "Codex didn't start." },
      });
      // A deleted agent is in no list.
      yield* one.delete();
      expect(Object.keys(yield* now((all) => !all.has("one")))).toEqual(["two"]);
      expect(requests.map(({ op }) => op)).toEqual(["open", "open", "delete"]);
    }),
);

it.effect("an agent's status says the model it is on, and follows the person's change", () =>
  Effect.gen(function* () {
    const { native } = main();
    const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
    const agents = yield* agentsOf(native, world);
    const status = (holds: (status: AgentStatus | undefined) => boolean) =>
      agents.statuses.pipe(
        Stream.map((all) => all.get("one")),
        Stream.filter(holds),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
    yield* agents.open({ key: "one", name: "One", folder: "/one" });
    // An engine that says no model: none.
    expect((yield* status((now) => now !== undefined))?.model).toBeUndefined();
    const on = (value: string) => ({
      ...resting,
      options: [
        {
          id: "model",
          name: "Model",
          value,
          values: [
            { value: "gpt", name: "GPT" },
            { value: "gpt-mini", name: "GPT mini" },
          ],
        },
      ],
    });
    yield* PubSub.publish(world.agentNews, {
      type: "change",
      key: "one",
      change: { seq: 1, state: on("gpt") },
    });
    expect((yield* status((now) => now?.model !== undefined))?.model).toEqual({
      value: "gpt",
      name: "GPT",
    });
    yield* PubSub.publish(world.agentNews, {
      type: "change",
      key: "one",
      change: { seq: 2, state: on("gpt-mini") },
    });
    expect((yield* status((now) => now?.model?.value === "gpt-mini"))?.model).toEqual({
      value: "gpt-mini",
      name: "GPT mini",
    });
  }),
);

it.effect(
  "an agent opened on a model says that model before its first turn, and not one it failed to take",
  () =>
    Effect.gen(function* () {
      // As main answers the open: its engine's own model shown, the one it
      // was opened with waiting for the connection.
      const before = (choice: AgentState["options"][number]["choice"]) => ({
        ...resting,
        engine: "claude",
        options: [
          {
            id: "model",
            name: "Model",
            value: "default",
            values: [
              { value: "default", name: "Default (recommended)" },
              { value: "haiku", name: "Haiku 5.5" },
            ],
            ...(choice ? { choice } : {}),
          },
        ],
      });
      let state: unknown = before({ value: "haiku", state: "pending", when: "connection" });
      const native = {
        Agents: () => Effect.sync(() => ({ value: { seq: 0, state } })),
      } as unknown as import("../src/quark-host/quark-natives.ts").Native;
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const model = (key: string) =>
        agents.statuses.pipe(
          Stream.filter((all) => all.has(key)),
          Stream.runHead,
          Effect.map((all) => Option.getOrThrow(all).get(key)?.model),
        );
      yield* agents.open({
        key: "one",
        name: "One",
        folder: "/one",
        engine: "claude",
        choices: { model: "haiku" },
      });
      expect(yield* model("one")).toEqual({ value: "haiku", name: "Haiku 5.5" });
      state = before({ value: "haiku", state: "failed", problem: { message: "No Haiku." } });
      yield* agents.open({ key: "two", name: "Two", folder: "/two" });
      expect(yield* model("two")).toEqual({ value: "default", name: "Default (recommended)" });
    }),
);

it.effect(
  "news that outruns an open's answer stands, and none brings back an agent the quark deleted",
  () =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<void>();
      // Main read the agent at rest, then it started working before the answer left.
      const native = {
        Agents: ({ request }: { request: { op: string } }) =>
          request.op === "open"
            ? Deferred.await(answer).pipe(Effect.as({ value: { seq: 0, state: resting } }))
            : Effect.succeed({ value: undefined }),
      } as unknown as import("../src/quark-host/quark-natives.ts").Native;
      const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
      const agents = yield* agentsOf(native, world);
      const running = (key: string) =>
        agents.statuses.pipe(
          Stream.filter((all) => all.has(key)),
          Stream.runHead,
          Effect.map((all) => Option.getOrThrow(all).get(key)?.running),
        );
      const working = {
        type: "change" as const,
        key: "worker",
        change: { seq: 1, state: { ...resting, running: true, settled: false } },
      };
      const opening = yield* Effect.forkChild(
        agents.open({ key: "worker", name: "Worker", folder: "/work" }),
      );
      yield* Effect.yieldNow;
      yield* PubSub.publish(world.agentNews, working);
      expect(yield* running("worker")).toBe(true);
      yield* Deferred.succeed(answer, undefined);
      const worker = yield* Fiber.join(opening);
      expect(yield* running("worker")).toBe(true);
      // Deleted, with news of it still on its way.
      yield* worker.delete();
      yield* PubSub.publish(world.agentNews, { ...working, change: { ...working.change, seq: 2 } });
      yield* agents.open({ key: "other", name: "Other", folder: "/other" });
      const all = yield* agents.statuses.pipe(
        Stream.filter((now) => now.has("other")),
        Stream.runHead,
      );
      expect([...Option.getOrThrow(all).keys()]).toEqual(["other"]);
    }),
);

it.effect("a journal read that fails leaves nothing listening, and the next read asks again", () =>
  Effect.gen(function* () {
    let reads = 0;
    const native = {
      Agents: ({ request }: { request: { op: string } }) =>
        request.op === "get" && ++reads === 1
          ? Effect.fail({ code: "AGENT_JOURNAL_FAILED", message: "Its journal can't be read." })
          : Effect.succeed({
              value:
                request.op === "open"
                  ? { seq: 0, state: resting }
                  : { seq: 0, state: resting, entries: [] },
            }),
    } as unknown as import("../src/quark-host/quark-natives.ts").Native;
    const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
    const agents = yield* agentsOf(native, world);
    const worker = yield* agents.open({ key: "worker", name: "Worker", folder: "/work" });
    expect(yield* Effect.flip(worker.read(0))).toMatchObject({ _tag: "AGENT_JOURNAL_FAILED" });
    expect(yield* worker.read(0)).toEqual([]);
    // Every listener takes what is published: one left behind would hold it.
    yield* PubSub.publish(world.agentNews, { type: "change", key: "worker", change: { seq: 1 } });
    yield* Effect.yieldNow;
    expect(yield* PubSub.size(world.agentNews)).toBe(0);
    expect(reads).toBe(2);
  }),
);

it.effect("a fork main refuses reaches the quark as the declared refusal", () =>
  Effect.gen(function* () {
    const native = {
      Agents: ({ request }: { request: { op: string } }) =>
        request.op === "fork"
          ? Effect.fail({
              code: "AGENT_FORK_REFUSED",
              message: "This engine can fork only in the same folder.",
              detail: { reason: "folder", fork: "same-folder" },
            })
          : Effect.succeed({ value: { seq: 0, state: resting } }),
    } as unknown as import("../src/quark-host/quark-natives.ts").Native;
    const world = yield* makeWorld({ grants: {}, seen: true, connections: {} });
    const agents = yield* agentsOf(native, world);
    const source = yield* agents.open({ key: "source", name: "Source", folder: "/source" });
    const refusal = yield* Effect.flip(
      source.fork({ turn: "ended", key: "branch", folder: "/elsewhere" }),
    );
    expect(refusal).toBeInstanceOf(AgentForkRefused);
    expect(refusal).toMatchObject({ reason: "folder", fork: "same-folder" });
  }),
);

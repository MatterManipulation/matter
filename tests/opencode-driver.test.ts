// The OpenCode driver against recorded traffic of a real OpenCode 2.2.6
// (`tests/opencode-replay.ts`), through the fake host.
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { ANNOUNCED } from "../src/agent/agent-context.ts";
import {
  type ApprovalAnswer,
  type ApprovalRequest,
  type DriverSession,
  type EngineDriver,
  type EngineEvent,
  EngineLauncher,
  type Launch,
  type SessionStart,
} from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import { MODES } from "../src/agent/drivers/opencode-modes.ts";
import { OpenCodeServer, type Reply, serverLayer } from "../src/agent/drivers/opencode-server.ts";
import { SMALL_TOOLS_HEADER } from "../src/sdk/tool-names.ts";
import { accessAsOption, setEveryChoice } from "./every-choice.ts";
import { fakeHost } from "./fake-engine.ts";
import { type Entry, fixture, type Made, replay } from "./opencode-replay.ts";

// Every recording ran in /work, on OpenCode's free model at its lowest effort.
const start: SessionStart = {
  folder: "/work",
  mode: "supervised",
  choices: { model: "opencode/deepseek-v4.1-flash-free", effort: "low" },
};
const endpoint = { url: "http://127.0.0.1:9/mcp", token: "test-token" };
/** The message the recording `name` sent, as Matter's prompt for its turn. */
const prompt = (name: string) => {
  for (const entry of fixture(name))
    if ("http" in entry && entry.http.path.endsWith("/prompt")) {
      const text = (entry.http.sent as { text: string }).text;
      return {
        input: [{ kind: "text" as const, text }],
        turn: "turn-1",
        speaker: "person" as const,
      };
    }
  throw new Error(`${name} sent no prompt`);
};

const driverOf = (
  names: readonly (string | Entry[])[],
  extra?: (made: Made) => Reply | undefined,
) =>
  Effect.gen(function* () {
    const recorded = yield* replay(names, extra);
    // Every request the recordings made, the driver makes too, by the test's end.
    yield* Effect.addFinalizer(() =>
      recorded.unmade.pipe(Effect.flatMap((left) => Effect.sync(() => expect(left).toEqual([])))),
    );
    const driver = yield* driverFromServer.pipe(Effect.provide(recorded.layer));
    return { driver, ...recorded };
  });

it.effect("a conversation begun while more was listed hears how those tools are called now", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf([]);
    expect(driver.announced).toBe(
      `${ANNOUNCED}\n\nA quark's tool that is no longer among yours, \`matter_<quark>_<operation>\`, is now \`matter_quark_call\` with that quark and operation.`,
    );
  }).pipe(Effect.scoped),
);

/** The driver's fork, which OpenCode has. */
const forkOf = (driver: EngineDriver) => {
  if (!driver.fork) throw new Error("The OpenCode driver forks");
  return driver.fork;
};

const turn = (session: DriverSession) =>
  Stream.runCollect(session.events.pipe(Stream.takeUntil((event) => event.kind === "turn-ended")));

const tools = (events: readonly EngineEvent[]) =>
  events.flatMap((event) => (event.kind === "tool" ? [event] : []));

/** A host whose approvals the test answers, keeping each request. */
const asking = (answer: (request: ApprovalRequest) => ApprovalAnswer) => {
  const asked: ApprovalRequest[] = [];
  return {
    asked,
    host: fakeHost({
      approve: (request) =>
        Effect.sync(() => {
          asked.push(request);
          return answer(request);
        }),
    }),
  };
};

/** A host that never answers, saying when it was asked and when the request went. */
const waiting = Effect.gen(function* () {
  const asked = yield* Deferred.make<ApprovalRequest>();
  const withdrawn = yield* Deferred.make<string>();
  const host = fakeHost({
    approve: (request) =>
      Deferred.succeed(asked, request).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(withdrawn, request.id)),
      ),
  });
  return { host, asked, withdrawn };
});

/** The session the recording `name` opened first: what a resume or fork takes up. */
const sessionOf = (name: string) => {
  for (const entry of fixture(name))
    if ("http" in entry && entry.http.path === "/api/session" && entry.http.method === "POST")
      return (entry.http.answer as { data: { id: string } }).data.id;
  throw new Error(`${name} opened no session`);
};

it.effect(
  "a prompt is a turn: Matter's tools added, its command approved once, its end a checkpoint",
  () =>
    Effect.gen(function* () {
      const { driver, made } = yield* driverOf(["approve"]);
      const { asked, host } = asking(() => ({ option: "once" }));
      const session = yield* driver.open({ ...start, endpoint }, host);
      expect(session.fresh).toBe(true);
      // What it runs on, as OpenCode answered the session's start.
      expect(
        (yield* session.catalogue).options.map((option) => [option.id, option.current]),
      ).toEqual([
        ["model", "opencode/deepseek-v4.1-flash-free"],
        ["effort", "low"],
      ]);
      yield* session.prompt(prompt("approve"));
      const events = yield* turn(session);
      expect(events[0]).toEqual({ kind: "turn-started", turn: "turn-1" });
      expect(events.at(-1)).toMatchObject({
        kind: "turn-ended",
        turn: "turn-1",
        end: { outcome: "completed", checkpoint: "1", usage: { totalTokens: 12986 } },
      });
      const shell = tools(events);
      expect(shell.map((event) => event.report.status)).toEqual([
        "pending",
        "in_progress",
        "completed",
      ]);
      expect(shell[2]?.report.output).toBe("hello\n");
      expect(asked).toEqual([
        {
          id: expect.stringMatching(/^per_/),
          call: shell[0]?.call,
          title: "Run a command",
          toolKind: "execute",
          input: "echo hello",
          options: [
            { id: "once", name: "Allow", kind: "allow_once" },
            { id: "reject", name: "Decline", kind: "reject_once" },
          ],
        },
      ]);
      const requests = yield* made;
      expect(requests.find((each) => each.path.endsWith("/reply"))?.sent).toEqual({
        decision: "once",
      });
      expect(
        requests.find((each) => each.path.startsWith("/api/experimental/mcp/matter?"))?.sent,
      ).toEqual({
        config: {
          type: "remote",
          url: endpoint.url,
          headers: {
            Authorization: "Bearer test-token",
            [SMALL_TOOLS_HEADER.name]: SMALL_TOOLS_HEADER.value,
          },
          oauth: false,
          codemode: false,
        },
      });
      expect(
        requests.find((each) => each.method === "POST" && each.path === "/api/session")?.sent,
      ).toEqual({
        location: { directory: "/work" },
        agent: "build",
        permissions: MODES.supervised.rules,
        model: { providerID: "opencode", id: "deepseek-v4.1-flash-free", variant: "low" },
      });
    }),
);

/** The plan agent's own rules, as OpenCode lists them: its plan file is the one edit it allows. */
const PLAN_FILE = {
  action: "edit",
  resource: "/home/person/.opencode/plan/*",
  effect: "allow",
} as const;
const agents: Reply = {
  status: 200,
  body: {
    data: [
      {
        id: "plan",
        permissions: [{ action: "edit", resource: "*", effect: "deny" }, PLAN_FILE],
      },
    ],
  },
};

it.effect(
  "a mode changes the session's rules and agent, keeping the plan agent's own plan file; an unknown mode or choice changes nothing",
  () =>
    Effect.gen(function* () {
      const answered = (made: Made): Reply | undefined =>
        made.path.startsWith("/api/agent?")
          ? agents
          : made.method === "PATCH" || made.path.endsWith("/agent")
            ? { status: 204, body: "" }
            : undefined;
      const { driver, made, started } = yield* driverOf(["approve"], answered);
      expect(
        (yield* Effect.flip(driver.open({ ...start, mode: "bypassPermissions" }, fakeHost())))._tag,
      ).toBe("MODE_REFUSED");
      expect(yield* started).toEqual([]);
      const session = yield* driver.open(
        { ...start, endpoint },
        asking(() => ({ option: "once" })).host,
      );
      yield* session.prompt(prompt("approve"));
      yield* turn(session);
      const before = (yield* made).length;
      yield* session.setMode("plan");
      expect((yield* made).slice(before)).toEqual([
        { method: "GET", path: "/api/agent?location%5Bdirectory%5D=%2Fwork" },
        {
          method: "PATCH",
          path: `/api/session/${session.id}`,
          sent: { permissions: [...MODES.plan.rules, PLAN_FILE] },
        },
        { method: "POST", path: `/api/session/${session.id}/agent`, sent: { agent: "plan" } },
      ]);
      expect((yield* session.catalogue).mode).toBe("plan");
      expect((yield* Effect.flip(session.setMode("default")))._tag).toBe("MODE_REFUSED");
      expect(
        (yield* Effect.flip(session.setOption({ id: "model", value: "nobody/nothing" })))._tag,
      ).toBe("OPTION_REFUSED");
      expect((yield* made).length).toBe(before + 3);
    }),
);

it.effect("a decline carries the person's words, and the call shows declined", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["decline"]);
    const { asked, host } = asking(() => ({ option: "reject", note: "Not this one." }));
    const session = yield* driver.open(start, host);
    yield* session.prompt(prompt("decline"));
    const events = yield* turn(session);
    expect(asked[0]).toMatchObject({ title: "Change files", toolKind: "edit" });
    expect(asked[0]?.input).toContain("+hi");
    expect((yield* made).find((each) => each.path.endsWith("/reply"))?.sent).toEqual({
      decision: "reject",
      message: "Not this one.",
    });
    expect(tools(events).at(-1)?.report).toEqual({ status: "declined", output: "Not this one." });
    expect(events.at(-1)).toMatchObject({ end: { outcome: "completed" } });
  }),
);

it.effect("an interrupt stops the subagents too, and withdraws their approvals", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["interrupt-subagent"]);
    const { host, asked, withdrawn } = yield* waiting;
    const session = yield* driver.open(start, host);
    yield* session.prompt(prompt("interrupt-subagent"));
    const collected = yield* Effect.forkScoped(turn(session));
    const request = yield* Deferred.await(asked);
    yield* session.interrupt;
    const events = yield* Fiber.join(collected);
    expect(yield* Deferred.await(withdrawn)).toBe(request.id);
    const stopped = (yield* made)
      .filter((each) => each.path.endsWith("/interrupt"))
      .map((each) => each.path);
    const child = request.call?.split("/")[0];
    expect(stopped).toEqual([
      `/api/session/${session.id}/interrupt`,
      `/api/session/${child}/interrupt`,
    ]);
    expect(events.filter((event) => event.kind === "subagent").at(-1)).toMatchObject({
      state: "stopped",
    });
    expect(events.at(-1)).toMatchObject({ end: { outcome: "cancelled" } });
  }),
);

it.effect(
  "the engine dying mid-turn ends the turn failed, then fails the stream with how it died",
  () =>
    Effect.gen(function* () {
      const { driver } = yield* driverOf(["die"]);
      const { host, withdrawn } = yield* waiting;
      const session = yield* driver.open(start, host);
      yield* session.prompt(prompt("die"));
      const seen: EngineEvent[] = [];
      const failure = yield* Effect.flip(
        session.events.pipe(Stream.runForEach((event) => Effect.sync(() => seen.push(event)))),
      );
      const report = "OpenCode's server: it was ended by SIGKILL";
      expect(seen.at(-1)).toEqual({
        kind: "turn-ended",
        turn: "turn-1",
        end: { outcome: "failed", ended: true, report },
      });
      expect(failure).toMatchObject({ _tag: "ENGINE_ENDED", detail: { report } });
      yield* Deferred.await(withdrawn);
    }),
);

it.effect("a subagent's work is under its call, and its approval names its own call", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["subagent"]);
    const { asked, host } = asking(() => ({ option: "once" }));
    const session = yield* driver.open(start, host);
    yield* session.prompt(prompt("subagent"));
    const events = yield* turn(session);
    const subagent = events.flatMap((event) => (event.kind === "subagent" ? [event] : []));
    const call = subagent[0]?.call;
    expect(subagent[0]).toEqual({
      kind: "subagent",
      call,
      state: "running",
      description: "Run ls and report",
      runs: { engine: "opencode" },
    });
    expect(subagent).toContainEqual({
      kind: "subagent",
      call,
      state: "running",
      runs: {
        engine: "opencode",
        model: "opencode/deepseek-v4.1-flash-free",
        effort: "low",
      },
    });
    expect(subagent.at(-1)).toMatchObject({
      state: "done",
      report: expect.stringContaining("plan.md"),
    });
    const childTools = tools(events).filter((event) => event.parent === call);
    expect(childTools.map((event) => event.report.status)).toEqual([
      "pending",
      "in_progress",
      "completed",
    ]);
    expect(asked.map((request) => request.call)).toEqual([childTools[0]?.call]);
  }),
);

it.effect("a resume takes up the saved session and counts its turns for the next checkpoint", () =>
  Effect.gen(function* () {
    const saved = sessionOf("approve");
    const { driver } = yield* driverOf(["resume"]);
    const session = yield* driver.open({ ...start, resume: saved }, fakeHost());
    expect(session).toMatchObject({ id: saved, fresh: false });
    yield* session.prompt(prompt("resume"));
    expect((yield* turn(session)).at(-1)).toMatchObject({
      end: { outcome: "completed", checkpoint: "2" },
    });
  }),
);

it.effect("a resume of a session OpenCode doesn't have fails as gone", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["gone"]);
    const failure = yield* Effect.flip(
      driver.open({ ...start, resume: "ses_gone0000000000000000000000" }, fakeHost()),
    );
    expect(failure._tag).toBe("ENGINE_SESSION_GONE");
  }),
);

it.effect("a fork is cut after its checkpoint's turn, before the next message", () =>
  Effect.gen(function* () {
    const source = sessionOf("approve");
    const { driver, made } = yield* driverOf(["fork"]);
    const session = yield* forkOf(driver)(
      { ...start, from: { session: source, at: "1", folder: "/work" } },
      fakeHost(),
    );
    expect(session.fresh).toBe(false);
    expect(session.id).not.toBe(source);
    // The recording's source held two turns: the cut is the second's first message.
    const history = fixture("fork").flatMap((entry) =>
      "http" in entry && entry.http.path.includes("/message?order=asc")
        ? (entry.http.answer as { data: { id: string; type: string }[] }).data
        : [],
    );
    const firstIdle = history.findIndex((message) => message.type === "idle");
    expect((yield* made).find((each) => each.path.endsWith("/fork"))?.sent).toEqual({
      before: history[firstIdle + 1]?.id,
    });
    yield* session.prompt(prompt("fork"));
    expect((yield* turn(session)).at(-1)).toMatchObject({
      end: { outcome: "completed", checkpoint: "2" },
    });
  }),
);

// Recorded on the Studio's local model, at Matter's full access: nothing asks.
const local: SessionStart = {
  folder: "/work",
  mode: "full-access",
  choices: { model: "studio-local/qwen3.8-27b" },
};
const steerOf = (text: string, held?: Effect.Effect<void>) => ({
  input: [{ kind: "text" as const, text }],
  message: "steer-1",
  speaker: "person" as const,
  ...(held ? { held } : {}),
});
const steerFrom = (session: DriverSession) => {
  if (!session.steer) throw new Error("An OpenCode session steers");
  return session.steer;
};
const compactOf = (session: DriverSession) => {
  if (!session.compact) throw new Error("An OpenCode session compacts");
  return session.compact;
};
const until = (session: DriverSession, kind: EngineEvent["kind"]) =>
  Stream.runCollect(session.events.pipe(Stream.takeUntil((event) => event.kind === kind)));

it.effect("a steer OpenCode delivers at the running turn's next step joins that turn", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["steer-joined"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("steer-joined"));
    yield* until(session, "tool");
    const outcome = yield* steerFrom(session)(
      steerOf("Also: end your final reply with the word PINEAPPLE."),
    );
    expect(outcome).toEqual({ kind: "joined" });
    // It is the turn it was sent into that ends, and no other starts.
    const rest = yield* turn(session);
    expect(rest.filter((event) => event.kind === "turn-started")).toEqual([]);
    expect(rest.at(-1)).toMatchObject({ kind: "turn-ended", turn: "turn-1" });
    const sent = (yield* made).filter((each) => each.path.endsWith("/prompt"));
    // The prompt went with nothing running, the steer into the turn.
    expect(sent.map((each) => (each.sent as { delivery: string }).delivery)).toEqual([
      "steer",
      "steer",
    ]);
  }),
);

it.effect("Stop takes back a steer waiting for its step: it was never taken", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["steer-stop"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("steer-stop"));
    yield* until(session, "tool");
    const held = yield* Deferred.make<void>();
    const steered = yield* Effect.forkScoped(
      steerFrom(session)(steerOf("Then say PINEAPPLE.", Deferred.succeed(held, undefined))),
    );
    // OpenCode holds it for the step after the command, which Stop ends first.
    yield* Deferred.await(held);
    yield* session.interrupt;
    expect(yield* Fiber.join(steered)).toEqual({ kind: "not-taken" });
    expect((yield* turn(session)).at(-1)).toMatchObject({ end: { outcome: "cancelled" } });
    // Taken back before the stop, so OpenCode never runs it after.
    const asked = (yield* made).map((each) => each.method).slice(-2);
    expect(asked).toEqual(["DELETE", "POST"]);
  }),
);

it.effect("a message sent while OpenCode compacts starts its turn once the compaction ends", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["compact-queued"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("compact-queued"));
    yield* turn(session);
    const compacted = yield* Effect.forkScoped(compactOf(session));
    yield* until(session, "compaction");
    yield* session.prompt({
      input: [{ kind: "text", text: "What was the code word? Reply with it only." }],
      turn: "turn-2",
      speaker: "person",
    });
    yield* Fiber.join(compacted);
    const rest = yield* turn(session);
    // OpenCode takes it in the compaction's own execution: one more in its history.
    expect(
      rest.filter(
        (event) => event.kind !== "text" && event.kind !== "thought" && event.kind !== "usage",
      ),
    ).toEqual([
      { kind: "compaction", turn: null, state: "done", trigger: "manual" },
      { kind: "turn-started", turn: "turn-2" },
      expect.objectContaining({
        kind: "turn-ended",
        turn: "turn-2",
        end: expect.objectContaining({ outcome: "completed", checkpoint: "2" }),
      }),
    ]);
  }),
);

it.effect("a steer that comes to its turn after Stop isn't sent", () =>
  Effect.gen(function* () {
    // OpenCode answers taking back what it doesn't hold as done.
    const recorded = yield* replay(["steer-stop"], (made) =>
      made.method === "DELETE" ? { status: 204, body: "" } : undefined,
    );
    yield* Effect.addFinalizer(() =>
      recorded.unmade.pipe(Effect.flatMap((left) => Effect.sync(() => expect(left).toEqual([])))),
    );
    // The first steer's sending is slow: OpenCode takes it when the test says.
    const answer = yield* Deferred.make<void>();
    const slow = Layer.effect(
      OpenCodeServer,
      Effect.gen(function* () {
        const server = yield* OpenCodeServer;
        return OpenCodeServer.of({
          start: (folder, options) =>
            server.start(folder, options).pipe(
              Effect.map((connection) => ({
                ...connection,
                request: (method, path, sent) =>
                  ((sent as { text?: string } | undefined)?.text === "Then say PINEAPPLE."
                    ? Deferred.await(answer)
                    : Effect.void
                  ).pipe(Effect.andThen(connection.request(method, path, sent))),
              })),
            ),
        });
      }),
    ).pipe(Layer.provide(recorded.layer));
    const driver = yield* driverFromServer.pipe(Effect.provide(slow));
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("steer-stop"));
    yield* until(session, "tool");
    // A second steer waits behind the first's sending, and Stop behind both.
    const first = yield* Effect.forkScoped(steerFrom(session)(steerOf("Then say PINEAPPLE.")));
    yield* Effect.yieldNow;
    const second = yield* Effect.forkScoped(steerFrom(session)(steerOf("And then BANANA.")));
    yield* Effect.yieldNow;
    const stopped = yield* Effect.forkScoped(session.interrupt);
    yield* Effect.yieldNow;
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(stopped);
    expect(yield* Fiber.join(first)).toEqual({ kind: "not-taken" });
    expect(yield* Fiber.join(second)).toEqual({ kind: "not-taken" });
    // Only the first was ever sent: the second would have run after the stop.
    const steers = (yield* recorded.made).flatMap((each) => {
      const text = (each.sent as { text?: string } | undefined)?.text;
      return text === "Then say PINEAPPLE." || text === "And then BANANA." ? [text] : [];
    });
    expect(steers).toEqual(["Then say PINEAPPLE."]);
  }),
);

it.effect(
  "no option changes what OpenCode may do unasked: every model and effort goes to the session's model alone, and a mode asked for as an option is refused unsent",
  () =>
    Effect.gen(function* () {
      const recorded = fixture("approve");
      const opening = recorded.slice(
        0,
        recorded.findIndex((entry) => "http" in entry && entry.http.path.endsWith("/prompt")),
      );
      const { driver, made } = yield* driverOf([opening], (asked) =>
        asked.method === "POST" && asked.path.endsWith("/model")
          ? { status: 204, body: "" }
          : undefined,
      );
      const session = yield* driver.open({ ...start, endpoint }, fakeHost());
      const before = (yield* made).length;
      expect(yield* setEveryChoice(session)).toBeGreaterThan(2);
      expect(yield* accessAsOption(session, ["mode", "permission", "agent"])).toEqual(
        Array(3 * (yield* session.catalogue).modes.length).fill("OPTION_REFUSED"),
      );
      expect((yield* session.catalogue).mode).toBe(start.mode);
      // Its rules and agent change only with a mode: nothing here touched them.
      expect(
        new Set((yield* made).slice(before).map(({ method, path }) => `${method} ${path}`)),
      ).toEqual(new Set([`POST /api/session/${session.id}/model`]));
    }),
);

const generateInput = {
  folder: "/empty",
  prompt: "Choose",
  schema: { type: "object" },
};
const generateModel = (id: string, variants: string[]) => ({
  id,
  providerID: "provider",
  name: id,
  capabilities: { input: ["text"] },
  variants: variants.map((variant) => ({ id: variant })),
  limit: { context: 1000 },
});
// OpenCode 2.6 can serve an empty list until its providers have loaded.
const connected = { event: { type: "server.connected" } };
for (const [when, emptyReads, events] of [
  ["immediately", 0, []],
  ["before the event stream connects", 1, [connected]],
  ["on model.updated", 2, [connected, { event: { type: "model.updated" } }]],
  ["after the event stream closes", 2, [connected, { exited: "closed" }]],
] as const)
  it.effect(`OpenCode offers models that arrive ${when} with no default`, () =>
    Effect.gen(function* () {
      let reads = 0;
      const { driver } = yield* driverOf([[...events]], ({ path }) => {
        if (path.startsWith("/api/model/default?")) return { status: 200, body: { data: null } };
        if (path.startsWith("/api/model?")) {
          const data = reads++ < emptyReads ? [] : [generateModel("qwen", ["high"])];
          return { status: 200, body: { data } };
        }
        if (path.startsWith("/api/mcp?")) return { status: 200, body: { data: [] } };
        return undefined;
      });
      const { options } = yield* driver.catalogue({ folder: start.folder, mode: start.mode });
      expect(options).toEqual([
        {
          id: "model",
          name: "Model",
          current: "default",
          values: [{ value: "provider/qwen", name: "qwen" }],
        },
      ]);
    }),
  );

it.effect("an OpenCode folder with no models settles even without an update", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf([[connected]], ({ path }) => ({
      status: 200,
      body: { data: path.startsWith("/api/model/default?") ? null : [] },
    }));
    const read = yield* Effect.forkScoped(
      driver.catalogue({ folder: start.folder, mode: start.mode }),
    );
    yield* TestClock.adjust("5 seconds");
    expect((yield* Fiber.join(read)).options).toMatchObject([{ id: "model", values: [] }]);
  }),
);

const generateCatalogue = (path: string) =>
  path.startsWith("/api/model/default")
    ? { data: { id: "default-model", providerID: "provider" } }
    : {
        data: [
          generateModel("catalogue-model", ["low", "high", "max"]),
          generateModel("default-model", ["minimal", "low"]),
          generateModel("plain-model", []),
        ],
      };

for (const [mode, chosen, expectedModel] of [
  [
    "answer",
    "provider/catalogue-model",
    { providerID: "provider", id: "catalogue-model", variant: "low" },
  ],
  ["limit", undefined, { providerID: "provider", id: "default-model", variant: "minimal" }],
  ["interrupt", "provider/plain-model", { providerID: "provider", id: "plain-model" }],
] as const)
  it.effect(`OpenCode generation: ${mode}`, () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<unknown>();
      const requests = yield* Queue.unbounded<{ path: string; body: unknown }>();
      const released = yield* Deferred.make<void>();
      const driver = yield* driverFromServer.pipe(
        Effect.provideService(OpenCodeServer, {
          start: (folder, options) =>
            Effect.gen(function* () {
              expect(folder).toBe(generateInput.folder);
              // Generation has none of the person's skills or the quarks'.
              expect(options).toEqual({ isolated: true });
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              return {
                events: Stream.fromQueue(events),
                exited: Effect.never,
                track: Effect.void,
                request: (method, path, body) =>
                  Effect.gen(function* () {
                    if (method === "GET") return { status: 200, body: generateCatalogue(path) };
                    yield* Queue.offer(requests, { path, body });
                    return {
                      status: 200,
                      body: path === "/api/session" ? { data: { id: "s" } } : { data: [] },
                    };
                  }),
              };
            }),
        }),
      );
      const fiber = yield* Effect.forkScoped(
        driver.generate(chosen === undefined ? generateInput : { ...generateInput, model: chosen }),
      );
      const create = yield* Queue.take(requests);
      expect(create).toMatchObject({
        path: "/api/session",
        body: {
          permissions: [{ action: "*", resource: "*", effect: "deny" }],
          model: expectedModel,
        },
      });
      yield* Queue.offer(events, { type: "server.connected", data: {} });
      const sentPrompt = yield* Queue.take(requests);
      expect(sentPrompt.path).toBe("/api/session/s/prompt");
      expect(sentPrompt.body).toMatchObject({ id: expect.stringMatching(/^msg_/) });
      expect(JSON.stringify(sentPrompt.body)).toContain(
        JSON.stringify(generateInput.schema).replaceAll('"', '\\"'),
      );
      expect(JSON.stringify(create.body)).not.toContain("endpoint");
      if (mode === "interrupt") yield* Fiber.interrupt(fiber);
      else {
        yield* Queue.offer(events, {
          type: "session.text.ended",
          data: { sessionID: "s", assistantMessageID: "a", ordinal: 0, text: "raw answer" },
        });
        yield* Queue.offer(
          events,
          mode === "limit"
            ? {
                type: "session.execution.failed",
                data: { sessionID: "s", error: { type: "provider.quota", message: "limit" } },
              }
            : { type: "session.execution.succeeded", data: { sessionID: "s" } },
        );
        expect(yield* Fiber.join(fiber)).toEqual(
          mode === "limit" ? { kind: "limit" } : { kind: "text", text: "raw answer" },
        );
      }
      yield* Deferred.await(released);
    }),
  );

it.effect("OpenCode generation disables MCP and skill loading in the process configuration", () =>
  Effect.gen(function* () {
    let launch: Launch | undefined;
    const released = yield* Deferred.make<void>();
    const layer = serverLayer(
      { command: "/opencode", args: [], version: "2.2.6" },
      {
        OPENCODE_CONFIG: "/person/config.json",
        OPENCODE_CONFIG_CONTENT: "unsafe",
      },
    ).pipe(
      Layer.provide(
        Layer.succeed(EngineLauncher, {
          launch: (spec) =>
            Effect.gen(function* () {
              launch = spec;
              yield* Effect.addFinalizer(() => Deferred.succeed(released, undefined));
              return {
                output: Stream.make(
                  Buffer.from(
                    "server listening on http://127.0.0.1:12345\nserver password secret\n",
                  ),
                ),
                write: () => Effect.void,
                exited: Effect.never,
                track: Effect.void,
              };
            }),
        }),
      ),
    );
    yield* Effect.scoped(
      OpenCodeServer.use((server) => server.start(generateInput.folder, { isolated: true })),
    ).pipe(Effect.provide(layer));
    expect(launch?.env).toMatchObject({
      OPENCODE_CONFIG_DIR: generateInput.folder,
      OPENCODE_CONFIG: "",
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
    });
    expect(JSON.parse(launch?.env.OPENCODE_CONFIG_CONTENT ?? "null")).toMatchObject({
      plugins: ["-opencode.config.mcp", "-opencode.config.skill", "-opencode.config.instruction"],
      agents: { build: { permissions: [{ action: "*", resource: "*", effect: "deny" }] } },
    });
    yield* Deferred.await(released);
  }),
);

// The OpenCode driver against recorded traffic of a real OpenCode 2.2.6
// (`tests/opencode-replay.ts`), through the fake host.
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import type {
  ApprovalAnswer,
  ApprovalRequest,
  DriverSession,
  EngineDriver,
  EngineEvent,
  SessionStart,
} from "../src/agent/drivers/engine.ts";
import { driverFromServer } from "../src/agent/drivers/opencode.ts";
import { catalogueOf } from "../src/agent/drivers/opencode-calls.ts";
import { MODES } from "../src/agent/drivers/opencode-modes.ts";
import { OpenCodeServer, type Reply } from "../src/agent/drivers/opencode-server.ts";
import { TOOLS_FOLLOW_HEADER } from "../src/sdk/tool-names.ts";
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
            [TOOLS_FOLLOW_HEADER.name]: TOOLS_FOLLOW_HEADER.value,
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

it.effect("a mode a subagent's session doesn't take fails, and the session keeps its mode", () =>
  Effect.gen(function* () {
    let root = "";
    const answered = (made: Made): Reply | undefined => {
      if (made.path.endsWith("/agent")) return { status: 204, body: "" };
      if (made.method !== "PATCH") return undefined;
      return made.path === `/api/session/${root}`
        ? { status: 204, body: "" }
        : { status: 403, body: { _tag: "ForbiddenError", message: "No" } };
    };
    const { driver } = yield* driverOf(["subagent"], answered);
    const session = yield* driver.open(start, asking(() => ({ option: "once" })).host);
    root = session.id;
    yield* session.prompt(prompt("subagent"));
    yield* turn(session);
    expect((yield* Effect.flip(session.setMode("full-access")))._tag).toBe("MODE_REFUSED");
    expect((yield* session.catalogue).mode).toBe("supervised");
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

it.effect("an interrupt withdraws the open approval and ends the turn cancelled", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["interrupt"]);
    const { host, asked, withdrawn } = yield* waiting;
    const session = yield* driver.open(start, host);
    yield* session.prompt(prompt("interrupt"));
    const collected = yield* Effect.forkScoped(turn(session));
    yield* Deferred.await(asked);
    yield* session.interrupt;
    const events = yield* Fiber.join(collected);
    expect(yield* Deferred.await(withdrawn)).toBe((yield* Deferred.await(asked)).id);
    expect(tools(events).at(-1)?.report.status).toBe("cancelled");
    expect(events.at(-1)).toEqual({
      kind: "turn-ended",
      turn: "turn-1",
      end: { outcome: "cancelled" },
    });
    expect((yield* made).filter((each) => each.path.endsWith("/interrupt")).length).toBe(1);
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

it.effect(
  "a fork into another folder, or one asked ephemeral, is refused before anything starts",
  () =>
    Effect.gen(function* () {
      const { driver, started } = yield* driverOf([]);
      const from = { session: "ses_source", at: "1", folder: "/work" };
      const elsewhere = yield* Effect.flip(
        forkOf(driver)({ ...start, folder: "/other", from }, fakeHost()),
      );
      const ephemeral = yield* Effect.flip(
        forkOf(driver)({ ...start, from, ephemeral: true }, fakeHost()),
      );
      expect([elsewhere._tag, ephemeral._tag]).toEqual(["ENGINE_REFUSED", "ENGINE_REFUSED"]);
      expect(yield* started).toEqual([]);
    }),
);

it.effect("a turn the model can't run on fails with OpenCode's words for Matter's log", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["failed"]);
    const session = yield* driver.open(
      { ...start, choices: { model: "anthropic/claude-haiku-4-5" } },
      fakeHost(),
    );
    yield* session.prompt(prompt("failed"));
    expect(yield* turn(session)).toEqual([
      { kind: "turn-started", turn: "turn-1" },
      {
        kind: "turn-ended",
        turn: "turn-1",
        end: {
          outcome: "failed",
          // Its provider's failure: the model's, in OpenCode's words.
          model: true,
          said: "Model unavailable: anthropic/claude-haiku-4-5",
          report: "provider.no-route: Model unavailable: anthropic/claude-haiku-4-5",
        },
      },
    ]);
  }),
);

it.effect("a fresh session with no model chosen names the default endpoint's model", () =>
  Effect.gen(function* () {
    const models = fixture("decline").find(
      (entry) => "http" in entry && entry.http.path.startsWith("/api/model?"),
    );
    if (!models || !("http" in models)) throw new Error("The recording lists models");
    const list = models.http.answer as { data: { providerID: string; id: string }[] };
    // This scenario's endpoint answers with the recording's second model;
    // the model list itself says nothing about which is OpenCode's default.
    const own = list.data[1];
    if (!own) throw new Error("The recording lists a second model");
    const made: Made[] = [];
    const driver = yield* driverFromServer.pipe(
      Effect.provideService(OpenCodeServer, {
        start: () =>
          Effect.succeed({
            events: Stream.concat(
              Stream.make({ type: "server.connected", data: {} }),
              Stream.never,
            ),
            exited: Effect.never,
            track: Effect.void,
            request: (method, path, sent) =>
              Effect.sync(() => {
                made.push({ method, path, sent });
                if (method === "GET" && path.startsWith("/api/model/default?"))
                  return { status: 200, body: { data: own } };
                if (method === "GET" && path.startsWith("/api/model?"))
                  return { status: 200, body: models.http.answer };
                if (method === "GET" && path.startsWith("/api/mcp?"))
                  return { status: 200, body: { data: [] } };
                if (method === "POST" && path === "/api/session")
                  return {
                    status: 200,
                    body: { data: { id: "fresh", location: { directory: "/work" } } },
                  };
                throw new Error(`Unexpected ${method} ${path}`);
              }),
          }),
      }),
    );
    const session = yield* driver.open({ ...start, choices: {} }, fakeHost());
    expect((yield* session.catalogue).options[0]).toMatchObject({
      id: "model",
      current: "default",
      default: `${own.providerID}/${own.id}`,
    });
    expect(made.filter((request) => request.path.startsWith("/api/model/default?"))).toEqual([
      {
        method: "GET",
        path: "/api/model/default?location%5Bdirectory%5D=%2Fwork",
        sent: undefined,
      },
    ]);
  }),
);

it("OpenCode's list holds its models, names the one it runs unchosen, and offers that model's variants", () => {
  const model = (id: string, variants: string[]) => ({
    id,
    providerID: "opencode",
    name: id.toUpperCase(),
    capabilities: { input: ["text"] },
    variants: variants.map((variant) => ({ id: variant })),
    limit: { context: 200_000 },
  });
  const models = [model("big", ["low", "xhigh"]), model("small", [])];
  const options = catalogueOf(models, undefined, "default", "supervised", "opencode/big").options;
  expect(options).toEqual([
    {
      id: "model",
      name: "Model",
      current: "default",
      values: [
        { value: "opencode/big", name: "BIG" },
        { value: "opencode/small", name: "SMALL" },
      ],
      default: "opencode/big",
    },
    // OpenCode names no variant as a model's default.
    {
      id: "effort",
      name: "Effort",
      current: "default",
      values: [
        { value: "low", name: "Low" },
        { value: "xhigh", name: "Extra high" },
      ],
    },
  ]);
  // With no default configured, it names none.
  expect(catalogueOf(models, undefined, "default", "supervised").options[0]).not.toHaveProperty(
    "default",
  );
});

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

it.effect("a steer sent as the turn ended runs once, as a turn of its own its start names", () =>
  Effect.gen(function* () {
    const { driver, made } = yield* driverOf(["steer-later"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("steer-later"));
    yield* turn(session);
    const outcome = yield* steerFrom(session)(steerOf("Now say bye in one word."));
    expect(outcome).toEqual({ kind: "later" });
    const own = yield* turn(session);
    expect(own[0]).toEqual({
      kind: "turn-started",
      turn: `opencode:${session.id}:2`,
      message: "steer-1",
    });
    expect(own.at(-1)).toMatchObject({
      turn: `opencode:${session.id}:2`,
      end: { outcome: "completed", checkpoint: "2" },
    });
    expect((yield* made).filter((each) => each.path.endsWith("/prompt"))).toHaveLength(2);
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

it.effect("Compact runs between turns, in no turn, and answers once it has compacted", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["compact"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("compact"));
    // Not while a turn runs.
    expect((yield* Effect.flip(compactOf(session)))._tag).toBe("ENGINE_BUSY");
    yield* turn(session);
    yield* compactOf(session);
    const compaction = yield* Stream.runCollect(
      session.events.pipe(
        Stream.takeUntil((event) => event.kind === "compaction" && event.state === "done"),
      ),
    );
    expect(compaction).toEqual([
      { kind: "compaction", turn: null, state: "running", trigger: "manual" },
      { kind: "compaction", turn: null, state: "done", trigger: "manual" },
    ]);
    // The next turn's checkpoint counts the compaction's execution too.
    yield* session.prompt({
      input: [{ kind: "text", text: "What was the code word? Reply with it only." }],
      turn: "turn-2",
      speaker: "person",
    });
    expect((yield* turn(session)).at(-1)).toMatchObject({
      turn: "turn-2",
      end: { outcome: "completed", checkpoint: "3" },
    });
  }),
);

it.effect("a compaction OpenCode fails fails Compact, in OpenCode's words", () =>
  Effect.gen(function* () {
    // The recording, with its compaction failed where it ended.
    const failed = fixture("compact").map((entry) =>
      "event" in entry && (entry.event as { type: string }).type === "session.compaction.ended"
        ? {
            event: {
              type: "session.compaction.failed",
              data: {
                sessionID: sessionOf("compact"),
                reason: "manual",
                error: { type: "api", message: "The model refused to summarize" },
              },
            },
          }
        : entry,
    );
    const { driver } = yield* driverOf([failed]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("compact"));
    yield* turn(session);
    const error = yield* Effect.flip(compactOf(session));
    expect(error).toMatchObject({
      _tag: "COMPACT_FAILED",
      detail: { report: "The model refused to summarize" },
    });
    yield* session.prompt({
      input: [{ kind: "text", text: "What was the code word? Reply with it only." }],
      turn: "turn-2",
      speaker: "person",
    });
    yield* turn(session);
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

it.effect("a message sent before OpenCode says its compaction started still waits behind it", () =>
  Effect.gen(function* () {
    const { driver } = yield* driverOf(["compact-queued"]);
    const session = yield* driver.open(local, fakeHost());
    yield* session.prompt(prompt("compact-queued"));
    yield* turn(session);
    const compacted = yield* Effect.forkScoped(compactOf(session));
    // Compact is asked and nothing of it has been heard yet: the message goes
    // queued, as the recording has it, never as a steer that would overtake it.
    yield* Effect.yieldNow;
    yield* session.prompt({
      input: [{ kind: "text", text: "What was the code word? Reply with it only." }],
      turn: "turn-2",
      speaker: "person",
    });
    yield* Fiber.join(compacted);
    const rest = yield* turn(session);
    expect(rest.some((event) => event.kind === "turn-ended" && event.turn === "turn-2")).toBe(true);
  }),
);

it.effect("Stop takes back a steer still being sent only once OpenCode has answered it", () =>
  Effect.gen(function* () {
    const recorded = yield* replay(["steer-stop"]);
    yield* Effect.addFinalizer(() =>
      recorded.unmade.pipe(Effect.flatMap((left) => Effect.sync(() => expect(left).toEqual([])))),
    );
    // The steer's sending is slow: OpenCode answers it when the test says.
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
    const steered = yield* Effect.forkScoped(steerFrom(session)(steerOf("Then say PINEAPPLE.")));
    yield* Effect.yieldNow;
    const stopped = yield* Effect.forkScoped(session.interrupt);
    yield* Effect.yieldNow;
    // Taking it back before OpenCode held it would leave it to run after the stop.
    expect((yield* recorded.made).some((each) => each.method === "DELETE")).toBe(false);
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(stopped);
    expect(yield* Fiber.join(steered)).toEqual({ kind: "not-taken" });
    expect((yield* turn(session)).at(-1)).toMatchObject({ end: { outcome: "cancelled" } });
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

it.effect(
  "a read-only session's first message goes with OpenCode's Plan mode reminder, as one turn",
  () =>
    Effect.gen(function* () {
      const { driver, made } = yield* driverOf(["plan-first-prompt"]);
      const session = yield* driver.open({ ...local, mode: "plan" }, fakeHost());
      yield* session.prompt(prompt("plan-first-prompt"));
      const events = yield* turn(session);
      // The reminder OpenCode queued as the session opened is read with the
      // message, never answered alone in a turn of its own before it.
      expect(events.filter((event) => event.kind.startsWith("turn-"))).toEqual([
        { kind: "turn-started", turn: "turn-1" },
        expect.objectContaining({ kind: "turn-ended", turn: "turn-1" }),
      ]);
      const sent = (yield* made).filter((each) => each.path.endsWith("/prompt"));
      expect(sent.map((each) => (each.sent as { delivery: string }).delivery)).toEqual(["steer"]);
    }),
);

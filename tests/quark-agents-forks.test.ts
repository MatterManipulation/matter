import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { engineChoice } from "../src/agent/engines.ts";
import { startHome } from "../src/home/home-format.ts";
import { agentsRequestOf, type StampedAgentsRequest } from "../src/quark-host/agents-broker.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import type { CodedFailure } from "../src/sdk/coded-error.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { Agent } from "../src/server/agent.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { answerAgentsRequest } from "../src/server/quark-agents.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import { KIT_COMMAND, testHost } from "./host-fixture.ts";
import type { NativeAgentsHandler } from "./native-handlers.ts";
import { callNow } from "./page-call.ts";

const identity = { id: "projects", installation: "projects-1", revision: "r1" };

/** Matter's agents as a quark's get reaches them: an agent recorded once
 * main's fork of it is made, and one a get with a descriptor makes. */
function agents() {
  const recorded = new Set<string>();
  const agent = {
    quarkAgent: (owner: { key: string }, request: { descriptor?: unknown }) =>
      Effect.suspend(() => {
        if (request.descriptor) recorded.add(owner.key);
        if (!recorded.has(owner.key))
          return Effect.fail(
            matterFailureOf({
              code: "AGENT_NOT_FOUND",
              message: `No agent ${owner.key} is recorded.`,
            }),
          );
        return Effect.succeed({
          seq: 0,
          settled: true,
          view: {
            engine: "claude",
            auth: { state: "unknown" },
            connection: { state: "ready" },
            options: [],
            running: false,
            queued: [],
            approvals: [],
            questions: [],
            commands: [],
          },
          entries: [],
        });
      }),
  } as unknown as Agent["Service"];
  return { agent, recorded };
}

const publicSnapshot = {
  seq: 0,
  state: {
    engine: "claude",
    connection: "ready",
    running: false,
    settled: true,
    options: [],
    waiting: [],
  },
  entries: [],
} as const;

const descriptor = { name: "Chat", engine: "claude", folder: "/tmp/chat" } as const;
/** The forks of quarks' agents main is making, as its layer makes them,
 * read through promises as these tests read them. */
function newForks() {
  const service = Effect.runSync(
    Effect.scoped(Effect.map(Layer.build(ForksInProgress.layer), Context.get(ForksInProgress))),
  );
  return {
    service,
    hold: (installation: string, key: string) => {
      const release = Effect.runSync(service.hold(installation, key));
      return (made: boolean) => Effect.runSync(release(made));
    },
    made: (installation: string, key: string) => Effect.runPromise(service.made(installation, key)),
  };
}
type Forks = ReturnType<typeof newForks>;
/** A quark's request of its agents, as main answers it. */
const answer = (agent: Agent["Service"], forks: Forks, request: StampedAgentsRequest) =>
  Effect.runPromise(
    answerAgentsRequest(identity, "Projects", request).pipe(
      Effect.provideService(Agent, agent),
      Effect.provideService(EndpointAccess, endpointAccessOf()),
      Effect.provideService(ForksInProgress, forks.service),
    ),
  );
const get = (agent: Agent["Service"], forks: Forks, key: string, made?: "made") =>
  answer(agent, forks, { op: "open", key, ...(made ? { descriptor } : {}) }).then(
    () => "found",
    (error: CodedFailure) => error.code,
  );

it.effect(
  "a get of a fork's key waits from the hook's answer until main's fork of it settles, and finds no agent once it failed",
  () =>
    Effect.promise(async () => {
      const forks = newForks();
      const { agent, recorded } = agents();
      recorded.add("chat");
      // The hook answered `chat-fork`: a get of it now waits for the fork.
      const made = forks.hold(identity.installation, "chat-fork");
      const waiting = get(agent, forks, "chat-fork");
      // A get of any other key, the parent's among them, goes on.
      expect(await get(agent, forks, "chat")).toBe("found");
      recorded.add("chat-fork");
      made(true);
      expect(await waiting).toBe("found");

      // A fork that failed made nothing: the get that waited finds no agent,
      // even one that would make it, which would be an empty conversation.
      const failed = forks.hold(identity.installation, "chat-fork-2");
      const late = get(agent, forks, "chat-fork-2", "made");
      failed(false);
      expect(await late).toBe("AGENT_NOT_FOUND");
      expect(recorded.has("chat-fork-2")).toBe(false);
    }),
);

it.effect(
  "a quark reads the five engines and their limits, before Matter's agent has said anything",
  () =>
    Effect.promise(async () => {
      const engines = await answer(
        { view: Effect.runSync(SubscriptionRef.make(null)) } as unknown as Agent["Service"],
        newForks(),
        { op: "engines" },
      );
      expect(engines).toEqual(
        ["claude", "codex", "opencode", "pi", "antigravity"].map((id) => engineChoice(id as "pi")),
      );
    }),
);

it.effect(
  "an open answers where the agent stands and none of its journal; a get answers the journal",
  () =>
    Effect.promise(async () => {
      const { agent, recorded } = agents();
      recorded.add("chat");
      const ask = (op: "open" | "get") => answer(agent, newForks(), { op, key: "chat" });
      // With the journal sequence it was read at, which orders it against news.
      expect(await ask("open")).toEqual({
        seq: 0,
        state: expect.objectContaining({ engine: "claude" }),
      });
      expect(await ask("get")).toMatchObject({ seq: 0, entries: [] });
    }),
);

it.effect(
  "a quark's choice and move reach its own agent as the person's picker sends them, and its mode is no request it can make",
  () =>
    Effect.promise(async () => {
      const asked: { owner: unknown; request: unknown }[] = [];
      const agent = {
        quarkAgent: (owner: unknown, request: unknown) =>
          Effect.sync(() => void asked.push({ owner, request })),
      } as unknown as Agent["Service"];
      await answer(agent, newForks(), {
        op: "set-option",
        key: "chat",
        option: "effort",
        value: "high",
      });
      await answer(agent, newForks(), {
        op: "switch-engine",
        key: "chat",
        engine: "codex",
        model: "gpt-6",
      });
      const owner = {
        installation: identity.installation,
        key: "chat",
        quark: { id: identity.id, title: "Projects" },
      };
      expect(asked).toEqual([
        { owner, request: { op: "set-option", option: "effort", value: "high" } },
        { owner, request: { op: "switch-engine", engine: "codex", model: "gpt-6" } },
      ]);
      // How much it may do unasked is the person's: no request names it.
      for (const request of [
        { op: "set-mode", key: "chat", mode: "own" },
        { op: "set-option", key: "chat", option: "model", value: "opus", mode: "own" },
        { op: "switch-engine", key: "chat", engine: "codex", access: "own" },
      ])
        expect(() => agentsRequestOf(request)).toThrow(
          expect.objectContaining({ code: "INVALID_INPUT" }),
        );
    }),
);

it.effect("a fork that failed before its quark's get came refuses that get, once", () =>
  Effect.promise(async () => {
    const forks = newForks();
    const { agent, recorded } = agents();
    forks.hold(identity.installation, "chat-fork")(false);
    expect(await get(agent, forks, "chat-fork", "made")).toBe("AGENT_NOT_FOUND");
    expect(recorded.has("chat-fork")).toBe(false);
    // Told, the quark may make an agent of that key afresh.
    expect(await get(agent, forks, "chat-fork", "made")).toBe("found");
  }),
);

it.effect("a key held again by a newer fork is released only by that fork", () =>
  Effect.promise(async () => {
    const forks = newForks();
    const first = forks.hold("i", "k");
    const second = forks.hold("i", "k");
    first(true);
    let done = false;
    void forks.made("i", "k").then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    second(true);
    expect(await forks.made("i", "k")).toBe(true);
  }),
);

const build = (folder: string, agents?: NativeAgentsHandler) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-agents-"))),
      (path) => removeTree(path).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const home = join(root, "home");
    const installed = yield* Effect.promise(async () => {
      await startHome(home);
      await promisify(execFile)(process.execPath, [
        KIT_COMMAND,
        "build",
        folder,
        "--out",
        join(root, "package"),
      ]);
      await installQuark(home, join(root, "package"), { source: { kind: "folder", path: folder } });
      return loadInstalledQuarks(home);
    });
    const host = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const host = testHost(installed, home, { agents });
        await host.start();
        return host;
      }),
      (host) => Effect.promise(() => host.dispose()),
    );
    return { host, installed };
  });

it.live(
  "open and tell reach only the channel's installation, retain failures, and forks use its service",
  () =>
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const { host, installed } = yield* build(
        "tests/fixtures/agents-probe",
        async (identity, request) => {
          requests.push({ identity, request });
          if (request.op === "send" && request.message.text === "refuse")
            throw matterFailureOf({
              code: "AGENT_JOURNAL_FAILED",
              message: "Chosen failure words",
            });
          return request.op === "open" ? { seq: 0, state: publicSnapshot.state } : {};
        },
      );
      const quark = installed[0];
      expect(quark?.manifest.forks).toBe(true);
      const call = (member: string, input?: { text: string }) =>
        callNow(host, "agents-probe", { service: "agents-probe.probe", member, input });
      expect(yield* Effect.promise(() => call("tell", { text: "Hello" }))).toBe("chat");
      expect(requests).toEqual([
        {
          identity: {
            id: "agents-probe",
            installation: quark?.installation,
            revision: quark?.revision,
          },
          request: {
            op: "open",
            key: "chat",
            descriptor: {
              name: "Chat",
              folder: "/chosen/folder",
              instructions: "Chosen instructions",
            },
          },
        },
        {
          identity: {
            id: "agents-probe",
            installation: quark?.installation,
            revision: quark?.revision,
          },
          request: {
            op: "send",
            key: "chat",
            message: { id: expect.any(String), text: "Hello", from: { kind: "quark" } },
          },
        },
      ]);
      expect(yield* Effect.promise(() => call("failure"))).toEqual({
        code: "AGENT_JOURNAL_FAILED",
        message: "Chosen failure words",
      });
      const placed: unknown[] = [];
      expect(
        yield* Effect.promise(() =>
          host.askFork(
            quark?.installation ?? "",
            { from: "chat", name: "Chat", summary: false },
            (place) => placed.push(place),
          ),
        ),
      ).toEqual({ key: "chat-fork", name: "Chat copy", place: "Forks" });
      expect(placed).toEqual([{ key: "chat-fork", name: "Chat copy", place: "Forks" }]);
      // A hook that refuses says so in the quark's own code and words, and places nothing.
      yield* Effect.promise(() =>
        expect(
          host.askFork(
            quark?.installation ?? "",
            { from: "closing", name: "Chat", summary: false },
            (place) => placed.push(place),
          ),
        ).rejects.toMatchObject({
          code: "CHAT_CLOSING",
          message: "Chat is closing.",
          guidance: "Fork another chat.",
        }),
      );
      expect(placed).toHaveLength(1);
      yield* Effect.promise(() => host.dispose());
      yield* Effect.promise(() =>
        expect(call("tell", { text: "After stop" })).rejects.toMatchObject({
          code: "QUARK_NOT_RUNNING",
        }),
      );
      expect(requests).toHaveLength(3);
    }),
);

it.live("a subagent's worktree is asked of its tree's own quark, whose refusals are its own", () =>
  Effect.gen(function* () {
    const { host, installed } = yield* build(
      "tests/fixtures/agents-probe",
      async () => publicSnapshot,
    );
    const installation = installed[0]?.installation ?? "";
    const helper = "a".repeat(32);
    const ask = { agent: "chat", helper, name: "Row icons" };
    const copies = host.copies;
    expect(yield* Effect.promise(() => copies.plan(installation, ask))).toEqual({
      copy: `copy-of-${helper}`,
      folder: "/copies/chat",
      label: "code/row-icons",
      told: "From the lead. Take it: git merge code/row-icons",
    });
    expect(
      yield* Effect.promise(() => copies.plan(installation, { ...ask, starter: "copy-1" })),
    ).toMatchObject({ told: "From copy-1. Take it: git merge code/row-icons" });
    expect(yield* Effect.promise(() => copies.open(installation, "copy-1"))).toEqual({
      instructions: "Commit in copy-1 before you end.",
    });
    const refused = (asked: Promise<unknown>) =>
      Effect.promise(() =>
        asked.then(
          () => "answered",
          (error: CodedFailure) => [error.code, error.message],
        ),
      );
    expect(yield* refused(copies.plan(installation, { ...ask, name: "refuse" }))).toEqual([
      "CHAT_CLOSING",
      "chat is closing.",
    ]);
    expect(yield* refused(copies.open(installation, "gone"))).toEqual([
      "CHAT_CLOSING",
      "gone is closing.",
    ]);
    // A folder that isn't absolute is never where an engine works.
    expect((yield* refused(copies.plan(installation, { ...ask, name: "relative" })))[0]).not.toBe(
      "answered",
    );
    expect((yield* refused(copies.plan(installation, { ...ask, helper: "short" })))[0]).toBe(
      "INVALID_INPUT",
    );
    yield* Effect.promise(() => host.dispose());
    expect((yield* refused(copies.plan(installation, ask)))[0]).toBe("QUARK_NOT_RUNNING");
    expect((yield* refused(copies.open(installation, "copy-1")))[0]).toBe("QUARK_NOT_RUNNING");
  }),
);

it.live("a quark without Copies gives a subagent no worktree", () =>
  Effect.gen(function* () {
    const { host, installed } = yield* build("tests/fixtures/greeter");
    const ask = { agent: "chat", helper: "a".repeat(32), name: "Row icons" };
    yield* Effect.promise(() =>
      expect(host.copies.plan(installed[0]?.installation ?? "", ask)).rejects.toMatchObject({
        code: "SUBAGENT_NO_WORKTREE",
      }),
    );
  }),
);

it.live("ending a run aborts an agent request still waiting at main's boundary", () =>
  Effect.gen(function* () {
    const waiting = yield* Deferred.make<void>();
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    let pendingSignal: AbortSignal | undefined;
    const { host } = yield* build(
      "tests/fixtures/agents-probe",
      async (_identity, request, signal) => {
        if (request.op !== "send") return publicSnapshot;
        pendingSignal = signal;
        await run(Deferred.succeed(waiting, undefined));
        return new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    );
    const call = callNow(host, "agents-probe", {
      service: "agents-probe.probe",
      member: "tell",
      input: { text: "Wait" },
    }).catch((error) => error.code);
    yield* Deferred.await(waiting);
    yield* Effect.promise(() => host.dispose());
    expect(pendingSignal?.aborted).toBe(true);
    expect(yield* Effect.promise(() => call)).toBe("QUARK_NOT_RUNNING");
  }),
);

it.live("a quark without Forks offers no fork", () =>
  Effect.gen(function* () {
    const { host, installed } = yield* build("tests/fixtures/greeter");
    expect(installed[0]?.manifest.forks).toBeUndefined();
    yield* Effect.promise(() =>
      expect(
        host.askFork(installed[0]?.installation ?? "", {
          from: "chat",
          name: "Chat",
          summary: false,
        }),
      ).rejects.toMatchObject({ code: "UNKNOWN_METHOD" }),
    );
  }),
);

it.live(
  "the complete agent surface keeps broker answers, descriptor choices and message identity",
  () =>
    Effect.gen(function* () {
      const requests: { identity: unknown; request: unknown }[] = [];
      const list = [
        {
          key: "other",
          descriptor: { name: "Other", folder: "/other", engine: "codex" },
          engine: "codex",
        },
      ];
      // With no agent of its own to read them from.
      const engines = [engineChoice("codex"), engineChoice("pi")];
      const options = {
        options: [
          {
            id: "model",
            name: "Model",
            value: "chosen",
            values: [{ value: "chosen", name: "Chosen" }],
          },
        ],
      };
      const { host, installed } = yield* build(
        "tests/fixtures/agents-probe",
        async (identity, request) => {
          requests.push({ identity, request });
          return request.op === "open"
            ? { seq: 0, state: publicSnapshot.state }
            : request.op === "get"
              ? publicSnapshot
              : request.op === "list"
                ? list
                : request.op === "engines"
                  ? engines
                  : request.op === "options"
                    ? options
                    : undefined;
        },
      );
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "methods" }),
        ),
      ).toEqual({ list, engines, options });
      expect(requests.map(({ request }) => request)).toEqual([
        {
          op: "open",
          key: "chat",
          descriptor: {
            name: "Chat",
            folder: "/chosen/folder",
            instructions: "Chosen instructions",
          },
        },
        {
          op: "open",
          key: "other",
          descriptor: {
            name: "Other",
            folder: "/other",
            engine: "codex",
            choices: { model: "chosen" },
            place: "Work",
            access: "read",
          },
        },
        { op: "list" },
        { op: "engines" },
        { op: "options", engine: "codex" },
        {
          op: "send",
          key: "other",
          message: {
            id: "same-message",
            text: "With context",
            from: { kind: "quark" },
            context: [{ kind: "text", title: "Context", text: "Chosen context" }],
            gluons: [],
          },
        },
        { op: "stop", key: "other" },
        { op: "retry", key: "other" },
        { op: "set-option", key: "other", option: "model", value: "chosen" },
        { op: "switch-engine", key: "other", engine: "claude", model: "opus" },
        { op: "switch-engine", key: "other", engine: "codex" },
        { op: "delete", key: "other" },
      ]);
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "spoof" }),
        ),
      ).toBe("INVALID_INPUT");
      expect(requests).toHaveLength(12);
      for (const { identity } of requests)
        expect(identity).toEqual({
          id: "agents-probe",
          installation: installed[0]?.installation,
          revision: installed[0]?.revision,
        });
    }),
);

it.live(
  "only the owning installation receives journal news and pages contain its updated entries",
  () =>
    Effect.gen(function* () {
      const { host, installed } = yield* build(
        "tests/fixtures/agents-probe",
        async () => publicSnapshot,
      );
      const entry = { kind: "turn", id: "ended", at: 1, outcome: "completed" } as const;
      const event = {
        type: "change",
        key: "chat",
        change: { seq: 1, state: { ...publicSnapshot.state, engine: "codex" }, entries: [entry] },
      } as const;
      host.agentsNews("another-installation", event);
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "page" }),
        ),
      ).toEqual([]);
      host.agentsNews(installed[0]?.installation ?? "", event);
      const news = yield* Effect.promise(() =>
        callNow(host, "agents-probe", { service: "agents-probe.probe", member: "news" }),
      );
      expect(news).toEqual({
        value: { state: event.change.state, entries: [entry] },
        news: { state: event.change.state, entries: [entry] },
      });
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "page" }),
        ),
      ).toEqual([entry]);
      const installation = installed[0]?.installation ?? "";
      const problem = { code: "AGENT_UNAVAILABLE", message: "Could not reopen" };
      host.agentsNews(installation, { type: "reopen-failed", key: "chat", problem });
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "failedNews" }),
        ),
      ).toEqual({
        value: { state: event.change.state, entries: [entry], failure: problem },
        news: { reset: true },
      });
      host.agentsNews(installation, {
        type: "reopened",
        key: "chat",
        snapshot: { seq: 0, state: event.change.state, entries: [] },
      });
      expect(
        yield* Effect.promise(() =>
          callNow(host, "agents-probe", { service: "agents-probe.probe", member: "reopenedNews" }),
        ),
      ).toEqual({ value: { state: event.change.state, entries: [] }, news: { reset: true } });
    }),
);

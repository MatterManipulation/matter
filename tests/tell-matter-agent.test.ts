import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import { afterEach, expect, test, vi } from "vitest";
import type { QuarkAgentSnapshot } from "../src/agent/conversation-news.ts";
import type { ConversationItem, ToAgent } from "../src/agent/protocol.ts";
import { publicSnapshot } from "../src/agent/public-agent.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { OwnAgents } from "../src/quark-host/ports.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { agentStandingOf } from "../src/sdk/agent-state.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import {
  AgentEnded,
  AgentNotRunning,
  AgentProcessesRunning,
} from "../src/server/agent/failures.ts";
import { Agent } from "../src/server/agent.ts";
import { QuietTurns } from "../src/server/attention.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WebDesk } from "../src/server/desks.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { hostPortsLayer } from "../src/server/host-ports.ts";
import { MainNews } from "../src/server/main-news.ts";
import { Palettes } from "../src/server/palette.ts";
import { QuarkNotices } from "../src/server/quark-notifications.ts";
import { Scheduler } from "../src/server/scheduler.ts";
import { WebRoutes } from "../src/server/web-routes.ts";
import { Windows } from "../src/server/window-handlers.ts";
import { tempFolder } from "./temp-folder.ts";

vi.mock("../src/agent/agent-wire.ts", () => ({
  send: () => {},
  log: { write: () => {} },
}));

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Boots Matter's real agent service in a throwaway home with no engines installed,
 * wired beneath `hostPortsLayer`'s `OwnAgents` port. */
async function booted() {
  const home = await tempFolder("tell-matter-home");
  const emptyBin = await tempFolder("tell-matter-bin");
  const prev = { PATH: process.env.PATH, HOME: process.env.HOME };
  process.env.PATH = emptyBin;
  process.env.HOME = home;
  cleanups.push(async () => {
    for (const [key, value] of Object.entries(prev))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });

  const { makeAgent } = await import("../src/agent/agent-service.ts");
  const scope = await Effect.runPromise(Scope.make());
  const homeLayer = HomeFiles.layer.pipe(Layer.provide(Home.opened(home)));
  const files = await Effect.runPromise(Layer.buildWithScope(homeLayer, scope));
  const start: Extract<ToAgent, { type: "start" }> = {
    type: "start",
    home,
    mcp: { url: "http://127.0.0.1:9/mcp", token: "test" },
    person: {},
  };
  const agent = await Effect.runPromise(
    makeAgent(start, () => Effect.void).pipe(Effect.provide(files), Scope.provide(scope)),
  );
  cleanups.push(async () => {
    await Effect.runPromise(agent.quit().pipe(Effect.ensuring(Scope.close(scope, Exit.void))));
  });

  let asked = 0;
  const toConversation = (to: ConversationAddress, item: ConversationItem) =>
    agent.handle({ type: "conversation", id: `conv-${++asked}`, to, item });

  const installed = Effect.runSync(Ref.make([]));
  const ports = await Effect.runPromise(
    Layer.buildWithScope(
      hostPortsLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Home.opened(home),
            homeLayer,
            Layer.succeed(QuarkStates, { installed } as unknown as QuarkStates["Service"]),
            Layer.succeed(Agent, { toConversation } as unknown as Agent["Service"]),
            MainNews.layer,
            Layer.succeed(QuietTurns, {} as QuietTurns["Service"]),
            Layer.succeed(Scheduler, {} as Scheduler["Service"]),
            Layer.succeed(ForksInProgress, {} as ForksInProgress["Service"]),
            Layer.succeed(EndpointAccess, {} as EndpointAccess["Service"]),
            Layer.succeed(Confirmations, {} as Confirmations["Service"]),
            Layer.succeed(QuarkSecrets, {} as QuarkSecrets["Service"]),
            Layer.succeed(WebDesk, {} as WebDesk["Service"]),
            Layer.succeed(WebRoutes, {} as WebRoutes["Service"]),
            Layer.succeed(QuarkNotices, {} as QuarkNotices["Service"]),
            Layer.succeed(Windows, {} as Windows["Service"]),
            Layer.succeed(Palettes, {} as Palettes["Service"]),
          ),
        ),
      ),
      scope,
    ),
  );

  return {
    home,
    agent,
    tell: (text: string) =>
      Effect.runPromiseExit(
        OwnAgents.use((own) =>
          own.tell({ id: "slides", title: "Slides" }, { kind: "matter" }, text),
        ).pipe(Effect.provide(ports)),
      ),
    handle: (message: ToAgent) => Effect.runPromise(agent.handle(message)),
  };
}

test("a quark hand-off to Matter's agent with no engine chosen fails AGENT_NO_ENGINE at once and keeps nothing for later", async () => {
  const { tell, handle } = await booted();

  // Before an engine is chosen, telling Matter's agent fails immediately with clear words.
  const refused = await tell("Review slide 3");
  expect(Exit.isFailure(refused)).toBe(true);
  if (Exit.isFailure(refused)) {
    const failure = refused.cause.reasons[0];
    expect(failure?._tag === "Fail" ? failure.error : undefined).toMatchObject({
      code: "AGENT_NO_ENGINE",
      message: "No agent is chosen in Matter yet.",
      guidance: "Choose an agent in Matter, then try again.",
    });
  }

  // Choosing an engine afterwards delivers nothing from the refused hand-off.
  await handle({ type: "choose", id: "choose-1", engine: "claude" });
  const before = (await handle({
    type: "conversation-read",
    id: "snap-1",
    conversation: { kind: "matter" },
    read: { kind: "window" },
  })) as { snapshot: { entries: readonly { kind: string; text?: string }[] } };
  expect(before.snapshot.entries).toEqual([]);

  // Once an engine is chosen, a new hand-off succeeds and is written to Matter's journal.
  const accepted = await tell("Review slide 4");
  expect(Exit.isSuccess(accepted)).toBe(true);
  const after = (await handle({
    type: "conversation-read",
    id: "snap-2",
    conversation: { kind: "matter" },
    read: { kind: "window" },
  })) as {
    snapshot: {
      entries: readonly {
        kind: string;
        from?: { kind: string };
        text?: string;
        quark?: { id: string; title: string };
      }[];
    };
  };
  expect(after.snapshot.entries).toMatchObject([
    {
      kind: "message",
      from: { kind: "quark" },
      text: "Review slide 4",
      quark: { id: "slides", title: "Slides" },
    },
  ]);
});

test("tasks-working sets background and Waiting standing only on the matching quark agent life, then clears when empty", async () => {
  const { handle } = await booted();
  const folder = await tempFolder("tell-matter-work");
  const owner = {
    installation: "inst-a",
    key: "thread-1",
    quark: { id: "code", title: "Code" },
  };
  const opened = (await handle({
    type: "quark-agent",
    id: "open-1",
    owner,
    request: {
      op: "get",
      descriptor: { name: "Deploy", engine: "claude", folder },
      token: "tok-1",
    },
  })) as QuarkAgentSnapshot;

  const readState = async () => {
    const snap = (await handle({
      type: "quark-agent",
      id: `snap-${Math.random()}`,
      owner,
      request: { op: "snapshot" },
    })) as QuarkAgentSnapshot;
    const pub = publicSnapshot(snap);
    return {
      background: pub.state.background,
      settled: pub.state.settled,
      standing: agentStandingOf(pub.state),
    };
  };

  expect(await readState()).toMatchObject({ background: undefined, settled: true });

  // A task for another record under the same key does not affect this agent life.
  await handle({
    type: "tasks-working",
    conversations: [
      { kind: "quark", installation: "inst-a", key: "thread-1", record: "other-life" },
    ],
  });
  expect(await readState()).toMatchObject({ background: undefined, settled: true });

  // A task for this exact agent life sets background and Waiting standing.
  await handle({
    type: "tasks-working",
    conversations: [
      { kind: "quark", installation: "inst-a", key: "thread-1", record: opened.record },
    ],
  });
  expect(await readState()).toEqual({
    background: true,
    settled: false,
    standing: "waiting",
  });

  // Clearing live tasks returns the agent to rest.
  await handle({ type: "tasks-working", conversations: [] });
  expect(await readState()).toMatchObject({ background: undefined, settled: true });
});

test("a quark hand-off maps agent-process absence failures to AGENT_UNAVAILABLE", async () => {
  const home = await tempFolder("tell-matter-unavail");
  const scope = await Effect.runPromise(Scope.make());
  cleanups.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const homeLayer = HomeFiles.layer.pipe(Layer.provide(Home.opened(home)));
  const installed = Effect.runSync(Ref.make([]));

  const failures = [
    new AgentNotRunning({}),
    new AgentEnded({ report: "exit 1" }),
    new AgentProcessesRunning({}),
    matterFailureOf({ code: "AGENT_CLOSED", message: "Matter's agent is closing." }),
  ];

  for (const error of failures) {
    const ports = await Effect.runPromise(
      Layer.buildWithScope(
        hostPortsLayer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Home.opened(home),
              homeLayer,
              Layer.succeed(QuarkStates, { installed } as unknown as QuarkStates["Service"]),
              Layer.succeed(Agent, {
                toConversation: () => Effect.fail(error),
              } as unknown as Agent["Service"]),
              MainNews.layer,
              Layer.succeed(QuietTurns, {} as QuietTurns["Service"]),
              Layer.succeed(Scheduler, {} as Scheduler["Service"]),
              Layer.succeed(ForksInProgress, {} as ForksInProgress["Service"]),
              Layer.succeed(EndpointAccess, {} as EndpointAccess["Service"]),
              Layer.succeed(Confirmations, {} as Confirmations["Service"]),
              Layer.succeed(QuarkSecrets, {} as QuarkSecrets["Service"]),
              Layer.succeed(WebDesk, {} as WebDesk["Service"]),
              Layer.succeed(WebRoutes, {} as WebRoutes["Service"]),
              Layer.succeed(QuarkNotices, {} as QuarkNotices["Service"]),
              Layer.succeed(Windows, {} as Windows["Service"]),
              Layer.succeed(Palettes, {} as Palettes["Service"]),
            ),
          ),
        ),
        scope,
      ),
    );
    const result = await Effect.runPromiseExit(
      OwnAgents.use((own) =>
        own.tell({ id: "slides", title: "Slides" }, { kind: "matter" }, "Review slide 3"),
      ).pipe(Effect.provide(ports)),
    );
    expect(Exit.isFailure(result)).toBe(true);
    if (Exit.isFailure(result)) {
      const reason = result.cause.reasons[0];
      expect(reason?._tag === "Fail" ? reason.error : undefined).toMatchObject({
        code: "AGENT_UNAVAILABLE",
        message: "Matter's agent isn't there to take a note.",
        guidance: "Show the person what waits, so they can hand it over themselves.",
      });
    }
  }
});

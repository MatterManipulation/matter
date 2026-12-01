import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { ConversationNeedsEngine } from "../src/agent/conversation-failures.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { Agent } from "../src/server/agent.ts";
import { ForksInProgress } from "../src/server/forks-in-progress.ts";
import { answerAgentsRequest } from "../src/server/quark-agents.ts";
import { agentOn } from "./agent-on.ts";
import { endpointAccessOf } from "./endpoint-access-of.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  delete process.env.FAKE_AGENT_LOG;
});

const identity = { id: "projects", installation: "projects-1", revision: "r1" };
/** A quark's open of an agent with no engine named, as Code opens a thread's
 * agent to send it a message. */
const open = {
  op: "open",
  key: "chat",
  descriptor: { name: "Chat", folder: "/tmp/chat" },
} as const;

/** Main on the fake agent process, with Matter's own agent on no engine. */
async function mainOn(name: string) {
  const home = await tempFolder(name);
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const issued: string[] = [];
  const answer = (forks: ForksInProgress["Service"], signal?: AbortSignal) =>
    agent.run(
      answerAgentsRequest(identity, "Projects", open).pipe(
        Effect.provideService(Agent, {
          ...agent.service,
          matterSnapshot: Effect.fail(new ConversationNeedsEngine({})),
        }),
        Effect.provideService(
          EndpointAccess,
          endpointAccessOf({
            issue: ({ key }) => {
              issued.push(key);
              return "token";
            },
          }),
        ),
        Effect.provideService(ForksInProgress, forks),
      ),
      signal,
    );
  /** What the agent process was asked of quarks' agents, once it has quit. */
  const opened = async () => {
    await agent.close();
    const sent = await readFile(log, "utf8").catch(() => "");
    return sent
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; request?: unknown })
      .filter((message) => message.type === "quark-agent")
      .map((message) => message.request);
  };
  return { agent, answer, issued, opened };
}

/** No fork of any key in progress. */
const noForks: ForksInProgress["Service"] = {
  hold: () => Effect.die(new Error("No fork is made here")),
  made: () => Effect.succeed(true),
};

test("a quark's open naming no engine reaches the agent process as the quark gave it, with no agent chosen in Matter", async () => {
  const { answer, opened } = await mainOn("agents-no-engine");
  await answer(noForks);
  // The agent process gives a recorded agent its own engine, and a new one Matter's.
  expect(await opened()).toEqual([
    { op: "get", descriptor: { name: "Chat", folder: "/tmp/chat" }, token: "token" },
  ]);
});

test("a quark's get that waited while its process ended issues no token and opens no agent", async () => {
  const { agent, answer, issued, opened } = await mainOn("agents-stopped");
  const entered = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  // A fork of its key is in progress until the test lets it settle.
  const forking: ForksInProgress["Service"] = {
    ...noForks,
    made: () =>
      Effect.sync(() => entered.resolve()).pipe(
        Effect.andThen(Effect.promise(() => held.promise)),
        Effect.as(true),
      ),
  };
  const running = new AbortController();
  const settled = answer(forking, running.signal).then(
    () => undefined,
    (error: unknown) => (running.signal.aborted ? running.signal.reason : error),
  );
  // The get waits on the fork before anything is ended.
  expect(
    await Promise.race([entered.promise.then(() => "waiting"), settled.then(() => "settled")]),
  ).toBe("waiting");
  // Its process ends as main ends one: its requests' signal first, then its agents.
  running.abort(matterFailureOf({ code: "QUARK_NOT_RUNNING", message: "Projects is stopping." }));
  // Interrupted while the fork still holds it.
  const refusal = await settled;
  await agent.closeQuarkAgents(identity.installation);
  held.resolve();
  expect(issued).toEqual([]);
  expect(await opened()).toEqual([]);
  expect(refusal).toMatchObject({ code: "QUARK_NOT_RUNNING" });
});

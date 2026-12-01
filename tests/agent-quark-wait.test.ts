import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { agentOn } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  delete process.env.FAKE_AGENT_LOG;
});

test("a quark's close doesn't wait for its agent's subagent wait, which its agents' close answers", async () => {
  const home = await tempFolder("agent-quark-wait");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const to = {
    kind: "quark",
    installation: "inst-a",
    key: "builder",
    record: "r".repeat(32),
  } as const;
  // The fake agent process never answers it: a wait that lasts.
  void agent
    .toConversation(to, { kind: "subagent", call: { tool: "wait", input: {} } })
    .catch(() => {});
  await expect
    .poll(async () => (await readFile(log, "utf8").catch(() => "")).includes('"tool":"wait"'))
    .toBe(true);
  await expect(agent.closeQuarkAgents("inst-a")).resolves.toBeUndefined();
});

test("a subagent wait whose request dropped is cancelled in the agent process, by its own ID", async () => {
  const home = await tempFolder("agent-wait-dropped");
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  cleanups.push(() => agent.close());
  const sent = async () =>
    (await readFile(log, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { type: string; id?: string; item?: unknown });
  const waiting = async () => (await sent()).find((each) => each.type === "conversation");
  const dropped = new AbortController();
  void agent
    .run(
      agent.service.toConversation(
        { kind: "matter" },
        { kind: "subagent", call: { tool: "wait", input: {} } },
      ),
      dropped.signal,
    )
    .catch(() => {});
  await expect.poll(waiting).toBeDefined();
  dropped.abort();
  await expect
    .poll(async () => (await sent()).filter((each) => each.type === "cancel"))
    .toEqual([{ type: "cancel", id: (await waiting())?.id }]);
});

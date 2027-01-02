import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { QuarkAgentEvent } from "../src/server/agent.ts";
import { agentOn, sentTo } from "./agent-on.ts";
import { tempFolder } from "./temp-folder.ts";

afterEach(() => {
  delete process.env.FAKE_AGENT_LOG;
  delete process.env.FAKE_AGENT_OPEN_DELAY_MS;
});

const owner = {
  installation: "inst-a",
  key: "c1-builder",
  quark: { id: "projects", title: "Projects" },
};
const open = {
  op: "open" as const,
  descriptor: { name: "Builder", engine: "claude" as const, folder: "/work" },
  token: "token-a",
};

/** Matter's agent on the fake agent process, with one quark agent open and
 * what main says of quark agents from then on. */
async function withOpenAgent(name: string) {
  const home = await tempFolder(name);
  const log = join(home, "sent.jsonl");
  process.env.FAKE_AGENT_LOG = log;
  const agent = await agentOn({ home });
  const store = { attach: agent.attach };
  onTestFinished(() => agent.close());
  await agent.quarkAgent(owner, open);
  const events: QuarkAgentEvent[] = [];
  agent.subscribeQuarkAgents((event) => events.push(event));
  const sent = () => sentTo(log);
  // The fake process ends as a crash would.
  const crash = () => agent.quarkAgent(owner, { op: "stop" }).catch(() => {});
  return { agent, events, sent, crash, store, home };
}

test("a quark's agent that was open is opened again, as its quark opened it, once the agent process ends", async () => {
  const { events, sent, crash } = await withOpenAgent("agent-reopen");
  await crash();
  await expect
    .poll(() => events.find((event) => event.type === "reopened"), { timeout: 15_000 })
    .toMatchObject({
      owner: { installation: "inst-a", key: "c1-builder" },
      snapshot: { seq: 0, entries: [] },
    });
  const opens = (await sent()).filter(
    (message) =>
      message.type === "quark-agent" &&
      ["open", "get"].includes((message.request as { op: string }).op),
  );
  // What hears of it opened again needs its journal, which an open leaves out.
  expect(opens.map((message) => message.request)).toEqual([open, { ...open, op: "get" }]);
});

test("a read of its journal leaves how its quark opened it for the next agent process", async () => {
  const { agent, events, sent, crash } = await withOpenAgent("agent-reopen-read");
  await agent.quarkAgent(owner, { op: "get", token: "token-a" });
  await crash();
  await expect
    .poll(() => events.some((event) => event.type === "reopened"), { timeout: 15_000 })
    .toBe(true);
  const last = (await sent()).findLast(
    (message) => message.type === "quark-agent" && (message.request as { op: string }).op === "get",
  );
  expect(last?.request).toEqual({ ...open, op: "get" });
});

test("an open that settles while its quark stops isn't opened again by the next agent process", async () => {
  const { agent, sent } = await withOpenAgent("agent-reopen-stopped");
  process.env.FAKE_AGENT_OPEN_DELAY_MS = "300";
  const other = {
    installation: "inst-b",
    key: "c2-writer",
    quark: { id: "notes", title: "Notes" },
  };
  const opening = agent.quarkAgent(other, open).catch(() => {});
  await agent.closeQuarkAgents("inst-b");
  await opening;
  await agent.restart();
  await agent.close();
  const opened = (await sent()).flatMap((message) =>
    message.type === "quark-agent" &&
    ["open", "get"].includes((message.request as { op: string }).op)
      ? [(message as unknown as { owner: { installation: string } }).owner.installation]
      : [],
  );
  // inst-a's agent is opened again after the restart; inst-b's never is.
  expect(opened.filter((installation) => installation === "inst-b")).toHaveLength(1);
  expect(opened.filter((installation) => installation === "inst-a")).toHaveLength(2);
});

test("a quark agent's message keeps what the person attached in Matter's store, and refuses what it didn't keep", async () => {
  const { agent, sent, store, home } = await withOpenAgent("agent-attachments");
  const kept = await store.attach("note.txt", new TextEncoder().encode("hello"));
  if (!kept.ok) throw new Error(kept.message);
  const send = (id: string, attachments: (typeof kept.attachment)[]) =>
    agent.quarkAgent(owner, {
      op: "send",
      message: { id, text: "Look", from: { kind: "person" }, attachments },
    });
  await send("m1", [kept.attachment]);
  // The same record goes to another agent, or again, as kept.
  await send("m2", [kept.attachment]);
  expect(
    await readFile(join(home, "agent", "attachments", kept.attachment.id, "note.txt"), "utf8"),
  ).toBe("hello");
  const sends = (await sent()).filter(
    (message) =>
      message.type === "quark-agent" && (message.request as { op: string }).op === "send",
  );
  expect(sends.map((message) => message.request)).toMatchObject([
    { message: { id: "m1", attachments: [kept.attachment] } },
    { message: { id: "m2", attachments: [kept.attachment] } },
  ]);
  const forged = { ...kept.attachment, id: "00000000-0000-4000-8000-000000000000" };
  await expect(send("m3", [forged])).rejects.toMatchObject({ code: "ATTACHMENT_NOT_FOUND" });
});

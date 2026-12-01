import { describe, expect, it } from "vitest";
import { type AgentState, agentStandingOf, agentStatusOf } from "../src/sdk/agent-state.ts";

const rest: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};
const approval = { id: "a1", title: "Run npm test", kind: "approval" } as const;
const form = { id: "f1", title: "Sign in to Linear", kind: "question" } as const;
const question = {
  id: "q1",
  title: "Which branch?",
  kind: "question",
  question: { fields: [] },
} as const;

describe("how an agent stands, the first that holds", () => {
  it.each<[string, Partial<AgentState>, ReturnType<typeof agentStandingOf>]>([
    ["at rest, nothing", {}, undefined],
    ["its engine failed", { connection: "failed", problem: "Claude stopped." }, "failed"],
    ["failed over an approval", { journalProblem: "Disk full.", waiting: [approval] }, "failed"],
    ["an approval waits", { waiting: [approval] }, "approval"],
    ["an approval over working", { running: true, waiting: [approval] }, "approval"],
    ["a form or a confirmation is approved", { waiting: [form] }, "approval"],
    ["its own question waits for input", { waiting: [question] }, "input"],
    ["an approval over a question", { waiting: [question, approval] }, "approval"],
    ["a sign-in is setup", { connection: "needsSignIn" }, "setup"],
    ["setup over working", { connection: "needsChoice", running: true }, "setup"],
    ["its turn runs", { running: true }, "working"],
    ["working over its helpers", { running: true, helpersWorking: true }, "working"],
    ["its engine connects for work", { connection: "connecting" }, "connecting"],
    ["its turn only waits on its work", { running: true, blocked: true }, "waiting"],
    ["its turn ended, a helper works", { helpersWorking: true }, "waiting"],
    ["its turn ended, its engine works in the background", { background: true }, "waiting"],
    ["a plan waits", { planReady: true }, "plan"],
    ["waiting on its work over a plan", { planReady: true, helpersWorking: true }, "waiting"],
  ])("%s", (_, facts, standing) => {
    const state = { ...rest, ...facts };
    expect(agentStandingOf(state)).toBe(standing);
    expect(agentStatusOf(state).standing).toBe(standing);
  });
});

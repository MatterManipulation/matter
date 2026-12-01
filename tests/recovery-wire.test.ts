import { expect, test } from "vitest";
import { failure as sessionFailure } from "../src/agent/engine-session/failures.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { notRunning } from "../src/quark-host/process-calls.ts";
import { crossed } from "../src/quark-host/settled.ts";
import { invalidInput } from "../src/sdk/errors.ts";
import { WIRE_TEXT_MAX } from "../src/sdk/limits.ts";

const quark: InstalledQuark = {
  manifest: {
    id: "notes",
    title: "Notes",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Notes",
    operations: [],
    backend: { entry: "backend.mjs" },
  },
  enabled: true,
  directory: "/notes",
  revision: "one",
  installation: "notes",
  source: { kind: "folder", path: "/notes" },
};

const diagnosis = "long diagnosis ".repeat(WIRE_TEXT_MAX);

test.each([
  [
    "tool input",
    () => invalidInput("matter_skill", diagnosis),
    "Give the input in the shape of the tool's inputSchema.",
  ],
  [
    "stopped call",
    () => notRunning(quark, diagnosis),
    "Check what it changed before calling again;",
  ],
  [
    "app session",
    () =>
      sessionFailure("APP_SESSION_CHANGED", diagnosis, {
        guidance: "Ask the agent to show it again.",
      }),
    "Ask the agent to show it again.",
  ],
] as const)("%s keeps its recovery when its diagnosis is clipped", (_name, failure, recovery) => {
  const sent = crossed(failure());
  expect(sent.agentGuidance?.startsWith(recovery)).toBe(true);
  expect(sent.agentGuidance).toHaveLength(WIRE_TEXT_MAX);
  expect(sent.agentGuidance).toContain("long diagnosis");
});

test("a stopped call keeps the unknown outcome, retry check and structured reason", () => {
  expect(crossed(notRunning(quark, "writer ended unexpectedly"))).toEqual({
    code: "QUARK_NOT_RUNNING",
    message: "Notes stopped before answering. Whether it took effect is unknown.",
    guidance: "Check what changed before trying again.",
    agentGuidance:
      'Check what it changed before calling again; matter_log({quark:"notes"}) has what happened.\nNotes stopped before it answered; its effect is uncertain: writer ended unexpectedly',
    detail: { quark: "notes", mayHaveRun: true, reason: "writer ended unexpectedly" },
  });
});

test("a session failure carries its words, advice, data and cause, and crosses without its cause", () => {
  const cause = new Error("socket closed");
  const busy = sessionFailure("AGENT_BUSY", "It is answering another message.", {
    guidance: "Wait for its answer.",
    detail: { conversation: "c1" },
    cause,
  });
  expect(busy).toMatchObject({
    _tag: "AGENT_BUSY",
    code: "AGENT_BUSY",
    message: "It is answering another message.",
    guidance: "Wait for its answer.",
    detail: { conversation: "c1" },
    cause,
  });
  expect(busy.agentGuidance).toBeUndefined();
  expect(crossed(busy)).toEqual({
    code: "AGENT_BUSY",
    message: "It is answering another message.",
    guidance: "Wait for its answer.",
    detail: { conversation: "c1" },
  });
  expect(crossed(sessionFailure("ENGINE_ENDED", "Its engine stopped."))).toEqual({
    code: "ENGINE_ENDED",
    message: "Its engine stopped.",
  });
  expect(
    crossed(
      sessionFailure("APP_SESSION_CHANGED", "Its server restarted.", {
        guidance: "Open it again.",
        detail: { app: "a1" },
      }),
    ),
  ).toEqual({
    code: "APP_SESSION_CHANGED",
    message: "This app is no longer connected.",
    guidance: "Ask the agent to show it again.",
    agentGuidance: "Open it again. Its server restarted.",
    detail: { app: "a1" },
  });
});

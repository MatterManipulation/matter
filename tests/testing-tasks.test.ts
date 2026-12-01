import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { runQuark } from "../src/testing/index.ts";

it.live("an agent can cancel its waiting task through Matter's endpoint", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: "tests/fixtures/testing-probe",
      permissions: { ask: true },
      answer: () => Effect.never,
    });
    const result = yield* quark.agent.mcp("matter_testing-probe_ask", { title: "Wait" });
    const part = result.content.find((part) => part.type === "text");
    const task = JSON.parse(part?.text ?? "{}").task as string;
    expect(task).toEqual(expect.any(String));
    const cancelled = yield* quark.cancelTask(task);
    expect(cancelled.content).toContainEqual({
      type: "text",
      text: JSON.stringify({ ok: true, task, status: "cancelled" }),
    });
  }),
);

it.live("a waiting task one of the quark's own agents started is cancelled as that agent", () =>
  Effect.gen(function* () {
    const quark = yield* runQuark({
      folder: "tests/fixtures/runner-probe",
      answer: () => Effect.never,
    });
    const result = yield* quark.ownAgent("scribe").mcp("matter_runner-probe_decline");
    const part = result.content.find((part) => part.type === "text");
    const task = JSON.parse(part?.text ?? "{}").task as string;
    expect(task).toEqual(expect.any(String));
    const cancelled = yield* quark.cancelTask(task);
    expect(cancelled.content).toContainEqual({
      type: "text",
      text: JSON.stringify({ ok: true, task, status: "cancelled" }),
    });
  }),
);

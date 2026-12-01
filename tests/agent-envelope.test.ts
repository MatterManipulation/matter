import { expect, test } from "vitest";
import { envelopeOf } from "../src/server/agent-envelope.ts";

test("a problem as an agent's reply carries its own next step and a code, or is none without one", () => {
  const problem = {
    message: "It failed.",
    guidance: "The person's step.",
    agentGuidance: "The agent's step.",
    report: "What the tools said.",
  };
  expect(envelopeOf({ ...problem, code: "OWN_CODE" }, "FALLBACK")).toEqual({
    ok: false,
    code: "OWN_CODE",
    message: "It failed.",
    guidance: "The agent's step.",
  });
  expect(envelopeOf({ message: "It failed.", guidance: "The person's step." }, "FALLBACK")).toEqual(
    { ok: false, code: "FALLBACK", message: "It failed.", guidance: "The person's step." },
  );
  expect(envelopeOf({ message: "It failed." }, "FALLBACK")).toEqual({
    ok: false,
    code: "FALLBACK",
    message: "It failed.",
  });
  expect(envelopeOf(problem)).toBeUndefined();
});

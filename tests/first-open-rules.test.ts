import { describe, expect, test } from "vitest";
import { greetingDue, stepAfter } from "../src/renderer/onboarding/first-open.ts";
import type { ONBOARDING_STEPS } from "../src/sdk/onboarding.ts";

describe("the first open's order", () => {
  test("goes intro, agent, done", () => {
    const order = ["intro"];
    let step = "intro" as (typeof ONBOARDING_STEPS)[number];
    while (step !== "done") {
      step = stepAfter(step);
      order.push(step);
    }
    expect(order).toEqual(["intro", "agent", "done"]);
  });

  test("stays over once over", () => {
    expect(stepAfter("done")).toBe("done");
  });
});

test("the greeting is due once, after first open ends, with the agent connected", () => {
  expect(greetingDue({ step: "done", greeted: false, connected: true })).toBe(true);
  expect(greetingDue({ step: "done", greeted: true, connected: true })).toBe(false);
  expect(greetingDue({ step: "done", greeted: false, connected: false })).toBe(false);
  // not while the agent card is still up
  expect(greetingDue({ step: "agent", greeted: false, connected: true })).toBe(false);
  expect(greetingDue({ step: "intro", greeted: false, connected: true })).toBe(false);
});

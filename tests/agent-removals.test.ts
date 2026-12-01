import { expect, test } from "vitest";
import { agentRemovals } from "../src/server/agent-removals.ts";
import { unmoved } from "../src/unmoved.ts";
import { askOf } from "./confirmations-of.ts";
import { fixture } from "./fixture.ts";
import { loadInstalledQuarks } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

test("a removal the change refuses tells the agent its own next step, where the failure has one", async () => {
  const { home } = await fixture(await tempFolder("agent-removals"), { id: "notes" });
  const remove = askOf(
    agentRemovals({
      home,
      installed: unmoved(() => loadInstalledQuarks(home)),
      remove: () =>
        unmoved(async () => ({
          ok: false as const,
          problem: {
            code: "QUARK_REMOVE_REFUSED",
            message: "Notes couldn't be removed.",
            guidance: "The person's step.",
            agentGuidance: "The agent's step.",
          },
        })),
    }),
    () => ({ waiting: true, outcome: Promise.resolve({ decision: "confirmed" as const }) }),
  );
  expect(await remove({ quark: "notes" })).toEqual({
    ok: false,
    code: "QUARK_REMOVE_REFUSED",
    message: "Notes couldn't be removed.",
    guidance: "The agent's step.",
  });
});

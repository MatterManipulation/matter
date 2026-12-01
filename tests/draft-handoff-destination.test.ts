import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, onTestFinished, test } from "vitest";
import { reachableAt } from "../src/quark-host/agent-address.ts";
import { MATTER_AGENT, quarkCaller } from "../src/quark-host/callers.ts";
import type { CallAgent } from "../src/sdk/call-agent.ts";
import { fixture } from "./fixture.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { testHost } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

// A window hands a draft to `Call.agent.id` (`QuarkClient.handToDraft`), and
// main reads it back with `reachableAt` (`matterAgent.draftTarget`): the id a
// handler reads names the agent behind its call, Matter's or a quark agent's
// life. Where the draft goes from there is the chat's (conversation.test.tsx).
test("Call.agent.id names the agent behind the call, as main reads a handoff's destination", async () => {
  const { home, installed } = await fixture(await tempFolder("draft-destination"), {
    operationMember: "agentHere",
  });
  const own = installed[0];
  if (!own) throw new Error("No fixture installed");
  const host = testHost(installed, home, {
    describeAgent: async () => ({
      record: "a".repeat(32),
      quark: { id: own.manifest.id, title: own.manifest.title },
      name: "Desk",
    }),
  });
  onTestFinished(() => host.dispose());
  await host.start();
  const behind = async (caller: Parameters<QuarkHost["runTool"]>[5]) => {
    const result = CallToolResultSchema.parse(
      await host.runTool("fixture", "matter_fixture_get", {}, undefined, undefined, caller),
    );
    const first = result.content[0];
    if (first?.type !== "text") throw new Error("No agent answer");
    return JSON.parse(first.text) as CallAgent;
  };
  const matter = await behind(MATTER_AGENT);
  const quark = await behind(
    quarkCaller({ installation: own.installation, key: "desk" }, "a".repeat(32)),
  );
  expect(matter.kind).toBe("matter");
  expect(quark.kind).toBe("quark");
  expect(reachableAt(matter.id)).toEqual({ kind: "matter" });
  expect(reachableAt(quark.id)).toEqual({
    kind: "quark",
    installation: own.installation,
    key: "desk",
    record: "a".repeat(32),
  });
});

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { processRecords } from "../src/home/processes.ts";
import { launch, testSupervisor } from "./host-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

describe("a quark agent's token on Matter's endpoint", () => {
  it.live("opens the endpoint until its installation's tokens are revoked", () =>
    Effect.promise(async () => {
      const home = await tempFolder("agent-token");
      const supervisor = testSupervisor([], { launch, home, processes: processRecords(home) });
      try {
        const endpoint = await supervisor.mcpEndpoint();
        const token = endpoint.issueAgentToken({ installation: "inst-a", key: "c1-builder" });
        expect(endpoint.issueAgentToken({ installation: "inst-a", key: "c1-builder" })).toBe(token);
        const post = () =>
          fetch(endpoint.url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          });
        expect((await post()).status).toBe(200);
        endpoint.revokeAgentTokens("inst-a");
        expect((await post()).status).toBe(403);
      } finally {
        await supervisor.close();
      }
    }),
  );
});

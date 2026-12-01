import { randomUUID } from "node:crypto";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { expect } from "vitest";
import type { EngineEvent } from "../src/agent/drivers/engine.ts";
import { effectTest } from "./claude-effect.ts";
import {
  driverWith,
  fakeEngine,
  flushSdk,
  frame,
  hostFor,
  opened,
  START,
} from "./claude-harness.ts";

const init = (mcp_servers: { name: string; status: string }[]) => ({
  type: "system",
  subtype: "init",
  skills: [],
  permissionMode: "default",
  uuid: randomUUID(),
  session_id: "s",
  mcp_servers,
});
const server = (name: string, status: McpServerStatus["status"]): McpServerStatus => ({
  name,
  status,
});
/** How many times the session heard news of Matter's tools. */
const pokes = (events: EngineEvent[]) =>
  events.filter((event) => event.kind === "matter-tools").length;
/** A call's result, failed or not, as Claude Code adds it. */
const result = (id: string, failed: boolean) => ({
  type: "user",
  session_id: "s",
  parent_tool_use_id: null,
  message: {
    role: "user",
    content: [{ type: "tool_result", tool_use_id: id, content: "x", is_error: failed }],
  },
});

effectTest(
  "Matter's tools are what Claude Code says of its matter server; the person's own servers count for nothing",
  async () => {
    let servers: McpServerStatus[] = [];
    const engine = fakeEngine({ servers: () => servers });
    const { session } = await opened("default", undefined, engine);
    const tools = session.matterTools;
    if (!tools) throw new Error("no Matter's tools");
    const read = async (listed: McpServerStatus[]) => {
      servers = listed;
      return tools.read();
    };
    expect(await read([server("matter", "connected"), server("claude.ai Gmail", "failed")])).toBe(
      "connected",
    );
    expect(await read([server("matter", "pending")])).toBe("connecting");
    expect(await read([server("matter", "failed"), server("claude.ai Gmail", "connected")])).toBe(
      "lost",
    );
    expect(await read([server("matter", "needs-auth")])).toBe("lost");
    // Not listed at all, it reaches nothing.
    expect(await read([server("claude.ai Gmail", "connected")])).toBe("lost");
  },
);

effectTest(
  "the session hears news of Matter's tools as it opens, as each turn starts, and when a call of Matter's fails; another server's failure is none",
  async () => {
    const engine = fakeEngine();
    const { events } = await opened("default", undefined, engine);
    await flushSdk();
    expect(pokes(events)).toBe(1);
    await engine.say(
      init([{ name: "matter", status: "connected" }]),
      frame.call("c1", "mcp__github__create_issue"),
      result("c1", true),
      frame.call("c2", "mcp__matter__matter_windows"),
      result("c2", false),
    );
    await flushSdk();
    expect(pokes(events)).toBe(2);
    await engine.say(frame.call("c3", "mcp__matter__matter_windows"), result("c3", true));
    await flushSdk();
    expect(pokes(events)).toBe(3);
    // The news carries no state of its own: the session reads it.
    expect(events.find((event) => event.kind === "matter-tools")).toEqual({ kind: "matter-tools" });
  },
);

effectTest(
  "Matter's tools are connected again by Claude Code's own reconnect of the matter server, whose refusal is the engine's",
  async () => {
    let refuse = false;
    const engine = fakeEngine({
      reconnect: async () => {
        if (refuse) throw new Error("connect ECONNREFUSED 127.0.0.1:41997");
      },
    });
    const { session } = await opened("default", undefined, engine);
    const tools = session.matterTools;
    if (!tools) throw new Error("no Matter's tools");
    await tools.reconnect();
    refuse = true;
    await expect(tools.reconnect()).rejects.toMatchObject({ _tag: "ENGINE_REFUSED" });
    expect(engine.calls.filter(([name]) => name === "reconnectMcpServer")).toEqual([
      ["reconnectMcpServer", "matter"],
      ["reconnectMcpServer", "matter"],
    ]);
  },
);

effectTest(
  "a session with no Matter endpoint, as a side question's, says nothing of Matter's tools and can't reconnect them",
  async () => {
    const engine = fakeEngine();
    const seen = hostFor();
    const { endpoint: _none, ...side } = START;
    const session = await driverWith(engine).driver.open({ ...side, mode: "plan" }, seen.host);
    await engine.say(init([{ name: "matter", status: "failed" }]));
    await flushSdk();
    expect(session.matterTools).toBeUndefined();
    expect(pokes(seen.events)).toBe(0);
    await session.close("done");
  },
);

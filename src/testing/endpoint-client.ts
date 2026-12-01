// Matter's endpoint as an agent's client reaches it in a hosted run: one
// outside session over HTTP, or a token Matter issued one of the quark's own
// agents.

import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";
import type { Caller } from "../quark-host/callers.ts";
import type { Tasks } from "../quark-host/tasks.ts";
import { jsonText, parseJson } from "../sdk/build/build-json.ts";
import type { JsonValue } from "../sdk/json.ts";
import { failureContent } from "../sdk/mcp-results.ts";

export function endpointClient(
  endpoint: { readonly url: string; readonly token: string },
  tasks: Tasks["Service"],
) {
  const post = (message: object, sessionId?: string, token = endpoint.token) =>
    Effect.promise(() =>
      fetch(endpoint.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(sessionId ? { "mcp-session-id": sessionId } : {}),
        },
        body: jsonText({ jsonrpc: "2.0", ...message }),
      }),
    );
  /** The outside client's session, opened once, as an agent's is. */
  let session: Exit.Exit<string> | undefined;
  const opening = Semaphore.makeUnsafe(1);
  const sessionId = opening.withPermit(
    Effect.gen(function* () {
      if (session !== undefined) return yield* session;
      const opened = yield* Effect.exit(
        Effect.gen(function* () {
          const hello = yield* post({
            id: 0,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "@matter/testing", version: "1" },
            },
          });
          yield* Effect.promise(() => hello.text());
          const id = hello.headers.get("mcp-session-id");
          if (!id) throw new Error("Matter's endpoint opened no session");
          return id;
        }),
      );
      if (!Exit.hasInterrupts(opened)) session = opened;
      return yield* opened;
    }),
  );
  /** The task a tool's result says its call became, if it did. */
  const taskOf = (result: CallToolResult): string | undefined => {
    const text = result.content.find((part) => part.type === "text")?.text;
    try {
      const read = parseJson(text ?? "") as { ok?: unknown; task?: unknown };
      return read.ok === true && typeof read.task === "string" ? read.task : undefined;
    } catch {
      return undefined;
    }
  };
  const toolsOf = (token = endpoint.token) =>
    Effect.gen(function* () {
      const response = yield* post(
        { id: 2, method: "tools/list", params: {} },
        token === endpoint.token ? yield* sessionId : undefined,
        token,
      );
      return ((yield* Effect.promise(() => response.json())) as { result: { tools: Tool[] } })
        .result.tools;
    });
  return {
    /** A tool's MCP result, as an agent reads it: the outside client's, or
     * with `token` one of the quark's own agents'. */
    call: (name: string, input: JsonValue = {}, token = endpoint.token) =>
      Effect.gen(function* () {
        const response = yield* post(
          { id: 1, method: "tools/call", params: { name, arguments: input } },
          token === endpoint.token ? yield* sessionId : undefined,
          token,
        );
        return ((yield* Effect.promise(() => response.json())) as { result: CallToolResult })
          .result;
      }),
    /** The tools as the outside client's endpoint lists them. */
    tools: toolsOf(),
    /** The tools as an agent with `token` (default outside) sees them listed. */
    toolsOf,
    taskOf,
    /** A call that became a task (it asks the person, or runs long), followed
     * to its end, when its status is the call's own answer, as `matter_task`
     * gives it to `by`, the agent that made the call: a task answers no other. */
    followed: (result: CallToolResult, by: Caller) =>
      Effect.gen(function* () {
        const task = taskOf(result);
        if (task === undefined) return result;
        yield* tasks.ended(task);
        // A cancelled or interrupted task's coded failure, as the endpoint answers it.
        return yield* tasks
          .status(task, by)
          .pipe(Effect.catch((failure) => Effect.succeed<CallToolResult>(failureContent(failure))));
      }),
  };
}
